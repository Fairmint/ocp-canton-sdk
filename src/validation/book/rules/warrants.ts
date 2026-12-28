import type { Book } from '../book';
import type { OcfBookRuleId } from '../catalogue';
import { laterDate } from '../dates';
import { isTerminal, mayLeaveRest } from '../events';
import { textOf } from '../records';
import { nameSome, type Reporter } from '../report';
import type { SecurityStep, SecurityTimeline } from '../timeline';
import { formatUnits, largest, sum, type Units } from '../units';

/**
 * Exercises of warrants. A WarrantExercise states neither a quantity nor a balance, so how much was exercised shows only
 * in the stock it results in. That this is more than a stated limit is certain when both are in the same shares.
 */
export function checkWarrants(book: Book, report: Reporter): void {
  for (const security of book.securities.values()) {
    if (security.family === 'warrant') checkWarrant(security, book, report);
  }
}

function checkWarrant(security: SecurityTimeline, book: Book, report: Reporter): void {
  const { securityId, steps, issuance } = security;
  const exercises = steps.filter(({ event, endedBy }) => event.action === 'exercise' && endedBy === undefined);
  if (exercises.length === 0) return;
  const recordIds = exercises.map(({ event }) => event.record.id);
  const [, second] = exercises;
  if (second !== undefined) {
    report.add('warrant_second_exercise', {
      subject: `SECURITY:${securityId}`,
      message: `The warrant ${securityId} is exercised ${exercises.length} times, but OCF records no partial exercise`,
      recordIds,
      securityIds: [securityId],
      date: second.date,
    });
  }

  const source = textOf(issuance.data, 'quantity_source');
  if (source !== 'INSTRUMENT_FIXED' && source !== 'INSTRUMENT_MAX') return;
  const last = exercises[exercises.length - 1];
  const { delivered, date: deliveredOn, classIds } = deliveredBy(exercises, book) ?? {};
  const issued = deliveredOn === undefined ? undefined : quantityOf(security, deliveredOn, book);
  if (last === undefined || delivered === undefined || deliveredOn === undefined || issued === undefined) return;
  // What was cancelled or transferred before cannot be exercised.
  const taken = steps
    .slice(0, steps.indexOf(last))
    .filter(({ event }) => isTerminal(event.action) && mayLeaveRest(event))
    .map(({ event, date }) => security.splits.scaleBetween(event.quantity?.units ?? 0n, date, deliveredOn));
  const quantity = largest([issued - sum(taken), 0n]);

  const details = { quantity: formatUnits(quantity), delivered: formatUnits(delivered) };
  if (delivered > quantity) {
    const check = 'warrant_results_exceed' satisfies OcfBookRuleId;
    const uncertainty =
      (book.issuances.get(securityId)?.length === 1 ? undefined : 'several issuances share the security_id') ??
      book.unitsDoubt('warrant', security.issuedOn, deliveredOn) ??
      (security.classId === undefined || classIds?.some((id) => id !== security.classId) === true
        ? 'the shares may be of another class than those the warrant counts'
        : undefined);
    const finding = {
      subject: `SECURITY:${securityId}`,
      message: `Exercises of the warrant ${securityId} result in ${formatUnits(delivered)} shares, but it is for ${formatUnits(quantity)}`,
      recordIds,
      securityIds: [securityId],
      date: last.date,
    };
    if (uncertainty === undefined) report.add(check, { ...finding, details });
    else {
      report.add('quantity_mismatch_uncertain', {
        ...finding,
        path: check,
        message: `${finding.message} (not certain: ${uncertainty})`,
        details: { check, uncertainty, ...details },
      });
    }
  }
  if (delivered < quantity) return;
  const later = steps.filter(
    ({ event, endedBy, date }) =>
      endedBy === undefined &&
      date >= last.date &&
      (event.action === 'transfer' || event.action === 'cancellation') &&
      (event.quantity?.units ?? 0n) > 0n
  );
  const [first] = later;
  if (first === undefined) return;
  report.add('warrant_used_after_full_exercise', {
    record: first.event.record,
    message: `${nameSome(later.map(({ event }) => event.record.subject))} still uses the warrant ${securityId} after exercises for all of its ${formatUnits(quantity)} shares`,
    securityIds: [securityId],
    details,
  });
}

/**
 * The stock that the exercises result in, in the units of the last certificate or exercise. `undefined` when it cannot be
 * told or also has another origin.
 */
function deliveredBy(
  exercises: readonly SecurityStep[],
  book: Book
): { delivered: Units; date: string; classIds: Array<string | undefined> } | undefined {
  const own = new Set(exercises.map(({ event }) => event));
  const results: SecurityTimeline[] = [];
  let date = exercises[exercises.length - 1]?.date ?? '';
  for (const id of new Set(exercises.flatMap(({ event }) => event.resultIds))) {
    const result = book.securities.get(id);
    if (result?.family !== 'stock' || result.issued === undefined || result.issued.units < 0n) return undefined;
    if (book.claims.get(id)?.some(({ event }) => !own.has(event)) === true) return undefined;
    results.push(result);
    date = laterDate(date, result.issuedOn);
  }
  const delivered = sum(
    results.map(({ splits, issued, issuedOn }) => splits.scaleBetween(issued?.units ?? 0n, issuedOn, date))
  );
  return { delivered, date, classIds: results.map(({ classId }) => classId) };
}

/** What the warrant is for on a date: scaled by the splits of its class, or as issued when its terms do not adjust. */
function quantityOf(security: SecurityTimeline, date: string, book: Book): Units | undefined {
  const { issued, splits, issuedOn, classId } = security;
  if (issued === undefined || issued.units < 0n || splits.hasUnreadable) return undefined;
  // A warrant into several classes has no single set of splits.
  if (classId === undefined && book.ofType('TX_STOCK_CLASS_SPLIT').length > 0) return undefined;
  const scaled = splits.scale(issued.units, splits.countBefore(issuedOn), splits.countThrough(date));
  return scaled > issued.units ? scaled : issued.units;
}
