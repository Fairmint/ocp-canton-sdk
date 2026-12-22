import { objectOf, textOf, unitsOf, type BookRecord } from './records';
import { ONE, scaleUnits, type Units } from './units';

/** A usable split of one class: dated, with a positive ratio. */
export interface ClassSplit {
  readonly record: BookRecord;
  readonly date: string;
  readonly numerator: Units;
  readonly denominator: Units;
}

/**
 * The splits of one stock class in date order, input order within a day.
 *
 * Units rule: a split dated D changes the units of quantities dated before D, and a quantity dated D or later is
 * already in the new units. OCF dates have no time of day, so a record dated D may truthfully mean either side. The
 * timeline keeps both readings for such a record.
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
    return this.count((split) => split.date < date);
  }

  /** How many splits are dated on or before the date. */
  countThrough(date: string): number {
    return this.count((split) => split.date <= date);
  }

  // The splits are in date order, so those that match are a prefix.
  private count(matches: (split: ClassSplit) => boolean): number {
    let low = 0;
    let high = this.splits.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      const split = this.splits[middle];
      if (split !== undefined && matches(split)) low = middle + 1;
      else high = middle;
    }
    return low;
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

  /**
   * Everything a quantity stated on `from` may be in a record of `to`, each once, because either day may be that of a
   * split. The first is that of the units rule.
   */
  readingsBetween(units: Units, from: string, to: string): Units[] {
    const ends = [this.countThrough(to), this.countBefore(to)];
    const starts = [this.countThrough(from), this.countBefore(from)];
    return [...new Set(starts.flatMap((start) => ends.map((end) => this.scale(units, start, end))))];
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
        splits.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.record.position - b.record.position)),
        unreadable.has(classId)
      ),
    ])
  );
}

/** Whether a quantity has a fraction of a share. */
export function hasFraction(units: Units): boolean {
  return units % ONE !== 0n;
}
