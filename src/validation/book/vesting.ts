import { compareText, countPrefix } from './collections';
import { parseDate } from './dates';
import { objectsOf, textOf, unitsOf, type BookRecord } from './records';
import { hasFraction } from './splits';
import type { SecurityStep, SecurityTimeline } from './timeline';
import { largest, ONE, type Units } from './units';

/** The explicit `vestings` of an issuance, in the units of the issuance. */
export class StatedVestings {
  private readonly dates: string[];
  /** The total of the first `n` tranches in date order. */
  private readonly totals: Units[] = [0n];

  constructor(
    tranches: ReadonlyArray<{ readonly date: string; readonly units: Units }>,
    /** Whether every tranche could be read. */
    readonly isReadable: boolean
  ) {
    const ordered = [...tranches].sort((a, b) => compareText(a.date, b.date));
    this.dates = ordered.map(({ date }) => date);
    let total = 0n;
    for (const { units } of ordered) this.totals.push((total += units));
  }

  get total(): Units {
    return this.totals[this.totals.length - 1] ?? 0n;
  }

  /** What the tranches dated before the date add up to. */
  before(date: string): Units {
    return this.sumWhile((other) => other < date);
  }

  /** What the tranches dated on or before the date add up to. */
  through(date: string): Units {
    return this.sumWhile((other) => other <= date);
  }

  private sumWhile(matches: (date: string) => boolean): Units {
    return this.totals[countPrefix(this.dates, matches)] ?? 0n;
  }
}

/** The explicit vestings of an issuance, or `undefined` when it states none. */
export function statedVestings({ data }: BookRecord): StatedVestings | undefined {
  const listed = objectsOf(data, 'vestings');
  if (listed.length === 0) return undefined;
  const tranches = listed.flatMap((vesting) => {
    const [date, units] = [parseDate(vesting.date), unitsOf(vesting, 'amount')];
    return date === undefined || units === undefined || units < 0n ? [] : [{ date, units }];
  });
  return new StatedVestings(tranches, tranches.length === listed.length);
}

/** Whether a security vests at all. OCF: with neither terms nor vestings, it is fully vested on issuance. */
export function hasVesting({ data }: BookRecord): boolean {
  return textOf(data, 'vesting_terms_id') !== undefined || objectsOf(data, 'vestings').length > 0;
}

/**
 * The most that can have vested of a security by the end of a day, by its explicit vestings and its accelerations.
 * Accelerated shares count on top of the tranches, although some sources write the tranches as they stand after the
 * acceleration.
 */
export class VestedShares {
  private readonly accelerations: readonly SecurityStep[];
  /** What the first `n` accelerations add up to, in the units of the last of them. */
  private readonly accelerated: Units[] = [0n];
  /** The same as stated, whatever the units. */
  private readonly stated: Units[] = [0n];

  constructor(
    private readonly security: SecurityTimeline,
    private readonly vestings: StatedVestings
  ) {
    const { splits } = security;
    this.accelerations = accelerationsOf(security);
    let [total, stated, day] = [0n, 0n, ''];
    for (const { date, event } of this.accelerations) {
      const units = event.quantity?.units ?? 0n;
      total = splits.scaleBetween(total, day, date) + this.scaledFrom(date, units, splits.countThrough(date));
      stated += units;
      day = date;
      this.accelerated.push(total);
      this.stated.push(stated);
    }
  }

  /** In the units of the day. */
  atMost(date: string): Units {
    const { splits, issuedOn } = this.security;
    const count = this.countThrough(date);
    const last = this.accelerations[count - 1]?.date ?? date;
    return (
      this.scaledFrom(issuedOn, this.vestings.through(date), splits.countThrough(date)) +
      splits.scaleBetween(this.accelerated[count] ?? 0n, last, date)
    );
  }

  /** In the units from before the splits of the day. */
  beforeSplit(date: string): Units {
    const { splits, issuedOn } = this.security;
    const to = splits.countBefore(date);
    const [earlier, count] = [countPrefix(this.accelerations, (step) => step.date < date), this.countThrough(date)];
    const last = this.accelerations[earlier - 1]?.date ?? date;
    return (
      this.scaledFrom(issuedOn, this.vestings.through(date), to) +
      splits.scale(this.accelerated[earlier] ?? 0n, splits.countThrough(last), to) +
      (this.stated[count] ?? 0n) -
      (this.stated[earlier] ?? 0n)
    );
  }

  /** When no split changed the terms. */
  unadjusted(date: string): Units {
    return this.vestings.through(date) + (this.stated[this.countThrough(date)] ?? 0n);
  }

  /** Scales what a record of a day states, which may be in the units from before a split of that day. */
  private scaledFrom(date: string, units: Units, to: number): Units {
    const { splits } = this.security;
    return largest([splits.countThrough(date), splits.countBefore(date)].map((from) => splits.scale(units, from, to)));
  }

  private countThrough(date: string): number {
    return countPrefix(this.accelerations, (step) => step.date <= date);
  }
}

/** The accelerations of a security while it was in use, in date order. */
export function accelerationsOf({ steps }: SecurityTimeline): SecurityStep[] {
  return steps.filter(
    ({ event, endedBy }) =>
      event.action === 'vesting_acceleration' && endedBy === undefined && (event.quantity?.units ?? 0n) > 0n
  );
}

/** The difference that rounding to whole shares explains: none as long as every number is whole. */
export function roundingTolerance({ splits }: SecurityTimeline, ...quantities: Units[]): Units {
  return splits.splits.length > 0 || quantities.some(hasFraction) ? ONE : 0n;
}
