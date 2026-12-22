import { laterDate } from './dates';
import {
  issuedQuantity,
  isTerminal,
  rankWithinDay,
  type BookEvent,
  type SecurityFamily,
  type StatedQuantity,
} from './events';
import { objectOf, objectsOf, textOf, type BookRecord } from './records';
import { hasFraction, type ClassSplits } from './splits';
import { absolute, ONE, scaleUnits, type Units } from './units';

/**
 * What one security holds over time.
 *
 * The timeline applies every event whatever is wrong with it and goes on from the best state it can tell: an over-draw
 * leaves zero, and a partial event that names no balance still ends its security. It reports nothing. The rule groups
 * read the result.
 */

/** One way to read what a security holds at a moment. The first reading of a list is the default one. */
export interface QuantityReading {
  readonly units: Units;
  /** Differences below this are whole-share rounding: zero until a split leaves a fraction of a share. */
  readonly tolerance: Units;
  /** The class's splits up to this index are in `units`. */
  readonly nextSplit: number;
  /**
   * - `default`: the units rule of {@link ClassSplits}.
   * - `other_side_of_split`: a record dated on a split's day, read in the units from before it.
   * - `unadjusted`: a grant or warrant whose terms the split did not change.
   */
  readonly kind: 'default' | 'other_side_of_split' | 'unadjusted';
}

/** How an event that states a quantity compares with what its security holds. */
export interface Draw {
  readonly quantity: Units;
  /** The reading that fits best: the default one unless only another fits. */
  readonly reading: QuantityReading;
  /** What the reading leaves: negative when the event takes too much. */
  readonly remainder: Units;
}

/** One event on a security, with what the security held when it happened. */
export interface SecurityStep {
  readonly event: BookEvent;
  /** The event's date for the timeline: its own, or the closest known one when that is unreadable. */
  readonly date: string;
  /** The event that had already ended the security, if any. The step then has no effect. */
  readonly endedBy: SecurityStep | undefined;
  /** What the security held before the event, or `undefined` when that is unknown. */
  readonly before: readonly QuantityReading[] | undefined;
  /** Only when both the holding and the event's quantity are known, and the event is not a repeat after the end. */
  readonly draw: Draw | undefined;
  /** Why the holding is not certain enough to call a mismatch an error. */
  readonly uncertainty: string | undefined;
}

/**
 * What a security holds from `from` until `to` (exclusive, open when absent), in the units of `from`. Splits inside the
 * interval do not cut it: scale with `splits.scaleBetween`, or use {@link SecurityTimeline.quantityOn}.
 */
export interface QuantityInterval {
  readonly from: string;
  readonly to?: string;
  readonly units: Units | undefined;
}

export interface SecurityTimeline {
  readonly securityId: string;
  readonly family: SecurityFamily;
  readonly issuance: BookRecord;
  /** The issuance's date for the timeline: its own, or the first event's when that is unreadable. */
  readonly issuedOn: string;
  readonly issued: StatedQuantity | undefined;
  readonly stakeholderId: string | undefined;
  /** The class whose splits scale the quantity, or `undefined` when none can be told. */
  readonly classId: string | undefined;
  readonly splits: ClassSplits;
  readonly steps: readonly SecurityStep[];
  readonly intervals: readonly QuantityInterval[];
  /** The step that ended the security. An option exercised in full has no such step, but holds zero. */
  readonly end: SecurityStep | undefined;
  /** What the security holds at the end of a day, in that day's units, or `undefined` when unknown. */
  quantityOn: (date: string) => Units | undefined;
}

export interface TimelineInput {
  readonly securityId: string;
  readonly family: SecurityFamily;
  readonly issuance: BookRecord;
  readonly classId: string | undefined;
  /** The splits that change the quantity: not the one a reissuance made this security for. */
  readonly splits: ClassSplits;
  /** A reason that holds for the whole life of the security. */
  readonly uncertainty: string | undefined;
  readonly events: readonly BookEvent[];
  /** What the issuance of a balance or result security states. */
  readonly issuedBy: (securityId: string) => { date: string | undefined; quantity: Units | undefined } | undefined;
}

const NO_DATE = '0000-01-01';

/** Interest makes a convertible worth more than its principal, so amounts above the principal can be truthful. */
export function mayAccrueInterest(issuance: BookRecord): boolean {
  if (textOf(issuance.data, 'convertible_type') !== 'SAFE') return true;
  return objectsOf(issuance.data, 'conversion_triggers').some((trigger) => {
    const mechanism = objectOf(objectOf(trigger, 'conversion_right') ?? {}, 'conversion_mechanism') ?? {};
    const type = textOf(mechanism, 'type');
    return type === 'CONVERTIBLE_NOTE_CONVERSION' || type === 'CUSTOM_CONVERSION';
  });
}

export function buildTimeline(input: TimelineInput): SecurityTimeline {
  const { issuance, splits, family } = input;
  const issued = issuedQuantity(issuance);
  const issuedOn = issuance.date ?? firstDate(input.events) ?? NO_DATE;
  const ordered = orderEvents(input, issuedOn);

  let readings = issued === undefined || issued.units < 0n ? undefined : issuedReadings(input, issued.units, issuedOn);
  let { uncertainty } = input;
  let end: SecurityStep | undefined;
  const steps: SecurityStep[] = [];
  const intervals = new IntervalList(issuedOn, readings?.[0]?.units);

  for (const { event, date } of ordered) {
    const terminal = isTerminal(event.action);
    const draws = event.action === 'exercise' || event.action === 'release';
    if (end !== undefined || (!terminal && !draws)) {
      steps.push({ event, date, endedBy: end, before: undefined, draw: undefined, uncertainty });
      continue;
    }

    const before = readings === undefined ? undefined : advance(readings, input, date);
    if (before !== undefined && before.length > MAX_READINGS) {
      before.length = MAX_READINGS;
      uncertainty ??= 'splits on the days of several events allow too many readings to follow';
    }
    const quantity = usableQuantity(event, issued);
    let draw: Draw | undefined;
    if (before !== undefined && quantity !== undefined) {
      draw = terminal ? drawTerminal(before, quantity, event, input, date) : drawPart(before, quantity);
    }
    const step: SecurityStep = { event, date, endedBy: undefined, before, draw, uncertainty };
    steps.push(step);

    if (terminal) {
      if (movesNothing(event)) continue;
      end = step;
      intervals.set(date, 0n);
    } else {
      readings = draw === undefined || before === undefined ? undefined : remaining(before, draw);
      if (family === 'warrant') uncertainty ??= 'the warrant was exercised before, by a quantity OCF does not record';
      if (event.action === 'release' && textOf(issuance.data, 'compensation_type') === 'RSU') {
        uncertainty ??= 'performance units may have paid out more or less than their target before';
      }
      intervals.set(date, readings?.[0]?.units);
    }
  }

  return {
    securityId: input.securityId,
    family,
    issuance,
    issuedOn,
    issued,
    stakeholderId: textOf(issuance.data, 'stakeholder_id'),
    classId: input.classId,
    splits,
    steps,
    intervals: intervals.list,
    end,
    quantityOn: (date) => {
      const interval = intervals.at(date);
      if (interval === undefined) return 0n;
      return interval.units === undefined ? undefined : splits.scaleBetween(interval.units, interval.from, date);
    },
  };
}

class IntervalList {
  readonly list: QuantityInterval[];

  constructor(from: string, units: Units | undefined) {
    this.list = [{ from, units }];
  }

  /** Several changes on one day leave one interval, which holds the state at the end of the day. */
  set(from: string, units: Units | undefined): void {
    const last = this.list.pop();
    if (last !== undefined && last.from < from) this.list.push({ ...last, to: from });
    this.list.push({ from, units });
  }

  at(date: string): QuantityInterval | undefined {
    for (let index = this.list.length - 1; index >= 0; index -= 1) {
      const interval = this.list[index];
      if (interval !== undefined && interval.from <= date) return interval;
    }
    return undefined;
  }
}

function firstDate(events: readonly BookEvent[]): string | undefined {
  let first: string | undefined;
  for (const { record } of events) {
    if (record.date !== undefined && (first === undefined || record.date < first)) first = record.date;
  }
  return first;
}

interface DatedEvent {
  readonly event: BookEvent;
  readonly date: string;
}

function orderEvents(input: TimelineInput, issuedOn: string): DatedEvent[] {
  return input.events
    .map((event) => {
      const outputId = event.balanceId ?? event.resultIds[0];
      const outputDate = outputId === undefined ? undefined : input.issuedBy(outputId)?.date;
      const date = event.record.date ?? outputDate ?? issuedOn;
      return { event, own: date, date: laterDate(date, issuedOn) };
    })
    .sort(
      (a, b) =>
        (a.own < b.own ? -1 : a.own > b.own ? 1 : 0) ||
        rankWithinDay(a.event.action) - rankWithinDay(b.event.action) ||
        a.event.record.position - b.event.record.position
    );
}

/** The event's quantity when it can be compared with what the security holds. */
function usableQuantity(event: BookEvent, issued: StatedQuantity | undefined): Units | undefined {
  const { quantity } = event;
  if (quantity === undefined || quantity.units < 0n) return undefined;
  // A converted quantity of a convertible is in security units, not money. It is compared all the same, because the
  // finding is only ever a warning.
  if (event.action === 'conversion') return quantity.units;
  return quantity.currency === issued?.currency ? quantity.units : undefined;
}

function issuedReadings(input: TimelineInput, units: Units, date: string): QuantityReading[] {
  const { splits } = input;
  const through = splits.countThrough(date);
  const before = splits.countBefore(date);
  const start = { units, tolerance: 0n };
  const readings: QuantityReading[] = [{ ...start, nextSplit: through, kind: 'default' }];
  if (before < through) readings.push({ ...start, nextSplit: before, kind: 'other_side_of_split' });
  return readings;
}

/** Applies the splits up to a record's date to every reading, and keeps the readings the date leaves open. */
function advance(readings: readonly QuantityReading[], input: TimelineInput, date: string): QuantityReading[] {
  const { splits, family } = input;
  const through = splits.countThrough(date);
  if (readings.every((reading) => reading.kind === 'unadjusted' || reading.nextSplit >= through)) return [...readings];

  const before = splits.countBefore(date);
  const adjustable = family === 'equity_compensation' || family === 'warrant';
  const after: QuantityReading[] = [];
  const alternatives: QuantityReading[] = [];
  for (const reading of readings) {
    if (reading.kind === 'unadjusted') {
      alternatives.push(reading);
      continue;
    }
    after.push(applySplits(reading, input, through));
    if (before < through && reading.nextSplit <= before) {
      alternatives.push({ ...applySplits(reading, input, before), kind: 'other_side_of_split' });
    }
    if (adjustable && reading.kind === 'default' && reading.nextSplit < through) {
      alternatives.push({ ...reading, kind: 'unadjusted' });
    }
  }
  return distinct([...after, ...alternatives]);
}

/** Every event on the day of a split can double the readings. */
const MAX_READINGS = 64;

function distinct(readings: readonly QuantityReading[]): QuantityReading[] {
  const seen = new Set<string>();
  return readings.filter((reading) => {
    const key = `${reading.units}/${reading.kind === 'unadjusted' ? 'unadjusted' : reading.nextSplit}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function applySplits(reading: QuantityReading, input: TimelineInput, to: number): QuantityReading {
  let { units, tolerance } = reading;
  for (let index = reading.nextSplit; index < to; index += 1) {
    const split = input.splits.splits[index];
    if (split === undefined) continue;
    units = scaleUnits(units, split.numerator, split.denominator);
    tolerance = scaleUnits(tolerance, split.numerator, split.denominator);
    // A number that was rounded before can be left with a fraction where the exact one is not.
    const isWhole = !hasFraction(units) && (tolerance === 0n || split.numerator % split.denominator === 0n);
    if (!isWhole) tolerance += ONE;
  }
  return { ...reading, units, tolerance, nextSplit: Math.max(reading.nextSplit, to) };
}

/** Whether an event is stated to take zero and to leave its security in place, so that it changes nothing. */
export function movesNothing({ quantity, balanceId }: BookEvent): boolean {
  return quantity?.units === 0n && balanceId === undefined;
}

/** Whether two quantities are equal, or differ only by the rounding that a split allows. */
export function equalWithin(a: Units, b: Units, tolerance: Units): boolean {
  return a === b || absolute(a - b) < tolerance;
}

/** Whether the event leaves nothing of its security, whole-share rounding aside. */
export function takesEverything({ remainder, reading }: Draw): boolean {
  return equalWithin(remainder, 0n, reading.tolerance);
}

/** A quantity a balance may state. */
export interface BalanceReading {
  readonly units: Units;
  readonly tolerance: Units;
}

/**
 * What the balance of an event may state when a reading leaves `remainder`. The first is in the units of the balance's
 * own date. It may also be in those from before a split of that day, or repeat the units of the event.
 */
export function balanceReadings(
  { kind, nextSplit, tolerance }: QuantityReading,
  remainder: Units,
  splits: ClassSplits,
  heldOn: string
): [BalanceReading, ...BalanceReading[]] {
  const asStated: BalanceReading = { units: remainder, tolerance };
  if (kind === 'unadjusted') return [asStated];
  const [first, ...others] = [...new Set([splits.countThrough(heldOn), splits.countBefore(heldOn), nextSplit])]
    .filter((end) => end > nextSplit)
    .map((end): BalanceReading => {
      const units = splits.scale(remainder, nextSplit, end);
      return {
        units,
        tolerance: splits.scale(tolerance, nextSplit, end) + (hasFraction(units) || tolerance > 0n ? ONE : 0n),
      };
    });
  return first === undefined ? [asStated] : [first, ...others, asStated];
}

function drawTerminal(
  readings: readonly QuantityReading[],
  quantity: Units,
  event: BookEvent,
  input: TimelineInput,
  date: string
): Draw | undefined {
  const balance = event.balanceId === undefined ? undefined : input.issuedBy(event.balanceId);
  const fits = (reading: QuantityReading): boolean => {
    const remainder = reading.units - quantity;
    if (remainder < 0n && !equalWithin(remainder, 0n, reading.tolerance)) return false;
    if (event.balanceId !== undefined && balance?.quantity === undefined) return remainder > 0n;
    const held = balance?.quantity;
    if (held === undefined) return equalWithin(remainder, 0n, reading.tolerance);
    return balanceReadings(reading, remainder, input.splits, balance?.date ?? date).some(({ units, tolerance }) =>
      equalWithin(held, units, tolerance)
    );
  };
  const reading =
    readings.find(fits) ?? readings.find(({ units, tolerance }) => units - quantity + tolerance >= 0n) ?? readings[0];
  return reading === undefined ? undefined : { quantity, reading, remainder: reading.units - quantity };
}

function drawPart(readings: readonly QuantityReading[], quantity: Units): Draw | undefined {
  const reading = readings.find((candidate) => covers(candidate, quantity)) ?? readings[0];
  return reading === undefined ? undefined : { quantity, reading, remainder: reading.units - quantity };
}

function covers({ units, tolerance }: QuantityReading, quantity: Units): boolean {
  return units >= quantity || equalWithin(units, quantity, tolerance);
}

function remaining(readings: readonly QuantityReading[], draw: Draw): QuantityReading[] {
  const covering = readings.filter((reading) => covers(reading, draw.quantity));
  const left = covering.map((reading) => ({ ...reading, units: atLeastZero(reading.units - draw.quantity) }));
  // After an over-draw nothing is left, whichever way the splits are read.
  return left.length > 0 ? left : [{ ...draw.reading, units: 0n }];
}

function atLeastZero(units: Units): Units {
  return units < 0n ? 0n : units;
}
