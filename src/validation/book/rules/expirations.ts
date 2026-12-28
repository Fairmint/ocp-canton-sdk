import type { Book } from '../book';
import { compareText, countPrefix, groupBy } from '../collections';
import { addPeriod, parseDate } from '../dates';
import { objectsOf, textOf, type BookRecord } from '../records';
import type { Reporter } from '../report';
import { usedUpOn, type SecurityStep, type SecurityTimeline } from '../timeline';
import type { ValidateOcfBookOptions } from '../types';
import { formatUnits } from '../units';

/** Expiration dates and the windows for exercises after a termination. */
export function checkExpirations(book: Book, report: Reporter, options: ValidateOcfBookOptions): void {
  const statuses = groupBy(
    book.ofType('CE_STAKEHOLDER_STATUS').filter(({ date }) => date !== undefined),
    ({ data }) => textOf(data, 'stakeholder_id')
  );
  for (const changes of statuses.values()) changes.sort((a, b) => compareText(a.date ?? '', b.date ?? ''));

  for (const security of book.securities.values()) {
    const { data } = security.issuance;
    const expiresOn = parseDate(data.expiration_date) ?? parseDate(data.warrant_expiration_date);
    const exercises = security.steps.filter(({ event }) => event.action === 'exercise');
    if (expiresOn !== undefined) {
      checkExpiration(security, expiresOn, exercises, book, report);
      if (options.asOf !== undefined && book.full) checkExpired(security, expiresOn, options.asOf, book, report);
    }
    if (security.family === 'equity_compensation' && exercises.length > 0) {
      const changes = statuses.get(security.stakeholderId ?? '') ?? [];
      if (changes.length > 0) checkTerminationWindows(security, exercises, changes, book, report);
    }
  }
}

function checkExpiration(
  { securityId, issuance }: SecurityTimeline,
  expiresOn: string,
  exercises: readonly SecurityStep[],
  book: Book,
  report: Reporter
): void {
  // A balance or transferred security keeps the date of its source, even when that has passed. In part of a book, the
  // event that made it may be missing.
  if (book.full && issuance.date !== undefined && expiresOn < issuance.date && !book.claims.has(securityId)) {
    report.add('expiration_before_issuance', {
      record: issuance,
      message: `${issuance.subject} is issued on ${issuance.date}, but expires on ${expiresOn}`,
      securityIds: [securityId],
      details: { expirationDate: expiresOn },
    });
  }
  for (const { event } of exercises) {
    const { record } = event;
    if (record.date === undefined || record.date <= expiresOn) continue;
    // OCF has no event that extends a term, so a truthful extension looks exactly like this.
    report.add('exercise_after_expiration', {
      record,
      message: `${record.subject} exercises ${securityId} on ${record.date}, after it expired on ${expiresOn}`,
      securityIds: [securityId],
      details: { expirationDate: expiresOn },
    });
  }
}

function checkExpired(security: SecurityTimeline, expiresOn: string, asOf: string, book: Book, report: Reporter): void {
  const { family, securityId, issuance, issuedOn, steps } = security;
  if (expiresOn >= asOf || issuedOn > asOf) return;
  const replacedOn = book.unnamedBalances.of.get(security)?.replacedOn;
  // The issuance that looks like its balance has an expiration of its own.
  if (replacedOn !== undefined && replacedOn <= asOf) return;
  const held = security.quantityOn(asOf);
  // Nobody can tell whether an exercised warrant has a remainder.
  const isExercised = steps.some(({ event, date }) => event.action === 'exercise' && date <= asOf);
  if (held === 0n || (family === 'warrant' && isExercised) || usedUpOn(security, asOf) !== undefined) return;
  report.add('expired_outstanding', {
    record: issuance,
    message: `${securityId} expired on ${expiresOn}, but ${held === undefined ? 'nothing' : `${formatUnits(held)} of it is outstanding: no event`} ends it`,
    securityIds: [securityId],
    details: { expirationDate: expiresOn, asOf, ...(held === undefined ? {} : { outstanding: formatUnits(held) }) },
  });
}

const PERIOD_UNITS = ['DAYS', 'MONTHS', 'YEARS'] as const;

function checkTerminationWindows(
  { securityId, issuance }: SecurityTimeline,
  exercises: readonly SecurityStep[],
  changes: readonly BookRecord[],
  book: Book,
  report: Reporter
): void {
  const windows = objectsOf(issuance.data, 'termination_exercise_windows');
  if (windows.length === 0) return;
  for (const { event } of exercises) {
    const { record } = event;
    const { date } = record;
    if (date === undefined) continue;
    // The status in force: a holder who came back has no window running.
    const through = countPrefix(changes, (candidate) => (candidate.date ?? '') <= date);
    const change = changes[through - 1];
    const status = textOf(change?.data ?? {}, 'new_status');
    if (change?.date === undefined || status === undefined) continue;
    // OCF does not order the events of a day, so two statuses of one day leave none in force (`status_conflict`).
    const terminatedOn = change.date;
    const sameDay = changes.slice(
      countPrefix(changes, (other) => (other.date ?? '') < terminatedOn),
      through
    );
    if (sameDay.some(({ data }) => textOf(data, 'new_status') !== status)) continue;
    // A new grant made after its holder left has no window from that day. A balance or transferred grant keeps its own.
    if (issuance.date !== undefined && issuance.date > terminatedOn && !book.claims.has(securityId)) continue;

    let closesOn: string | undefined;
    for (const window of windows) {
      if (`TERMINATION_${textOf(window, 'reason')}` !== status) continue;
      const unit = PERIOD_UNITS.find((candidate) => candidate === window.period_type);
      const { period } = window;
      const end = unit === undefined || typeof period !== 'number' ? undefined : addPeriod(terminatedOn, period, unit);
      // An unreadable or endless window never closes. Several windows for one reason leave the longest.
      if (end === undefined) {
        closesOn = undefined;
        break;
      }
      if (closesOn === undefined || end > closesOn) closesOn = end;
    }
    if (closesOn === undefined || date <= closesOn) continue;
    report.add('exercise_after_termination_window', {
      record,
      message: `${record.subject} exercises ${securityId} on ${date}, but its holder left on ${terminatedOn} and could do so until ${closesOn}`,
      securityIds: [securityId],
      details: { status, terminatedOn, closesOn },
    });
  }
}
