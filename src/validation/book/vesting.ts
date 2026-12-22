import { compareText, countPrefix } from './collections';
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

/** What can have vested of a security over time, by its explicit vestings and its accelerations. */
export class VestedShares {
  private readonly accelerations: readonly SecurityStep[];
  /** What the first `n` accelerations add up to, in the units of the last of them. */
  private readonly accelerated: Units[] = [0n];

  constructor(
    private readonly security: SecurityTimeline,
    private readonly vestings: StatedVestings
  ) {
    this.accelerations = accelerationsOf(security);
    let [total, day] = [0n, ''];
    for (const { date, event } of this.accelerations) {
      total = security.splits.scaleBetween(total, day, date) + (event.quantity?.units ?? 0n);
      day = date;
      this.accelerated.push(total);
    }
  }

  /**
   * The most that can have vested by the end of a day, in that day's units. Accelerated shares count on top of the
   * tranches, although some sources write the tranches as they stand after the acceleration.
   */
  atMost(date: string): Units {
    const { splits, issuedOn } = this.security;
    const count = countPrefix(this.accelerations, (step) => step.date <= date);
    const last = this.accelerations[count - 1]?.date ?? date;
    return (
      splits.scaleBetween(this.vestings.through(date), issuedOn, date) +
      splits.scaleBetween(this.accelerated[count] ?? 0n, last, date)
    );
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
