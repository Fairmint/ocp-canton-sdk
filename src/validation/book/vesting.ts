import { compareText } from './collections';
import { parseDate } from './dates';
import { objectsOf, textOf, unitsOf, type BookRecord } from './records';
import { hasFraction } from './splits';
import type { SecurityStep, SecurityTimeline } from './timeline';
import { ONE, type Units } from './units';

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
    let low = 0;
    let high = this.dates.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (matches(this.dates[middle] ?? '')) low = middle + 1;
      else high = middle;
    }
    return this.totals[low] ?? 0n;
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
 * The most that can have vested by the end of a day, in that day's units. Accelerated shares count on top of the
 * tranches, although some sources write the tranches as they stand after the acceleration.
 */
export function vestedAtMost(
  { splits, issuedOn }: SecurityTimeline,
  vestings: StatedVestings,
  accelerations: readonly SecurityStep[],
  date: string
): Units {
  let vested = splits.scaleBetween(vestings.through(date), issuedOn, date);
  for (const step of accelerations) {
    if (step.date <= date) vested += splits.scaleBetween(step.event.quantity?.units ?? 0n, step.date, date);
  }
  return vested;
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
