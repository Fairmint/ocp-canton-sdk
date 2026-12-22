import type { Book, EventEffect } from '../book';
import type { OcfBookRuleId } from '../catalogue';
import {
  eventQuantity,
  ISSUANCE_FAMILIES,
  issuedQuantity,
  isTerminal,
  type BookEvent,
  type EventAction,
  type SecurityFamily,
} from '../events';
import { textOf, unitsOf, type BookRecord } from '../records';
import type { Reporter } from '../report';
import { hasFraction } from '../splits';
import {
  equalWithin,
  mayAccrueInterest,
  movesNothing,
  takesEverything,
  type Draw,
  type QuantityReading,
  type SecurityTimeline,
} from '../timeline';
import { formatUnits, ONE, sum, type Units } from '../units';

/** Quantities against what is there: signs, over-draws, balances, and sums of what an event creates. */
export function checkQuantities(book: Book, report: Reporter): void {
  for (const record of book.allRecords) checkSign(record, report);

  const candidates = new BalanceCandidates(book);
  for (const event of book.events) {
    for (const effect of book.effectsOf(event)) checkDraw(event, effect, book, report, candidates);
    if (event.action === 'transfer') checkTransferResults(event, book, report);
    if (event.action === 'consolidation') checkConsolidation(event, book, report);
    if (event.action === 'reissuance') checkReissuance(event, book, report);
  }
}

// Zero is the normal way to close a plan or class, so only the sign of these is checked.
const CEILING_FIELDS = [
  'initial_shares_authorized',
  'new_shares_authorized',
  'initial_shares_reserved',
  'shares_reserved',
] as const;

function checkSign(record: BookRecord, report: Reporter): void {
  const { data, type } = record;
  const moved = ISSUANCE_FAMILIES.has(type) ? issuedQuantity(record) : eventQuantity(record);
  const securityId = textOf(data, 'security_id');
  const securityIds = securityId === undefined ? [] : [securityId];
  const stated = CEILING_FIELDS.map((field) => ({ field, units: unitsOf(data, field) }));
  for (const { field, units } of moved === undefined ? stated : [moved, ...stated]) {
    if (units === undefined || units >= 0n) continue;
    report.add('negative_quantity', {
      record,
      message: `${record.subject} has a negative ${field}: ${formatUnits(units)}`,
      securityIds,
      details: { field, value: formatUnits(units) },
    });
  }
  if (moved?.units === 0n) {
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
    message: `${message} (not certain: ${uncertainty})`,
    securityIds,
    details: { check: rule satisfies OcfBookRuleId, uncertainty, ...numbers },
  });
}

function reportRounding(
  event: BookEvent,
  expected: Units,
  actual: Units,
  securityIds: readonly string[],
  report: Reporter
): void {
  report.add('split_rounding', {
    record: event.record,
    message: `${event.record.subject} is off by less than a share after a split: ${formatUnits(actual)} instead of ${formatUnits(expected)}`,
    securityIds,
    details: { expected: formatUnits(expected), actual: formatUnits(actual) },
  });
}

function reportOtherReading(
  event: BookEvent,
  securityIds: readonly string[],
  report: Reporter,
  details: Record<string, unknown>
): void {
  report.add('split_units_ambiguous', {
    record: event.record,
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

function checkDraw(
  event: BookEvent,
  { security, step }: EventEffect,
  book: Book,
  report: Reporter,
  candidates: BalanceCandidates
): void {
  const { draw } = step;
  if (draw === undefined || movesNothing(event)) return;
  const { record, action, balanceId } = event;
  const { securityId, family } = security;
  const { reading, quantity, remainder } = draw;
  const available = reading.units;
  // A converted quantity of a convertible counts security units, while the convertible holds money.
  const uncertainty =
    family === 'convertible' && action === 'conversion'
      ? 'the converted quantity may count something other than the principal'
      : step.uncertainty;

  if (remainder < 0n && !takesEverything(draw)) {
    const cause = reportMismatch(
      'overdraw',
      {
        event,
        securityIds: [securityId],
        expected: available,
        actual: quantity,
        message: `${record.subject} takes ${formatUnits(quantity)}, but only ${formatUnits(available)} remain of ${securityId}`,
        uncertainty: uncertainty ?? reasonForMore(family, action),
      },
      report
    );
    for (const id of [securityId, balanceId, ...event.resultIds]) if (id !== undefined) report.blame(id, cause);
    return;
  }

  if (reading.kind !== 'default') {
    reportOtherReading(event, [securityId], report, {
      reading: reading.kind,
      held: formatUnits(available),
      heldByDefault: formatUnits(step.before?.[0]?.units ?? available),
    });
  }
  if (!isTerminal(action) || balanceId === securityId) {
    if (remainder < 0n) reportRounding(event, available, quantity, [securityId], report);
    return;
  }

  const held = balanceId === undefined ? 0n : issuedTo(balanceId, security, book);
  if (takesEverything(draw)) {
    if (balanceId !== undefined && (held === undefined || held === 0n)) {
      report.add('balance_on_full_event', {
        record,
        message: `${record.subject} takes all of ${securityId}, but names ${balanceId} as its balance`,
        securityIds: [securityId, balanceId],
      });
    } else if (held !== undefined && !equalWithin(held, remainder, reading.tolerance)) {
      reportBalance(event, security, draw, held, uncertainty, report);
    } else if (held !== undefined && held !== remainder) {
      reportRounding(event, available, quantity + held, [securityId], report);
    }
    return;
  }

  if (balanceId === undefined) {
    const candidate = candidates.find(security, step.date, remainder);
    // Interest only adds to the principal, so taking less than the principal is a partial event even with interest.
    const certain = family === 'convertible' && action !== 'conversion' && book.issuances.get(securityId)?.length === 1;
    const cause = reportMismatch(
      'partial_without_balance',
      {
        event,
        securityIds: [securityId],
        expected: available,
        actual: quantity,
        message:
          `${record.subject} takes ${formatUnits(quantity)} of the ${formatUnits(available)} in ${securityId} ` +
          `and names no balance security for the other ${formatUnits(remainder)}`,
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
  if (!equalWithin(held, remainder, reading.tolerance)) {
    // The event may be written in the units from before the day's split, and its balance in those after it.
    const after = security.splits.scale(remainder, reading.nextSplit, security.splits.countThrough(step.date));
    if (reading.kind !== 'other_side_of_split' || !equalWithin(held, after, reading.tolerance)) {
      reportBalance(event, security, draw, held, uncertainty, report);
    }
  } else if (held !== remainder) {
    reportRounding(event, remainder, held, [securityId], report);
  }
}

/** Why a truthful history may take more of a security than it was issued for. OCF has no event that raises a quantity. */
function reasonForMore(family: SecurityFamily, action: EventAction): string | undefined {
  if (family === 'warrant') return 'the terms of the warrant may have raised its quantity';
  if (action === 'release') return 'performance units may pay out more than was granted';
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

const total = (securities: readonly SecurityTimeline[]): Units =>
  sum(securities.map(({ issued }) => issued?.units ?? 0n));

function checkTransferResults(event: BookEvent, book: Book, report: Reporter): void {
  const { record, quantity, families, resultIds } = event;
  const results = resultsOf(event, book);
  const [first] = results ?? [];
  if (results === undefined || first === undefined || quantity === undefined || quantity.units < 0n) return;
  if (results.some(({ family, issued }) => !families.includes(family) || issued?.currency !== quantity.currency))
    return;

  const { splits, issuedOn, classId } = first;
  const date = record.date ?? issuedOn;
  const actual = total(results);
  const expected = splits.scaleBetween(quantity.units, date, issuedOn);
  // Results that are later than their event may be in other units than it.
  const tolerance = expected !== quantity.units && hasFraction(expected) ? ONE : 0n;
  if (actual === expected) return;
  const ids = [...event.sourceIds, ...resultIds];
  if (equalWithin(actual, expected, tolerance)) {
    reportRounding(event, expected, actual, ids, report);
    return;
  }
  const acrossSplit = splits.scale(quantity.units, splits.countBefore(date), splits.countThrough(date));
  if (acrossSplit !== quantity.units && equalWithin(actual, acrossSplit, hasFraction(acrossSplit) ? ONE : 0n)) {
    reportOtherReading(event, ids, report, { quantity: formatUnits(quantity.units), results: formatUnits(actual) });
    return;
  }

  let uncertainty: string | undefined;
  if (results.some(({ issuance }) => issuance.type === 'TX_CONVERTIBLE_ISSUANCE' && mayAccrueInterest(issuance))) {
    uncertainty = 'the amount may include interest that the new convertibles do not';
  }
  if (
    results.some(
      ({ issuance, family }) => family === 'warrant' && textOf(issuance.data, 'quantity_source') !== 'INSTRUMENT_FIXED'
    )
  ) {
    uncertainty = 'the instrument does not fix the warrant quantity';
  }
  if (results.some((result) => result.issuedOn !== issuedOn || result.classId !== classId)) {
    uncertainty ??= 'the results are in the units of different dates or classes';
  }
  reportMismatch(
    'transfer_results',
    {
      event,
      securityIds: ids,
      expected,
      actual,
      message: `${record.subject} transfers ${formatUnits(quantity.units)}, but its results hold ${formatUnits(actual)}`,
      uncertainty,
    },
    report
  );
}

function checkConsolidation(event: BookEvent, book: Book, report: Reporter): void {
  const { record, sourceIds, resultIds } = event;
  const effects = book.effectsOf(event);
  const [result] = resultsOf(event, book) ?? [];
  if (result === undefined || effects.length !== sourceIds.length || effects.length === 0) return;
  const { classId, splits, issuedOn } = result;
  // Lots of different classes have no common unit.
  if (result.family !== 'stock' || effects.some(({ security }) => security.classId !== classId)) return;

  const defaults: QuantityReading[] = [];
  const alternatives: QuantityReading[] = [];
  let uncertainty: string | undefined;
  for (const { step } of effects) {
    const [byDefault] = step.before ?? [];
    if (byDefault === undefined) return;
    defaults.push(byDefault);
    alternatives.push(step.before?.find(({ kind }) => kind !== 'default') ?? byDefault);
    uncertainty ??= step.uncertainty;
  }
  const actual = result.issued?.units ?? 0n;
  const date = effects[0]?.step.date ?? issuedOn;
  const compare = (readings: readonly QuantityReading[]): { expected: Units; tolerance: Units } => ({
    expected: splits.scaleBetween(sum(readings.map(({ units }) => units)), date, issuedOn),
    tolerance: sum(readings.map(({ tolerance }) => tolerance)),
  });
  const { expected, tolerance } = compare(defaults);
  const other = compare(alternatives);
  const ids = [...sourceIds, ...resultIds];
  if (actual === expected) return;
  if (equalWithin(actual, expected, tolerance)) reportRounding(event, expected, actual, ids, report);
  else if (equalWithin(actual, other.expected, other.tolerance)) {
    reportOtherReading(event, ids, report, { held: formatUnits(other.expected), heldByDefault: formatUnits(expected) });
  } else {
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

  const others = results.filter(({ classId }) => classId !== security.classId);
  if (others.length > 0) {
    report.add('reissuance_other_class', {
      record,
      message: `${record.subject} reissues ${security.securityId} into another class, so its quantity cannot be checked`,
      securityIds: ids,
      details: { classId: security.classId ?? null, resultClassIds: others.map(({ classId }) => classId ?? null) },
    });
    return;
  }

  // A reissuance that names its split delivers the shares after it, even when the split is dated later.
  const splitId = textOf(record.data, 'split_transaction_id');
  const named = security.splits.splits.findIndex((split) => split.record.id === splitId);
  const readings = [...before];
  if (named >= 0 && named >= byDefault.nextSplit) {
    const units = security.splits.scale(byDefault.units, named, named + 1);
    readings.unshift({ ...byDefault, units, tolerance: byDefault.tolerance + (hasFraction(units) ? ONE : 0n) });
  }

  const actual = total(results);
  const [first = byDefault] = readings;
  // Every certificate may be rounded to whole shares.
  const matching = readings.find(({ units, tolerance }) =>
    equalWithin(actual, units, tolerance * BigInt(results.length))
  );
  if (matching === undefined) {
    reportMismatch(
      'reissuance_sum',
      {
        event,
        securityIds: ids,
        expected: first.units,
        actual,
        message: `${record.subject} reissues ${formatUnits(first.units)} of ${security.securityId} as ${formatUnits(actual)}`,
        uncertainty: step.uncertainty,
      },
      report
    );
  } else if (matching !== first) {
    reportOtherReading(event, ids, report, {
      held: formatUnits(matching.units),
      heldByDefault: formatUnits(first.units),
    });
  } else if (matching.units !== actual) {
    reportRounding(event, matching.units, actual, ids, report);
  }
}

/** Issuances that no event claims, to find the balance a partial event forgot to name. */
class BalanceCandidates {
  private index: Map<string, SecurityTimeline[]> | undefined;

  constructor(private readonly book: Book) {}

  find(source: SecurityTimeline, date: string, remainder: Units): SecurityTimeline | undefined {
    this.index ??= this.build();
    return this.index.get(this.key(source, date, remainder))?.find((candidate) => candidate !== source);
  }

  private key({ family, stakeholderId, classId }: SecurityTimeline, date: string, units: Units): string {
    return JSON.stringify([family, stakeholderId ?? null, classId ?? null, date, formatUnits(units)]);
  }

  private build(): Map<string, SecurityTimeline[]> {
    const index = new Map<string, SecurityTimeline[]>();
    for (const security of this.book.securities.values()) {
      if (security.issued === undefined || this.book.claims.has(security.securityId)) continue;
      const key = this.key(security, security.issuedOn, security.issued.units);
      const group = index.get(key);
      if (group === undefined) index.set(key, [security]);
      else group.push(security);
    }
    return index;
  }
}
