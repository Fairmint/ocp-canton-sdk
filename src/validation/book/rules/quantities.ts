import type { Book, EventEffect } from '../book';
import type { OcfBookRuleId } from '../catalogue';
import {
  countsOtherUnits,
  eventQuantity,
  ISSUANCE_FAMILIES,
  issuedQuantity,
  isTerminal,
  type BookEvent,
  type EventAction,
} from '../events';
import { forEachObject, textOf, unitsOf, type BookRecord } from '../records';
import type { Reporter } from '../report';
import { exactly, MANY, type ClassSplits, type RoundedUnits } from '../splits';
import {
  balanceReadings,
  equalWithin,
  movesNothing,
  takesEverything,
  type Draw,
  type SecurityTimeline,
} from '../timeline';
import { absolute, formatUnits, largest, ONE, scaleUnits, smallest, sum, type Units } from '../units';

/** Quantities against what is there: signs, over-draws, balances, and sums of what an event creates. */
export function checkQuantities(book: Book, report: Reporter): void {
  for (const record of book.allRecords) checkSign(record, report);

  for (const event of book.events) {
    for (const effect of book.effectsOf(event)) checkDraw(event, effect, book, report);
    if (countsOtherUnits(event)) checkConversionBalance(event, book, report);
    if (event.action === 'transfer') checkTransferResults(event, book, report);
    if (event.action === 'consolidation') checkConsolidation(event, book, report);
    if (event.action === 'reissuance') checkReissuance(event, book, report);
  }
}

/** The numbers beside the quantity of a record. Zero is the normal way to close a plan or class: only signs matter. */
const NUMBER_FIELDS: ReadonlySet<string> = new Set([
  'initial_shares_authorized',
  'new_shares_authorized',
  'initial_shares_reserved',
  'shares_reserved',
  'votes_per_share',
  'liquidation_preference_multiple',
  'participation_cap_multiple',
  'converts_to_quantity',
]);

/** The records whose quantity the register keeps lots with. */
const LOT_RECORDS: ReadonlySet<string> = new Set([
  'TX_STOCK_ISSUANCE',
  'TX_STOCK_CANCELLATION',
  'TX_STOCK_REPURCHASE',
  'TX_STOCK_CONVERSION',
  'TX_STOCK_TRANSFER',
]);

/** The negative amounts of money and other numbers of a record, by field. */
function negativeNumbers(data: BookRecord['data']): Map<string, Units> {
  const found = new Map<string, Units>();
  forEachObject(data, (object, place) => {
    const amount = textOf(object, 'currency') === undefined ? undefined : unitsOf(object, 'amount');
    if (amount !== undefined && amount < 0n) found.set(place, amount);
    for (const field of Object.keys(object)) {
      const units = NUMBER_FIELDS.has(field) ? unitsOf(object, field) : undefined;
      if (units !== undefined && units < 0n) found.set(field, units);
    }
  });
  return found;
}

function checkSign(record: BookRecord, report: Reporter): void {
  const { data, type } = record;
  const moved = ISSUANCE_FAMILIES.has(type) ? issuedQuantity(record) : eventQuantity(record);
  const securityId = textOf(data, 'security_id');
  const securityIds = securityId === undefined ? [] : [securityId];
  const negative = negativeNumbers(data);
  if (moved !== undefined && moved.units < 0n) negative.set(moved.field, moved.units);
  for (const [field, units] of negative) {
    report.add(LOT_RECORDS.has(type) && field === moved?.field ? 'negative_stock_quantity' : 'negative_quantity', {
      record,
      path: field,
      message: `${record.subject} has a negative ${field}: ${formatUnits(units)}`,
      securityIds,
      details: { field, value: formatUnits(units) },
    });
  }
  // A convertible given for services has no amount invested, and says what was given instead.
  const isExplained = type === 'TX_CONVERTIBLE_ISSUANCE' && Boolean(textOf(data, 'consideration_text')?.trim());
  if (moved?.units === 0n && !isExplained) {
    report.add('zero_quantity', {
      record,
      message: `${record.subject} has a ${moved.field} of zero`,
      securityIds,
      details: { field: moved.field },
    });
  }
}

type SumRule =
  | 'overdraw'
  | 'partial_without_balance'
  | 'stock_partial_without_balance'
  | 'balance_quantity'
  | 'transfer_results'
  | 'consolidation_sum'
  | 'reissuance_sum';

interface Mismatch {
  readonly event: BookEvent;
  readonly securityIds: readonly string[];
  readonly expected: Units;
  readonly actual: Units;
  readonly message: string;
  /** Why the numbers may be true all the same. */
  readonly uncertainty: string | undefined;
  readonly details?: Readonly<Record<string, unknown>>;
}

/** Reports a sum that is wrong, as an error only when every number in it is certain. */
function reportMismatch(rule: SumRule, mismatch: Mismatch, report: Reporter): ReturnType<Reporter['add']> {
  const { event, securityIds, expected, actual, message, uncertainty, details } = mismatch;
  const numbers = { expected: formatUnits(expected), actual: formatUnits(actual), ...details };
  if (uncertainty === undefined) {
    return report.add(rule, { record: event.record, message, securityIds, details: numbers });
  }
  return report.add('quantity_mismatch_uncertain', {
    record: event.record,
    path: rule,
    message: `${message} (not certain: ${uncertainty})`,
    securityIds,
    details: { check: rule satisfies OcfBookRuleId, uncertainty, ...numbers },
  });
}

/** What of an event is compared with its security: one event can raise the same question about each. */
type ComparedField = 'quantity' | 'balance_security_id' | 'resulting_security_ids';

function reportRounding(
  event: BookEvent,
  field: ComparedField,
  expected: Units,
  actual: Units,
  securityIds: readonly string[],
  report: Reporter
): void {
  report.add('split_rounding', {
    record: event.record,
    path: field,
    message: `${event.record.subject} is off by less than a share after a split: ${formatUnits(actual)} instead of ${formatUnits(expected)}`,
    securityIds,
    details: { expected: formatUnits(expected), actual: formatUnits(actual) },
  });
}

function reportOtherReading(
  event: BookEvent,
  field: ComparedField,
  securityIds: readonly string[],
  report: Reporter,
  details: Record<string, unknown>
): void {
  report.add('split_units_ambiguous', {
    record: event.record,
    path: field,
    message: `The quantities of ${event.record.subject} only fit in units from before a split`,
    securityIds,
    details,
  });
}

/** What the issuance of a balance or result states, when it can be compared with the source. */
function issuedTo(id: string, source: SecurityTimeline, book: Book): Units | undefined {
  const issued = book.securities.get(id)?.issued;
  return issued === undefined || issued.units < 0n || issued.currency !== source.issued?.currency
    ? undefined
    : issued.units;
}

/** OCF calls a convertible transfer "a transfer or secondary sale", and its amount "monetary value transferred". */
function priceDoubt({ action }: BookEvent, family: SecurityTimeline['family']): string | undefined {
  return family === 'convertible' && action === 'transfer'
    ? 'the amount may be the price of the sale, not the principal'
    : undefined;
}

function checkDraw(event: BookEvent, { security, step }: EventEffect, book: Book, report: Reporter): void {
  const { draw } = step;
  if (draw === undefined || movesNothing(event)) return;
  const { record, action, balanceId } = event;
  const { securityId, family } = security;
  const { reading, quantity, remainder } = draw;
  const available = reading.units;
  const balance = balanceId === undefined ? undefined : book.securities.get(balanceId);
  const balanceOn = balance?.issuedOn;
  // A converted quantity of a convertible counts security units, while the convertible holds money.
  const ownUncertainty = countsOtherUnits(event)
    ? 'the converted quantity may count something other than the principal'
    : (step.uncertainty ?? priceDoubt(event, family) ?? book.unitsDoubt(family, security.issuedOn, step.date));
  const uncertainty =
    ownUncertainty ?? balance?.uncertainty ?? book.unitsDoubt(family, step.date, balanceOn ?? step.date);

  if (remainder < 0n && !takesEverything(draw)) {
    const cause = reportMismatch(
      'overdraw',
      {
        event,
        securityIds: [securityId],
        expected: available,
        actual: quantity,
        message: `${record.subject} takes ${formatUnits(quantity)}, but only ${formatUnits(available)} remain of ${securityId}`,
        uncertainty: ownUncertainty ?? reasonForMore(security, action),
      },
      report
    );
    for (const id of [securityId, balanceId, ...event.resultIds]) if (id !== undefined) report.blame(id, cause);
    return;
  }

  if (reading.kind !== 'default') {
    reportOtherReading(event, 'quantity', [securityId], report, {
      reading: reading.kind,
      held: formatUnits(available),
      heldByDefault: formatUnits(step.before?.[0]?.units ?? available),
    });
  }
  if (!isTerminal(action) || balanceId === securityId) {
    if (remainder < 0n) reportRounding(event, 'quantity', available, quantity, [securityId], report);
    return;
  }

  const held = balanceId === undefined ? 0n : issuedTo(balanceId, security, book);
  if (takesEverything(draw)) {
    if (balanceId === undefined) {
      if (remainder !== 0n) reportRounding(event, 'balance_security_id', available, quantity, [securityId], report);
      return;
    }
    if (held === undefined || held === 0n) {
      report.add('balance_on_full_event', {
        record,
        message: `${record.subject} takes all of ${securityId}, but names ${balanceId} as its balance`,
        securityIds: [securityId, balanceId],
      });
      return;
    }
  }

  if (balanceId === undefined) {
    const candidate = book.unnamedBalances.afterStep.get(step);
    // Interest only adds to the principal, so taking less than the principal is a partial event even with interest.
    const certain = family === 'convertible' && action !== 'conversion' && book.issuances.get(securityId)?.length === 1;
    const cause = reportMismatch(
      family === 'stock' ? 'stock_partial_without_balance' : 'partial_without_balance',
      {
        event,
        securityIds: [securityId],
        expected: available,
        actual: quantity,
        message:
          `${record.subject} takes ${formatUnits(quantity)} of the ${formatUnits(available)} in ${securityId} ` +
          `and names no balance security${
            family === 'stock'
              ? ` for the other ${formatUnits(remainder)}`
              : `, so the other ${formatUnits(remainder)} stay in ${securityId}`
          }`,
        uncertainty: certain ? undefined : uncertainty,
        details: {
          remainder: formatUnits(remainder),
          ...(candidate === undefined ? {} : { candidate: candidate.securityId }),
        },
      },
      report
    );
    report.blame(securityId, cause);
    if (candidate !== undefined) {
      report.add('unlinked_successor', {
        record: candidate.issuance,
        path: record.id,
        message: `${candidate.issuance.subject} looks like the balance that ${record.subject} does not name`,
        recordIds: [candidate.issuance.id, record.id],
        securityIds: [candidate.securityId, securityId],
        causedBy: cause,
        details: { event: record.subject, sourceSecurityId: securityId },
      });
    }
    return;
  }

  if (held === undefined) return;
  const readings = balanceReadings(reading, remainder, security.splits, balanceOn ?? step.date);
  const fitting = readings.find(({ units, tolerance }) => equalWithin(held, units, tolerance));
  const [byDefault] = readings;
  if (fitting === undefined) {
    reportBalance(event, security, { ...draw, remainder: byDefault.units }, held, uncertainty, report);
  } else if (fitting !== byDefault && reading.kind === 'default') {
    reportOtherReading(event, 'balance_security_id', [securityId, balanceId], report, {
      balance: formatUnits(held),
      expected: formatUnits(byDefault.units),
    });
  } else if (held !== fitting.units) {
    reportRounding(event, 'balance_security_id', fitting.units, held, [securityId], report);
  }
}

/**
 * The balance of a converted convertible against its principal, whatever the converted quantity counts: what remains of a
 * note that earns no interest is less than the note.
 */
function checkConversionBalance(event: BookEvent, book: Book, report: Reporter): void {
  const { record, sourceIds, balanceId } = event;
  const source = book.securities.get(sourceIds[0] ?? '');
  if (source?.issued === undefined || source.mayVary || balanceId === undefined || balanceId === source.securityId)
    return;
  const held = issuedTo(balanceId, source, book);
  const principal = source.issued.units;
  if (held === undefined || held < principal || principal <= 0n) return;
  reportMismatch(
    'balance_quantity',
    {
      event,
      securityIds: [source.securityId, balanceId],
      expected: principal,
      actual: held,
      message: `${record.subject} converts part of ${source.securityId}, which holds ${formatUnits(principal)}, but its balance ${balanceId} holds ${formatUnits(held)}`,
      uncertainty: held > principal ? undefined : 'nothing seems to have been converted',
    },
    report
  );
}

/** Why a truthful history may take more of a security than it was issued for. OCF has no event that raises a quantity. */
function reasonForMore({ family, issuance }: SecurityTimeline, action: EventAction): string | undefined {
  if (family === 'warrant' && textOf(issuance.data, 'quantity_source') !== 'INSTRUMENT_FIXED')
    return 'the terms of the warrant may have raised its quantity';
  if (action === 'release' && textOf(issuance.data, 'compensation_type') === 'RSU')
    return 'performance units may pay out more than was granted';
  return undefined;
}

function reportBalance(
  event: BookEvent,
  { securityId }: SecurityTimeline,
  { remainder }: Draw,
  held: Units,
  uncertainty: string | undefined,
  report: Reporter
): void {
  const { record, balanceId } = event;
  reportMismatch(
    'balance_quantity',
    {
      event,
      securityIds: balanceId === undefined ? [securityId] : [securityId, balanceId],
      expected: remainder,
      actual: held,
      message: `${record.subject} leaves ${formatUnits(remainder)} of ${securityId}, but its balance ${balanceId} holds ${formatUnits(held)}`,
      uncertainty,
    },
    report
  );
}

/** The issuances an event names as its results, or `undefined` when they cannot be summed. */
function resultsOf(event: BookEvent, book: Book): SecurityTimeline[] | undefined {
  const results: SecurityTimeline[] = [];
  for (const id of event.resultIds) {
    const result = book.securities.get(id);
    if (result?.issued === undefined || result.issued.units < 0n) return undefined;
    // A result that several events claim or several issuances create is reported for that, and has no quantity to trust.
    if (book.claims.get(id)?.length !== 1 || book.issuances.get(id)?.length !== 1) return undefined;
    results.push(result);
  }
  return results.length === 0 ? undefined : results;
}

/** A quantity in the units after the first `from` of the splits. */
interface Counted extends RoundedUnits {
  readonly from: number;
  readonly splits: ClassSplits;
}

/** How the results of an event compare with a quantity of it. */
interface Comparison {
  readonly expected: Units;
  readonly actual: Units;
  readonly fit: 'exact' | 'rounded' | 'other_units' | 'none';
}

/**
 * Compares the results of an event with its quantity, of which the first reading is the default. Results may be dated
 * after the event: they are then in the units of their own date, or repeat the number of the event.
 */
function compareResults(
  quantities: readonly [Counted, ...Counted[]],
  results: readonly SecurityTimeline[]
): Comparison {
  const [first] = results;
  const [byDefault] = quantities;
  const actual = sum(results.map(({ issued }) => issued?.units ?? 0n));
  let expected = byDefault.units;
  if (first !== undefined && results.every(({ issuedOn }) => issuedOn === first.issuedOn)) {
    const readings = quantities.flatMap(({ splits, from, ...quantity }) =>
      splits.readingsOn(first.issuedOn, quantity, from)
    );
    expected = readings[0]?.units ?? expected;
    if (actual === expected) return { expected, actual, fit: 'exact' };
    // Every certificate may be rounded to whole shares.
    const count = BigInt(results.length);
    const fitting = readings.find(({ units, tolerance }) => equalWithin(actual, units, tolerance * count));
    if (fitting !== undefined) {
      return { expected, actual, fit: fitting === readings[0] ? 'rounded' : 'other_units' };
    }
  }
  for (const quantity of results.length > 1 ? quantities : []) {
    const fit = compareEach(quantity, results);
    if (fit !== 'none') return { expected, actual, fit: quantity === byDefault ? fit : 'other_units' };
  }
  return { expected, actual, fit: 'none' };
}

/** Compares a quantity with results that may each be in other units, by the part of it that each can stand for. */
function compareEach(
  { splits, from, units, tolerance }: Counted,
  results: readonly SecurityTimeline[]
): Comparison['fit'] {
  let [byRule, rounding] = [0n, tolerance];
  const parts = results.map(({ issued, issuedOn }) => {
    const partsOf = (held: Units, shares: readonly RoundedUnits[]): Units[] =>
      shares.map((share) => (share.units === 0n ? 0n : scaleUnits(held, MANY, share.units)));
    const shares = splits.readingsOn(issuedOn, exactly(MANY), from);
    const choices = partsOf(issued?.units ?? 0n, shares);
    byRule += choices[0] ?? 0n;
    if (choices.length > 1) {
      // A certificate may be rounded to whole shares after a split that leaves fractions. The parts are rounded down.
      const isRounded = splits.readingsOn(issuedOn, exactly(ONE), from).map((share) => share.tolerance > 0n);
      rounding += 1n + largest(partsOf(ONE, shares).filter((_, index) => isRounded[index]));
    }
    return choices;
  });
  if (absolute(byRule - units) < BigInt(results.length)) return 'exact';
  if (equalWithin(byRule, units, rounding)) return 'rounded';
  const mixed = compareMixedUnits(parts, units, (added) => [{ units: added, tolerance: rounding }]);
  return mixed === 'differs' ? 'none' : 'other_units';
}

/** Reports results that only fit when rounded or in other units. Returns whether they fit at all. */
function reportFit(
  event: BookEvent,
  { fit, expected, actual }: Comparison,
  securityIds: readonly string[],
  report: Reporter
): boolean {
  if (fit === 'rounded') reportRounding(event, 'resulting_security_ids', expected, actual, securityIds, report);
  if (fit === 'other_units') {
    const details = { expected: formatUnits(expected), actual: formatUnits(actual) };
    reportOtherReading(event, 'resulting_security_ids', securityIds, report, details);
  }
  return fit !== 'none';
}

/** Why what was transferred on a day may truthfully differ from what the results state. */
export function transferDoubt(
  source: SecurityTimeline,
  results: readonly SecurityTimeline[],
  date: string,
  book: Book
): string | undefined {
  const { splits, classId, family } = source;
  const all = [source, ...results];
  if (all.some(({ mayVary }) => mayVary)) {
    return family === 'convertible'
      ? 'the amount may include interest that the new convertibles do not'
      : 'the instrument does not fix the warrant quantity';
  }
  if (results.some((result) => result.classId !== classId)) return 'the results are in the units of another class';
  // Without a split in between, the units do not matter.
  if (!book.splitDays.has(date) && results.every(({ issuedOn }) => issuedOn === date)) return undefined;
  return (
    all.find(({ uncertainty }) => uncertainty !== undefined)?.uncertainty ??
    splits.doubtOn(date) ??
    book.unitsDoubt(family, date, ...results.map(({ issuedOn }) => issuedOn))
  );
}

function checkTransferResults(event: BookEvent, book: Book, report: Reporter): void {
  const { record, quantity, families, resultIds } = event;
  // What the only result holds as the balance, the transfer brings to nobody.
  const isAllBalance = resultIds.length === 0 && event.balanceId !== undefined;
  if (isAllBalance && quantity !== undefined && quantity.units > 0n) {
    reportMismatch(
      'transfer_results',
      {
        event,
        securityIds: [...event.sourceIds, event.balanceId],
        expected: quantity.units,
        actual: 0n,
        message: `${record.subject} transfers ${formatUnits(quantity.units)}, but results in nothing beside its balance ${event.balanceId}`,
        uncertainty: undefined,
      },
      report
    );
  }
  const results = resultsOf(event, book);
  const [first] = results ?? [];
  if (results === undefined || first === undefined || quantity === undefined || quantity.units < 0n) return;
  if (results.some(({ family, issued }) => !families.includes(family) || issued?.currency !== quantity.currency))
    return;

  const source = book.effectsOf(event)[0]?.security ?? first;
  const { splits } = source;
  const date = record.date ?? first.issuedOn;
  const stated = { ...exactly(quantity.units), splits };
  const comparison = compareResults(
    [
      { ...stated, from: splits.countThrough(date) },
      { ...stated, from: splits.countBefore(date) },
    ],
    results
  );
  const ids = [...event.sourceIds, ...resultIds];
  if (reportFit(event, comparison, ids, report)) return;
  const { expected, actual } = comparison;

  reportMismatch(
    'transfer_results',
    {
      event,
      securityIds: ids,
      expected,
      actual,
      message: `${record.subject} transfers ${formatUnits(quantity.units)}, but its results hold ${formatUnits(actual)}`,
      uncertainty: transferDoubt(source, results, date, book) ?? priceDoubt(event, source.family),
    },
    report
  );
}

function checkConsolidation(event: BookEvent, book: Book, report: Reporter): void {
  const { record, sourceIds, resultIds } = event;
  const effects = book.effectsOf(event);
  const [firstLot] = effects;
  const [result] = resultsOf(event, book) ?? [];
  if (result === undefined || firstLot === undefined || effects.length !== sourceIds.length) return;
  const { classId, issuedOn } = result;
  // Lots of different classes have no common unit.
  if (result.family !== 'stock' || effects.some(({ security }) => security.classId !== classId)) return;

  const lots: Units[][] = [];
  let tolerance = 0n;
  let { uncertainty } = result;
  for (const { step } of effects) {
    if (step.before === undefined || step.before.length === 0) return;
    lots.push(step.before.map(({ units }) => units));
    tolerance += largest(step.before.map((reading) => reading.tolerance));
    uncertainty ??= step.uncertainty;
  }
  const { date } = firstLot.step;
  const { splits } = firstLot.security;
  if (effects.some(({ security }) => security.splits.leftOut !== splits.leftOut)) {
    uncertainty ??= 'some of the lots were reissued ahead of a split';
  }
  uncertainty ??= book.unitsDoubt('stock', date, issuedOn, ...effects.map(({ security }) => security.issuedOn));

  const actual = result.issued?.units ?? 0n;
  const readingsOf = (units: Units): [RoundedUnits, ...RoundedUnits[]] =>
    splits.readingsBetween({ units, tolerance }, date, issuedOn);
  const [byDefault] = readingsOf(sum(lots.map(([units = 0n]) => units)));
  const expected = byDefault.units;
  const ids = [...sourceIds, ...resultIds];
  if (actual === expected) return;
  if (equalWithin(actual, expected, byDefault.tolerance)) {
    reportRounding(event, 'resulting_security_ids', expected, actual, ids, report);
    return;
  }
  const mixed = compareMixedUnits(lots, actual, readingsOf);
  if (mixed === 'fits') {
    reportOtherReading(event, 'resulting_security_ids', ids, report, {
      heldByDefault: formatUnits(expected),
      result: formatUnits(actual),
    });
    return;
  }
  if (mixed === 'unknown')
    uncertainty ??= 'the lots are from the days of splits, and their units can be mixed in too many ways';
  reportMismatch(
    'consolidation_sum',
    {
      event,
      securityIds: ids,
      expected,
      actual,
      message: `${record.subject} consolidates ${formatUnits(expected)} into a security of ${formatUnits(actual)}`,
      uncertainty,
    },
    report
  );
}

/** How many different sums are followed before only their range is compared. */
const MAX_SUMS = 1_000;

/**
 * Whether lots add up to a quantity when each may be read in several units, as on the day of a split. `unknown`
 * when there are too many mixes to try them all and the quantity lies between the smallest and the largest.
 */
function compareMixedUnits(
  lots: ReadonlyArray<readonly Units[]>,
  actual: Units,
  toResult: (units: Units) => RoundedUnits[]
): 'fits' | 'unknown' | 'differs' {
  let [certain, least, most]: [Units, Units, Units] = [0n, 0n, 0n];
  let sums: Set<Units> | undefined = new Set([0n]);
  for (const readings of lots) {
    const choices = [...new Set(readings)];
    const [first = 0n] = choices;
    if (choices.length === 1) {
      certain += first;
      continue;
    }
    least += smallest(choices);
    most += largest(choices);
    if (sums === undefined) continue;
    const next = new Set<Units>();
    for (const before of sums) for (const units of choices) next.add(before + units);
    sums = next.size > MAX_SUMS ? undefined : next;
  }
  if (sums !== undefined) {
    const fits = [...sums].some((units) =>
      toResult(certain + units).some((held) => equalWithin(held.units, actual, held.tolerance))
    );
    return fits ? 'fits' : 'differs';
  }
  const [low, high] = [toResult(certain + least), toResult(certain + most)];
  return low.some(({ units, tolerance }) => actual >= units - tolerance) &&
    high.some(({ units, tolerance }) => actual <= units + tolerance)
    ? 'unknown'
    : 'differs';
}

function checkReissuance(event: BookEvent, book: Book, report: Reporter): void {
  const { record, resultIds } = event;
  const [effect] = book.effectsOf(event);
  const results = resultsOf(event, book);
  const before = effect?.step.before;
  const [byDefault] = before ?? [];
  if (effect === undefined || results === undefined || before === undefined || byDefault === undefined) return;
  const { security, step } = effect;
  const ids = [security.securityId, ...resultIds];
  // Another instrument counts something else, and `result_not_stock` has said so.
  if (results.some(({ family }) => family !== 'stock')) return;

  const strangers = results.filter(({ classId }) => classId !== security.classId);
  if (strangers.length > 0) {
    report.add('reissuance_other_class', {
      record,
      message: `${record.subject} reissues ${security.securityId} into another class, so its quantity cannot be checked`,
      securityIds: ids,
      details: { classId: security.classId ?? null, resultClassIds: strangers.map(({ classId }) => classId ?? null) },
    });
    return;
  }

  const { splits } = security;
  const held = before.map(({ units, tolerance, nextSplit }): Counted => ({
    units,
    tolerance,
    from: nextSplit,
    splits,
  }));
  // A reissuance that names its split delivers the shares after it, even when the split is dated later.
  const splitId = textOf(record.data, 'split_transaction_id');
  const named = splits.splits.findIndex((split) => split.record.id === splitId);
  const resultSplits = results[0]?.splits ?? splits;
  const ahead = before.filter(({ nextSplit }) => named >= nextSplit);
  held.unshift(
    ...ahead.map((reading) => ({
      ...splits.carry(reading, named, named + 1),
      from: reading.nextSplit,
      splits: resultSplits,
    }))
  );
  const [first, ...others] = held;
  if (first === undefined) return;

  const comparison = compareResults([first, ...others], results);
  if (reportFit(event, comparison, ids, report)) return;
  const { expected, actual } = comparison;
  reportMismatch(
    'reissuance_sum',
    {
      event,
      securityIds: ids,
      expected,
      actual,
      message: `${record.subject} reissues ${formatUnits(expected)} of ${security.securityId} as ${formatUnits(actual)}`,
      uncertainty:
        step.uncertainty ??
        results.find((result) => result.uncertainty !== undefined)?.uncertainty ??
        (splitId !== undefined && named < 0 && !book.full
          ? 'the split it names is not in the input'
          : book.unitsDoubt('stock', security.issuedOn, step.date, ...results.map(({ issuedOn }) => issuedOn))),
    },
    report
  );
}
