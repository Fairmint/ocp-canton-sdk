import type { Book } from '../book';
import { compareText, groupBy } from '../collections';
import { addPeriod, parseDate } from '../dates';
import { repricedField } from '../events';
import { forEachObject, objectOf, textOf, type BookRecord } from '../records';
import type { Reporter } from '../report';
import type { ValidateOcfBookOptions } from '../types';

/** Dates that are possible, but that a truthful history rarely has. */
export function checkDateSanity(book: Book, report: Reporter, options: ValidateOcfBookOptions): void {
  for (const record of book.records) {
    checkYears(record, options.asOf, report);
    if (!isTransaction(record) || record.date === undefined) continue;
    if (options.asOf !== undefined && record.date > options.asOf) {
      report.add('transaction_after_as_of', {
        record,
        message: `${record.subject} is dated ${record.date}, after the book's date ${options.asOf}`,
        details: { asOf: options.asOf },
      });
    }
    checkApprovals(record, record.date, report);
  }
  checkFormation(book, report, options.asOf);
  checkClassApprovals(book, report);
  checkValuationApprovals(book, report);
  checkPlanApprovals(book, report);
  checkRepricings(book, report);
  checkStatuses(book, report);
}

const isTransaction = ({ type }: BookRecord): boolean => type.startsWith('TX_') || type.startsWith('CE_');

const EARLIEST_YEAR = 1900;
/** How far ahead of the book's date a date may lie, and the last year allowed when that date is not given. */
const YEARS_AHEAD = 100;
const LATEST_YEAR = 2200;

function checkYears(record: BookRecord, asOf: string | undefined, report: Reporter): void {
  const latest = asOf === undefined ? LATEST_YEAR : Number(asOf.slice(0, 4)) + YEARS_AHEAD;
  const wrong = new Map<string, { field: string; value: string }>();
  forEachObject(record.data, (object) => {
    for (const [field, value] of Object.entries(object)) {
      if (!field.endsWith('date')) continue;
      const date = parseDate(value);
      if (date === undefined) continue;
      const year = Number(date.slice(0, 4));
      // Companies older than this exist.
      if (year > latest || (year < EARLIEST_YEAR && field !== 'formation_date')) {
        wrong.set(`${field}=${date}`, { field, value: date });
      }
    }
  });
  for (const [path, { field, value }] of wrong) {
    report.add('implausible_year', {
      record,
      path,
      message: `${record.subject} has the ${field} ${value}`,
      details: { field, value },
    });
  }
}

function checkApprovals(record: BookRecord, date: string, report: Reporter): void {
  const { data, type } = record;
  // Stockholders may approve a plan, and with it what was granted from it, up to twelve months later.
  const isOfPlan = textOf(data, 'stock_plan_id') !== undefined || type === 'TX_STOCK_PLAN_POOL_ADJUSTMENT';
  const latest = { board_approval_date: date, stockholder_approval_date: date };
  if (isOfPlan) latest.stockholder_approval_date = addPeriod(date, 1, 'YEARS') ?? date;
  for (const [field, limit] of Object.entries(latest)) {
    const approvedOn = parseDate(data[field]);
    if (approvedOn === undefined || approvedOn <= limit) continue;
    report.add('approval_after_transaction', {
      record,
      path: field,
      message: `${record.subject} is dated ${date}, but its ${field} is ${approvedOn}`,
      details: { field, approvedOn },
    });
  }
}

/** Founders sign papers shortly before the company is formed, and boards approve a class shortly after its first use. */
const GRACE_DAYS = 31;

const withGrace = (date: string): string => addPeriod(date, -GRACE_DAYS, 'DAYS') ?? date;

/** What databases and spreadsheets write for a date nobody entered. A company may truly have been formed that day. */
const PLACEHOLDER_DATE = '1970-01-01';

function checkFormation(book: Book, report: Reporter, asOf: string | undefined): void {
  const [issuer] = book.ofType('ISSUER');
  const formedOn = parseDate(issuer?.data.formation_date);
  if (issuer === undefined || formedOn === undefined) return;
  if (formedOn === PLACEHOLDER_DATE) {
    report.add('placeholder_date', {
      record: issuer,
      path: 'formation_date',
      message: `${issuer.subject} was formed on ${formedOn}, which is what a database writes for a date that was never entered`,
      details: { field: 'formation_date', value: formedOn },
    });
  }
  if (asOf !== undefined && formedOn > asOf) {
    report.add('formation_after_as_of', {
      record: issuer,
      path: 'formation_date',
      message: `${issuer.subject} was formed on ${formedOn}, after the book's date ${asOf}`,
      details: { formationDate: formedOn, asOf },
    });
  }
  // One wrong formation date gives one finding, not one for every transaction.
  const earliest = withGrace(formedOn);
  const early = book.records.filter((record) => isTransaction(record) && (record.date ?? earliest) < earliest);
  const [first] = early;
  if (first === undefined) return;
  report.add('before_formation', {
    record: issuer,
    message: `${early.length} transaction(s), such as ${first.subject} on ${first.date}, are dated more than ${GRACE_DAYS} days before the issuer was formed on ${formedOn}`,
    recordIds: early.map(({ id }) => id),
    details: { formationDate: formedOn },
  });
}

function checkPlanApprovals(book: Book, report: Reporter): void {
  const issued = [...book.ofType('TX_EQUITY_COMPENSATION_ISSUANCE'), ...book.ofType('TX_STOCK_ISSUANCE')];
  const issuances = groupBy(issued, ({ data }) => textOf(data, 'stock_plan_id'));
  for (const plan of book.ofType('STOCK_PLAN')) {
    const ofPlan = issuances.get(plan.id) ?? [];
    const approvedOn = parseDate(plan.data.board_approval_date);
    const early =
      approvedOn === undefined ? [] : ofPlan.filter(({ date }) => date !== undefined && date < withGrace(approvedOn));
    if (approvedOn !== undefined && early.length > 0) {
      report.add('issued_before_plan_approval', {
        record: plan,
        message: `${early.length} issuance(s) from ${plan.subject} are dated more than ${GRACE_DAYS} days before the board approved it on ${approvedOn}`,
        recordIds: early.map(({ id }) => id),
        details: { boardApprovalDate: approvedOn },
      });
    }
  }
}

function checkClassApprovals(book: Book, report: Reporter): void {
  const issuances = groupBy(book.ofType('TX_STOCK_ISSUANCE'), ({ data }) => textOf(data, 'stock_class_id'));
  for (const record of book.ofType('STOCK_CLASS')) {
    const approvedOn = parseDate(record.data.board_approval_date);
    if (approvedOn === undefined) continue;
    const earliest = withGrace(approvedOn);
    const early = (issuances.get(record.id) ?? []).filter(({ date }) => date !== undefined && date < earliest);
    if (early.length === 0) continue;
    report.add('issued_before_class_approval', {
      record,
      message: `${early.length} issuance(s) of ${record.subject} are dated more than ${GRACE_DAYS} days before the board approved it on ${approvedOn}`,
      recordIds: early.map(({ id }) => id),
      details: { boardApprovalDate: approvedOn },
    });
  }
}

/** OCF calls the board's approval essential for a 409A valuation, but lets the date be left out. */
function checkValuationApprovals(book: Book, report: Reporter): void {
  for (const record of book.ofType('VALUATION')) {
    if (textOf(record.data, 'valuation_type') !== '409A') continue;
    if (textOf(record.data, 'board_approval_date') !== undefined) continue;
    report.add('valuation_without_board_approval', {
      record,
      path: 'board_approval_date',
      message: `${record.subject} is a 409A valuation without a board_approval_date`,
    });
  }
}

function checkRepricings(book: Book, report: Reporter): void {
  for (const record of book.ofType('TX_EQUITY_COMPENSATION_REPRICING')) {
    const security = book.securities.get(textOf(record.data, 'security_id') ?? '');
    if (security?.family !== 'equity_compensation') continue;
    if (objectOf(security.issuance.data, repricedField(security.issuance)) !== undefined) continue;
    report.add('repricing_without_price', {
      record,
      message: `${record.subject} reprices ${security.securityId}, which has no price to replace`,
      securityIds: [security.securityId],
      details: { compensationType: textOf(security.issuance.data, 'compensation_type') ?? null },
    });
  }
}

function checkStatuses(book: Book, report: Reporter): void {
  const changes = book.ofType('CE_STAKEHOLDER_STATUS').filter(({ date }) => date !== undefined);
  for (const events of groupBy(changes, ({ data }) => textOf(data, 'stakeholder_id')).values()) {
    events.sort((a, b) => compareText(a.date ?? '', b.date ?? ''));
    const undecided = new Set<string | undefined>();
    for (const [date, sameDay] of groupBy(events, (event) => event.date)) {
      const statuses = [...new Set(sameDay.map(({ data }) => textOf(data, 'new_status')))];
      const [record] = sameDay;
      if (statuses.length < 2 || record === undefined) continue;
      undecided.add(date);
      report.add('status_conflict', {
        record,
        message: `${sameDay.length} events of ${date} give one stakeholder the statuses ${statuses.join(', ')}, and OCF does not say which one stands`,
        recordIds: sameDay.map(({ id }) => id),
        details: { date },
      });
    }
    events.forEach((record, index) => {
      if (undecided.has(record.date) || undecided.has(events[index - 1]?.date)) return;
      const status = textOf(record.data, 'new_status');
      const earlier = events[index - 1];
      if (earlier === undefined || status === undefined || textOf(earlier.data, 'new_status') !== status) return;
      report.add('status_unchanged', {
        record,
        message: `${record.subject} sets the status ${status}, which ${earlier.subject} had already set`,
        recordIds: [record.id, earlier.id],
        details: { status },
      });
    });
  }
}
