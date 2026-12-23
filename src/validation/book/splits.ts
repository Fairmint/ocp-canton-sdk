import { compareText, countPrefix } from './collections';
import { objectOf, textOf, unitsOf, type BookRecord } from './records';
import { largest, ONE, scaleUnits, smallest, type Units } from './units';

/** A usable split of one class: dated, with a positive ratio. */
export interface ClassSplit {
  readonly record: BookRecord;
  readonly date: string;
  readonly numerator: Units;
  readonly denominator: Units;
}

/** A quantity that splits may have left with a fraction of a share. */
export interface RoundedUnits {
  readonly units: Units;
  /** Differences below this are whole-share rounding: zero until a split leaves a fraction of a share. */
  readonly tolerance: Units;
}

/** So many shares that no split leaves a fraction of them worth counting. */
export const MANY: Units = ONE ** 3n;

/** Counts a quantity that is stated on a day, so that those of several days can be added up. */
export type Counting = (units: Units, on: string) => Units;

export const asStated: Counting = (units) => units;

/** A quantity as a record states it. */
export const exactly = (units: Units): RoundedUnits => ({ units, tolerance: 0n });

/**
 * The splits of one stock class in date order.
 *
 * Units rule: a split dated D changes the units of quantities dated before D, and a quantity dated D or later is
 * already in the new units. OCF dates have no time of day, so a record dated D may truthfully mean either side. The
 * timeline keeps both readings for such a record.
 *
 * Splits of one day are in the order of their ids. OCF gives them none, and with ratios that round the order changes the
 * shares: 3:1 and 1:3 leave 100 shares as they are one way round, and round them the other. The writer of a whole book
 * (`planBook`) records them in this order too, and the ledger applies them in the order they were recorded.
 */
export class ClassSplits {
  constructor(
    readonly splits: readonly ClassSplit[],
    /** Whether some split of the class has no usable date or ratio, which leaves later quantities in unknown units. */
    readonly hasUnreadable: boolean,
    /** A split that is left out, because the quantities it scales are in its units already. */
    readonly leftOut?: ClassSplit
  ) {}

  /** How many splits are dated before the date. */
  countBefore(date: string): number {
    return countPrefix(this.splits, (split) => split.date < date);
  }

  /** How many splits are dated on or before the date. */
  countThrough(date: string): number {
    return countPrefix(this.splits, (split) => split.date <= date);
  }

  /** Why the units of a day cannot be told: several splits share it, and OCF does not say in what order. */
  doubtOn(date: string): string | undefined {
    return this.countThrough(date) - this.countBefore(date) > 1
      ? 'several splits of the class share a day, in no known order'
      : undefined;
  }

  without(record: BookRecord): ClassSplits {
    return new ClassSplits(
      this.splits.filter((split) => split.record !== record),
      this.hasUnreadable,
      this.splits.find((split) => split.record === record)
    );
  }

  /** Applies the splits numbered `from` up to `to` one by one, rounding down each time. */
  scale(units: Units, from: number, to: number): Units {
    let scaled = units;
    for (let index = from; index < to; index += 1) {
      const split = this.splits[index];
      if (split !== undefined) scaled = scaleUnits(scaled, split.numerator, split.denominator);
    }
    return scaled;
  }

  /** How many shares one share before split number `from` has become before split number `to`, as a reduced fraction. */
  factor(from: number, to: number): Fraction {
    const prefixes = (this.prefixes ??= this.cumulate());
    const [start, end] = [prefixes[from], prefixes[to]];
    if (start === undefined || end === undefined) return [1n, 1n];
    return reduce(end[0] * start[1], end[1] * start[0]);
  }

  private prefixes: Fraction[] | undefined;

  private cumulate(): Fraction[] {
    let product: Fraction = [1n, 1n];
    const prefixes = [product];
    for (const { numerator, denominator } of this.splits) {
      product = reduce(product[0] * numerator, product[1] * denominator);
      prefixes.push(product);
    }
    return prefixes;
  }

  /** The quantity on `to` of a quantity stated on `from`. */
  scaleBetween(units: Units, from: string, to: string): Units {
    return this.scale(units, this.countThrough(from), this.countThrough(to));
  }

  /** A quantity stated on a day in the units of the class on that day, which come before those of a split to come. */
  inUnitsOf(date: string, units: Units): Units {
    const ahead = this.leftOut;
    return ahead === undefined || ahead.date <= date ? units : scaleUnits(units, ahead.denominator, ahead.numerator);
  }

  /** Like {@link scale}, for quantities that sources round to whole shares at any of the splits. */
  carry({ units, tolerance }: RoundedUnits, from: number, to: number): RoundedUnits {
    let carried = { units, tolerance };
    for (let index = from; index < to; index += 1) {
      const split = this.splits[index];
      if (split === undefined) continue;
      const { numerator, denominator } = split;
      carried = {
        units: scaleUnits(carried.units, numerator, denominator),
        tolerance: scaleUnits(carried.tolerance, numerator, denominator),
      };
      // A number that was rounded before can be left with a fraction where the exact one is not.
      const isWhole = !hasFraction(carried.units) && (carried.tolerance === 0n || numerator % denominator === 0n);
      if (!isWhole) carried.tolerance += ONE;
    }
    return carried;
  }

  /** The quantity before the splits numbered `to` up to `from` that {@link carry} makes into this one. */
  private carryBack({ units, tolerance }: RoundedUnits, from: number, to: number): RoundedUnits {
    let carried = { units, tolerance };
    for (let index = from - 1; index >= to; index -= 1) {
      const split = this.splits[index];
      if (split === undefined) continue;
      const { numerator, denominator } = split;
      // The split may have dropped up to a share of the new kind.
      const dropped = numerator % denominator === 0n ? 0n : ONE;
      carried = {
        units: scaleUnits(carried.units, denominator, numerator),
        tolerance: scaleUnits(carried.tolerance + dropped, denominator, numerator),
      };
    }
    return carried;
  }

  /**
   * How a record of another day may state a quantity that is in the units after the first `from` splits: in the units
   * of its own day, in those from before a split of that day, or with the number simply repeated. The first is that of
   * the units rule, or for an earlier day the repeated number. Every check of what an event creates reads the quantity
   * through this.
   */
  readingsOn(date: string, quantity: RoundedUnits, from: number): [RoundedUnits, ...RoundedUnits[]] {
    const [through, before] = [this.countThrough(date), this.countBefore(date)];
    if (through < from) {
      return [quantity, ...[...new Set([through, before])].map((end) => this.carryBack(quantity, from, end))];
    }
    const ends = new Set([through, before, from]);
    const [first, ...others] = [...ends].filter((end) => end >= from).map((end) => this.carry(quantity, from, end));
    return first === undefined ? [quantity] : [first, ...others];
  }

  /** The same for a quantity stated on a day, which may itself be in the units from before a split of that day. */
  readingsBetween(quantity: RoundedUnits, from: string, to: string): [RoundedUnits, ...RoundedUnits[]] {
    const [through, before] = [this.countThrough(from), this.countBefore(from)];
    const readings = this.readingsOn(to, quantity, through);
    if (before < through) readings.push(...this.readingsOn(to, quantity, before));
    return readings;
  }

  /**
   * Counts quantities in shares of the given days: as the fewest and as the most that they may truthfully stand for.
   * The results are rounded down.
   */
  countingsIn(...days: string[]): [fewest: Counting, most: Counting] {
    const byDay = new Map<string, Units[]>();
    const countBy =
      (choose: (units: readonly Units[]) => Units): Counting =>
      (units, on) => {
        const readings =
          byDay.get(on) ??
          days.flatMap((day) => this.readingsBetween(exactly(MANY), day, on)).map((reading) => reading.units);
        byDay.set(on, readings);
        const perMany = choose(readings);
        return perMany === 0n ? 0n : scaleUnits(units, MANY, perMany);
      };
    return [countBy(largest), countBy(smallest)];
  }
}

/** Numerator and denominator, both positive. */
export type Fraction = readonly [Units, Units];

function reduce(numerator: Units, denominator: Units): Fraction {
  let [a, b] = [numerator, denominator];
  while (b !== 0n) [a, b] = [b, a % b];
  return [numerator / a, denominator / a];
}

export const NO_SPLITS = new ClassSplits([], false);

export interface SplitRatioParts {
  readonly numerator: Units | undefined;
  readonly denominator: Units | undefined;
}

export function splitRatioOf(record: BookRecord): SplitRatioParts {
  const ratio = objectOf(record.data, 'split_ratio') ?? {};
  return { numerator: unitsOf(ratio, 'numerator'), denominator: unitsOf(ratio, 'denominator') };
}

/** Groups the book's splits by class. */
export function indexSplits(records: readonly BookRecord[]): ReadonlyMap<string, ClassSplits> {
  const usable = new Map<string, ClassSplit[]>();
  const unreadable = new Set<string>();
  for (const record of records) {
    const classId = textOf(record.data, 'stock_class_id');
    if (classId === undefined) continue;
    const { numerator, denominator } = splitRatioOf(record);
    const splits = usable.get(classId) ?? [];
    usable.set(classId, splits);
    if (
      record.date === undefined ||
      numerator === undefined ||
      denominator === undefined ||
      numerator <= 0n ||
      denominator <= 0n
    ) {
      unreadable.add(classId);
    } else {
      splits.push({ record, date: record.date, numerator, denominator });
    }
  }
  return new Map(
    [...usable].map(([classId, splits]) => [
      classId,
      new ClassSplits(
        splits.sort((a, b) => compareText(a.date, b.date) || compareText(a.record.id, b.record.id)),
        unreadable.has(classId)
      ),
    ])
  );
}

/** Whether a quantity has a fraction of a share. */
export function hasFraction(units: Units): boolean {
  return units % ONE !== 0n;
}
