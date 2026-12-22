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
import { exactly, type ClassSplits, type RoundedUnits } from './splits';
import { absolute, largest, ONE, smallest, type Units } from './units';

/**
 * What one security holds over time.
 *
 * The timeline applies every event whatever is wrong with it and goes on from the best state it can tell: an over-draw
 * leaves zero, and a partial event that names no balance still ends its security. It reports nothing. The rule groups
 * read the result.
 */

/** One way to read what a security holds at a moment. The first reading of a list is the default one. */
export interface QuantityReading extends RoundedUnits {
  /** The class's splits up to this index are in `units`. */
  readonly nextSplit: number;
  /**
   * - `default`: the units rule of {@link ClassSplits}.
   * - `other_side_of_split`: with some record of a split's day read in the units from before it.
   * - `unadjusted`: a grant or warrant whose terms the split did not change.
   */
  readonly kind: 'default' | 'other_side_of_split' | 'unadjusted';
}

/** How an event that states a quantity compares with what its security holds. */
export interface Draw {
  /** In the units of the reading. */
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
  /**
   * Only when both the holding and the event's quantity are known, and the event is not a repeat after the end. For a
   * warrant that was exercised before, only when the event does not even fit what it held until then.
   */
  readonly draw: Draw | undefined;
  /** Why a mismatch is not certain to be an error. Absent for numbers that not even that reason explains. */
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
  /** Whether what it is worth can change with no event: a convertible with interest, or a warrant of no fixed quantity. */
  readonly mayVary: boolean;
  /** Why what it holds on another day than that of its issuance is not certain, whatever events do to it. */
  readonly uncertainty: string | undefined;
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

  let holding = issued === undefined || issued.units < 0n ? undefined : issuedHolding(input, issued.units, issuedOn);
  /**
   * Stock units before their first release, or a warrant before its first exercise. A payout, or an exercise of a
   * quantity that OCF does not record, explains any number that is left, up to these.
   */
  let target: Holding | undefined;
  const initialUncertainty = input.uncertainty ?? splits.doubtOn(issuedOn);
  let uncertainty = initialUncertainty;
  let end: SecurityStep | undefined;
  const steps: SecurityStep[] = [];
  const intervals = new IntervalList(issuedOn, holding?.readings[0]?.units);

  for (const { event, date } of ordered) {
    const terminal = isTerminal(event.action);
    const draws = event.action === 'exercise' || event.action === 'release';
    if (end !== undefined || (!terminal && !draws)) {
      steps.push({ event, date, endedBy: end, before: undefined, draw: undefined, uncertainty });
      continue;
    }

    uncertainty ??= splits.doubtOn(date);
    const before = holding === undefined ? undefined : advance(holding, input, date);
    target = target === undefined ? undefined : advance(target, input, date);
    const quantity = usableQuantity(event, issued);
    let draw: Draw | undefined;
    let doubt = uncertainty;
    if (before !== undefined && quantity !== undefined) {
      const left = terminal ? leftBy(event, input, date) : undefined;
      draw = left === undefined ? drawPart(before, quantity, splits) : drawTerminal(before, quantity, left, splits);
      const isBounded = target !== undefined || before.isIncomplete;
      if (
        doubt === undefined &&
        isBounded &&
        mayBeTrue(target ?? before, target !== undefined, quantity, left, splits)
      ) {
        doubt =
          target === undefined
            ? 'splits on the days of several events allow too many readings to follow'
            : 'performance units may have paid out more or less than their target before';
      }
    } else if (family === 'warrant' && terminal && target !== undefined && quantity !== undefined) {
      // What an exercise left is unknown, but it is no more than there was.
      const left = leftBy(event, input, date);
      if (!mayBeTrue(target, true, quantity, left, splits)) draw = drawTerminal(target, quantity, left, splits);
    }
    const step: SecurityStep = { event, date, endedBy: undefined, before: before?.readings, draw, uncertainty: doubt };
    steps.push(step);

    if (terminal) {
      if (movesNothing(event)) continue;
      end = step;
      intervals.set(date, 0n);
    } else {
      holding = before === undefined || quantity === undefined ? undefined : remaining(before, quantity, splits);
      if (family === 'warrant') {
        target ??= before;
        uncertainty ??= 'the warrant was exercised before, by a quantity OCF does not record';
      }
      if (event.action === 'release' && textOf(issuance.data, 'compensation_type') === 'RSU') target ??= before;
      intervals.set(date, holding?.readings[0]?.units);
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
    mayVary:
      family === 'convertible'
        ? mayAccrueInterest(issuance)
        : family === 'warrant' && textOf(issuance.data, 'quantity_source') !== 'INSTRUMENT_FIXED',
    uncertainty: initialUncertainty,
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

/** A part of a quantity, in the units of the day it is taken. */
export interface Part {
  /** The most that the whole quantity can be on that day. */
  readonly whole: Units;
  /** How much the part takes beyond what those before it left, in the reading that fits best. */
  readonly excess: Units;
}

/**
 * Follows parts of a quantity, given in date order, that every split scales. A quantity of the day of a split can be in
 * the units of either side.
 */
export function partsOf(quantity: Units, splits: ClassSplits, issuedOn: string): (units: Units, date: string) => Part {
  const scaled = { splits, family: 'stock' } as const;
  let whole = issuedHolding(scaled, quantity, issuedOn);
  let left = whole;
  return (units, date) => {
    [whole, left] = [advance(whole, scaled, date), advance(left, scaled, date)];
    const draws = waysToDraw(left, units, splits);
    left = remaining(left, units, splits);
    return {
      whole: largest(whole.readings.map((reading) => reading.units)),
      excess: draws.some((draw) => covers(draw.reading, draw.quantity))
        ? 0n
        : smallest(draws.map(({ remainder }) => -remainder)),
    };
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
        (a.own < b.own ? -1 : a.own > b.own ? 1 : 0) || rankWithinDay(a.event.action) - rankWithinDay(b.event.action)
    );
}

/** The event's quantity when it can be compared with what the security holds. */
function usableQuantity(event: BookEvent, issued: StatedQuantity | undefined): Units | undefined {
  const { quantity } = event;
  if (quantity === undefined || quantity.units < 0n) return undefined;
  if (event.action === 'conversion') {
    // A converted quantity of a convertible is in security units, not money. One unit with no balance is the whole note.
    // Any other number is compared all the same, because the finding is only ever a warning.
    const isWholeNote =
      event.families.includes('convertible') && quantity.units === ONE && event.balanceId === undefined;
    return isWholeNote ? undefined : quantity.units;
  }
  return quantity.currency === issued?.currency ? quantity.units : undefined;
}

/**
 * Every reading of what a security holds on a day. On the day of a split, some are in the units from before it, for the
 * events of that day only: the first readings always hold for later days too.
 */
interface Holding {
  readonly date: string;
  readonly readings: readonly QuantityReading[];
  /** Whether readings were left out. Those that are left then hold the least and the most that is possible. */
  readonly isIncomplete: boolean;
}

function issuedHolding({ splits }: Pick<TimelineInput, 'splits'>, units: Units, date: string): Holding {
  const [through, before] = [splits.countThrough(date), splits.countBefore(date)];
  const readings: QuantityReading[] = [{ ...exactly(units), nextSplit: through, kind: 'default' }];
  if (before < through) {
    const kind = 'other_side_of_split';
    readings.push({ ...splits.carry(exactly(units), before, through), nextSplit: through, kind });
    readings.push({ ...exactly(units), nextSplit: before, kind });
  }
  return { date, readings, isIncomplete: false };
}

/** Applies the splits up to a later day to every reading, and adds the readings that the day leaves open. */
function advance(
  holding: Holding,
  { splits, family }: Pick<TimelineInput, 'splits' | 'family'>,
  date: string
): Holding {
  if (date === holding.date) return holding;
  const own = splits.countThrough(holding.date);
  const readings = holding.readings.filter(({ kind, nextSplit }) => kind === 'unadjusted' || nextSplit >= own);
  const [through, before] = [splits.countThrough(date), splits.countBefore(date)];
  if (through === own) return { ...holding, date, readings };

  const adjustable = family === 'equity_compensation' || family === 'warrant';
  const after: QuantityReading[] = [];
  const earlier: QuantityReading[] = [];
  const unadjusted: QuantityReading[] = [];
  for (const reading of readings) {
    if (reading.kind === 'unadjusted') {
      unadjusted.push(reading);
      continue;
    }
    after.push({ ...reading, ...splits.carry(reading, own, through), nextSplit: through });
    if (before < through) {
      const kind = 'other_side_of_split';
      earlier.push({ ...splits.carry(reading, own, before), nextSplit: before, kind });
    }
    if (adjustable) unadjusted.push({ ...reading, kind: 'unadjusted' });
  }
  return limited({ ...holding, date, readings: distinct([...after, ...earlier, ...unadjusted]) });
}

/** Every event on the day of a split can double the readings. */
const MAX_READINGS = 64;

/** Leaves the first reading and the outermost ones when there are too many to follow. */
function limited(holding: Holding): Holding {
  if (!holding.isIncomplete && holding.readings.length <= MAX_READINGS) return holding;
  const kept = new Set(holding.readings.slice(0, 1));
  for (const { least, most } of boundsOf(holding)) kept.add(least).add(most);
  return { ...holding, readings: [...kept], isIncomplete: true };
}

interface Bounds {
  readonly least: QuantityReading;
  readonly most: QuantityReading;
}

const unitsKey = ({ kind, nextSplit }: QuantityReading): string =>
  kind === 'unadjusted' ? 'unadjusted' : `${nextSplit}`;

/** The outermost readings in each of the units that a holding is read in. */
function boundsOf({ readings }: Holding): Iterable<Bounds> {
  const bounds = new Map<string, Bounds>();
  for (const reading of readings) {
    const { least, most } = bounds.get(unitsKey(reading)) ?? { least: reading, most: reading };
    bounds.set(unitsKey(reading), {
      least: reading.units < least.units ? reading : least,
      most: reading.units > most.units ? reading : most,
    });
  }
  return bounds.values();
}

function distinct(readings: readonly QuantityReading[]): QuantityReading[] {
  const seen = new Set<string>();
  return readings.filter((reading) => {
    const key = `${reading.units}/${unitsKey(reading)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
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

/**
 * The day of the last exercise or release, up to a given day if there is one, when that leaves nothing of the security.
 * Unlike a holding of zero, this includes a fraction of a share that a split left and nobody can exercise.
 */
export function usedUpOn({ steps }: SecurityTimeline, asOf?: string): string | undefined {
  const last = steps
    .filter(({ event: { action }, date }) => {
      const draws = action === 'exercise' || action === 'release';
      return draws && (asOf === undefined || date <= asOf);
    })
    .pop();
  const draw = last?.draw;
  return draw !== undefined && (draw.remainder <= 0n || takesEverything(draw)) ? last?.date : undefined;
}

/** What the balance of an event may state when a reading leaves `remainder`. The first is that of the units rule. */
export function balanceReadings(
  { kind, nextSplit, tolerance }: QuantityReading,
  remainder: Units,
  splits: ClassSplits,
  heldOn: string
): [RoundedUnits, ...RoundedUnits[]] {
  const left = { units: remainder, tolerance };
  return kind === 'unadjusted' ? [left] : splits.readingsOn(heldOn, left, nextSplit);
}

/** What an event that ends its security says is left: nothing, or a balance whose quantity may be unknown. */
interface Left {
  readonly units: Units | undefined;
  readonly date: string;
}

function leftBy({ balanceId }: BookEvent, { issuedBy }: TimelineInput, date: string): Left {
  if (balanceId === undefined) return { units: 0n, date };
  const balance = issuedBy(balanceId);
  return { units: balance?.quantity, date: balance?.date ?? date };
}

function drawTerminal({ readings }: Holding, quantity: Units, left: Left, splits: ClassSplits): Draw | undefined {
  const { units: held } = left;
  const fits = (reading: QuantityReading): boolean => {
    const remainder = reading.units - quantity;
    if (remainder < 0n && !equalWithin(remainder, 0n, reading.tolerance)) return false;
    if (held === undefined) return remainder > 0n;
    return balanceReadings(reading, remainder, splits, left.date).some(({ units, tolerance }) =>
      equalWithin(held, units, tolerance)
    );
  };
  // What a split of the day would round away of the rest must not hide the reading that leaves none.
  const isTaken = ({ units, tolerance }: QuantityReading): boolean =>
    held === 0n && equalWithin(units, quantity, tolerance);
  const reading =
    readings.find(isTaken) ??
    readings.find(fits) ??
    readings.find((candidate) => covers(candidate, quantity)) ??
    readings[0];
  return reading === undefined ? undefined : { quantity, reading, remainder: reading.units - quantity };
}

/**
 * Whether what an event takes and leaves is within bounds: those of the readings, or anything up to the most of them.
 */
function mayBeTrue(
  holding: Holding,
  isUpperBound: boolean,
  quantity: Units,
  left: Left | undefined,
  splits: ClassSplits
): boolean {
  return [...boundsOf(holding)].some(({ least, most }) => {
    if (!covers(most, quantity)) return false;
    if (left?.units === undefined) return true;
    const held = left.units;
    const remainder = (units: Units): RoundedUnits[] =>
      balanceReadings(most, atLeastZero(units - quantity), splits, left.date);
    const lowest = remainder(isUpperBound ? 0n : least.units);
    return remainder(most.units).some(
      ({ units, tolerance }, index) => held <= units + tolerance && held >= (lowest[index]?.units ?? 0n) - tolerance
    );
  });
}

/**
 * The ways to take part of a holding. On the day of a split, the quantity may be in the units from before it even when
 * other events of the day are not, because nothing tells the order of a day.
 */
function waysToDraw({ date, readings }: Holding, quantity: Units, splits: ClassSplits): Draw[] {
  const [through, before] = [splits.countThrough(date), splits.countBefore(date)];
  const draws = readings.map((reading) => ({ quantity, reading, remainder: reading.units - quantity }));
  if (before === through) return draws;
  const { units, tolerance } = splits.carry(exactly(quantity), before, through);
  for (const reading of readings) {
    if (reading.kind === 'unadjusted' || reading.nextSplit < through) continue;
    draws.push({
      quantity: units,
      reading: { ...reading, tolerance: reading.tolerance + tolerance, kind: 'other_side_of_split' },
      remainder: reading.units - units,
    });
  }
  return draws;
}

function drawPart(holding: Holding, quantity: Units, splits: ClassSplits): Draw | undefined {
  const draws = waysToDraw(holding, quantity, splits);
  return draws.find((draw) => covers(draw.reading, draw.quantity)) ?? draws[0];
}

function covers({ units, tolerance }: QuantityReading, quantity: Units): boolean {
  return units >= quantity || equalWithin(units, quantity, tolerance);
}

function remaining(holding: Holding, quantity: Units, splits: ClassSplits): Holding {
  const { date, readings, isIncomplete } = holding;
  const nextSplit = splits.countThrough(date);
  // What is certain for later days comes first.
  const draws = waysToDraw(holding, quantity, splits).sort((a, b) => Number(isEarlier(a)) - Number(isEarlier(b)));
  function isEarlier({ reading }: Draw): boolean {
    return reading.kind !== 'unadjusted' && reading.nextSplit < nextSplit;
  }
  const covering = draws.filter((draw) => covers(draw.reading, draw.quantity));
  const [first] = readings;
  // After an over-draw nothing is left, whichever way the splits are read.
  if (covering.length === 0) return { ...holding, readings: first ? [{ ...first, units: 0n, nextSplit }] : [] };
  // The least that is possible may be less than the least that was followed.
  const left = (isIncomplete ? draws : covering).map(({ reading, remainder }) => ({
    ...reading,
    units: atLeastZero(remainder),
  }));
  return limited({ ...holding, readings: distinct(left) });
}

function atLeastZero(units: Units): Units {
  return units < 0n ? 0n : units;
}
