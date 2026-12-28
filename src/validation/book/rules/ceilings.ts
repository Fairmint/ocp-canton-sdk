import { finiteAuthorization, type Book } from '../book';
import type { OcfBookRuleId } from '../catalogue';
import { compareText, countPrefix, groupBy, pushTo } from '../collections';
import { parseDate } from '../dates';
import { EVER, findExcesses, type Excess, type LevelChange, type LimitChange } from '../levels';
import { textOf, type BookRecord } from '../records';
import type { Reporter } from '../report';
import type { ClassSplits } from '../splits';
import type { SecurityTimeline } from '../timeline';
import { formatUnits, largest, ONE, type Units } from '../units';

/**
 * Outstanding stock against authorized shares, over the whole history. Repurchased shares leave the total, because OCF
 * has no event that puts them into treasury. Part of a book does not show what is outstanding, so it is not checked.
 */
export function checkCeilings(book: Book, report: Reporter): void {
  if (!book.full) return;
  const classes = outstandingByClass(book);
  const adjustments = groupBy(book.ofType('TX_STOCK_CLASS_AUTHORIZED_SHARES_ADJUSTMENT'), ({ data }) =>
    textOf(data, 'stock_class_id')
  );

  const issuedInAll: LevelChange[] = [];
  const authorizedInAll: LevelChange[] = [];
  const lastDate = latestDate(book);
  for (const classId of new Set([...book.ofType('STOCK_CLASS').map(({ id }) => id), ...classes.keys()])) {
    const stockClass = book.find('STOCK_CLASS', classId);
    const changes = classes.get(classId) ?? [];
    const splits = book.splitsOf(classId);
    const limits = limitsOf(stockClass?.data.initial_shares_authorized, adjustments.get(classId) ?? []);
    const { excesses, totals } = findExcesses({
      changes,
      limits,
      splits,
      // A split leaves fractions that sources round, one way or the other.
      tolerance: splits.splits.length > 0 ? ONE : 0n,
    });
    if (stockClass !== undefined) {
      reportExcesses('class_over_authorized', stockClass, excesses, 'shares outstanding, but only', report);
    }

    let previous = 0n;
    for (const { date, total } of totals) {
      if (total !== previous) issuedInAll.push({ date, units: total - previous });
      previous = total;
    }
    const start = firstUse(stockClass, changes, adjustments.get(classId) ?? []) ?? lastDate;
    for (const change of steps(limits, start)) authorizedInAll.push(change);
  }
  checkIssuer(book, issuedInAll, authorizedInAll, report);
}

function outstandingByClass(book: Book): Map<string, LevelChange[]> {
  const classes = new Map<string, LevelChange[]>();
  for (const security of book.securities.values()) {
    const { family, classId, end } = security;
    // A retracted issuance never took effect.
    if (family !== 'stock' || classId === undefined || end?.event.action === 'retraction') continue;
    for (const change of countedChanges(security, book)) pushTo(classes, classId, change);
  }
  return classes;
}

/**
 * What a security adds to its class. Shares that stayed in it, and that another issuance may hold as their balance, are
 * counted there and only once.
 */
function countedChanges(security: SecurityTimeline, book: Book): LevelChange[] {
  const splits = book.splitsOf(security.classId);
  const changes = holdingChanges(security, splits);
  const unnamed = book.unnamedBalances.of.get(security);
  if (unnamed === undefined) return changes;
  const totalsOf = (parts: readonly LevelChange[]) => findExcesses({ changes: parts, limits: [], splits }).totals;
  const own = totalsOf(changes);
  const others = totalsOf(unnamed.balances.flatMap((balance) => holdingChanges(balance, splits)));
  // Both have an entry for the day of every split.
  const totalOn = (totals: typeof own, day: string): Units =>
    totals[countPrefix(totals, ({ date }) => date <= day) - 1]?.total ?? 0n;
  let counted = { units: 0n, from: EVER };
  return [...new Set([...own, ...others].map(({ date }) => date))].sort(compareText).map((date) => {
    const isReplaced = unnamed.replacedOn !== undefined && date >= unnamed.replacedOn;
    const units = isReplaced ? 0n : largest([totalOn(own, date) - totalOn(others, date), 0n]);
    const before = splits.scaleBetween(counted.units, counted.from, date);
    counted = { units, from: date };
    return { date, units: units - before, record: security.issuance };
  });
}

function holdingChanges({ intervals, splits, issuance }: SecurityTimeline, classSplits: ClassSplits): LevelChange[] {
  let held = { units: 0n, from: EVER };
  return intervals.flatMap(({ from, units = 0n }) => {
    const before = splits.scaleBetween(held.units, held.from, from);
    held = { units, from };
    const change = units - before;
    const ahead = splits.leftOut;
    if (ahead === undefined || ahead.date <= from) return [{ date: from, units: change, record: issuance }];
    // Shares already in the units of a split to come count in today's until its day, when the class total scales.
    const today = splits.inUnitsOf(from, change);
    const rounding = splits.scaleBetween(change, from, ahead.date) - classSplits.scaleBetween(today, from, ahead.date);
    return [
      { date: from, units: today, record: issuance },
      { date: ahead.date, units: rounding, record: issuance },
    ];
  });
}

/** The authorization over time. The initial number has no date of its own, so it holds from the start. */
function limitsOf(initial: unknown, adjustments: readonly BookRecord[]): LimitChange[] {
  return [
    { date: EVER, limit: finiteAuthorization(initial) },
    ...adjustments.flatMap((record) =>
      record.date === undefined
        ? []
        : [{ date: record.date, limit: finiteAuthorization(record.data.new_shares_authorized), record }]
    ),
  ];
}

/**
 * Limits as changes of a total. The first one counts from `start`, and later ones from their own dates. Of several on
 * one day, whose order is unknown, the lowest comes last, because here a higher number is the suspicious one.
 */
function steps(limits: readonly LimitChange[], start: string): LevelChange[] {
  let previous = 0n;
  return [...limits]
    .sort((a, b) => compareText(a.date, b.date) || Number((b.limit ?? 0n) - (a.limit ?? 0n)))
    .map(({ date, limit = 0n, record }) => {
      const units = limit - previous;
      previous = limit;
      return { date: date < start ? start : date, units, ...(record === undefined ? {} : { record }) };
    });
}

/**
 * The day a class is first seen to exist. A class has no start date in OCF, and one that a later round creates must not
 * count against the authorization that the issuer had before it.
 */
function firstUse(
  stockClass: BookRecord | undefined,
  changes: readonly LevelChange[],
  adjustments: readonly BookRecord[]
): string | undefined {
  let first: string | undefined;
  for (const date of [...changes, ...adjustments].map((entry) => entry.date)) {
    if (date !== undefined && (first === undefined || date < first)) first = date;
  }
  return (
    first ?? parseDate(stockClass?.data.stockholder_approval_date) ?? parseDate(stockClass?.data.board_approval_date)
  );
}

/** The last date of any record. */
export function latestDate(book: Book): string {
  let latest = EVER;
  for (const { date } of book.records) if (date !== undefined && date > latest) latest = date;
  return latest;
}

function checkIssuer(
  book: Book,
  issued: readonly LevelChange[],
  authorized: readonly LevelChange[],
  report: Reporter
): void {
  const [issuer] = book.ofType('ISSUER');
  if (issuer === undefined) return;
  const limits = limitsOf(issuer.data.initial_shares_authorized, book.ofType('TX_ISSUER_AUTHORIZED_SHARES_ADJUSTMENT'));
  const tolerance = book.ofType('TX_STOCK_CLASS_SPLIT').length > 0 ? ONE : 0n;
  const outstanding = findExcesses({ changes: issued, limits, tolerance }).excesses;
  reportExcesses('issuer_over_authorized', issuer, outstanding, 'shares outstanding, but only', report);
  const assigned = findExcesses({ changes: authorized, limits }).excesses;
  reportExcesses(
    'class_authorizations_exceed_issuer',
    issuer,
    assigned,
    'shares authorized in its classes, but',
    report
  );

  const last = limits.reduce((a, b) => (b.date > a.date || (b.date === a.date && isHigher(b, a)) ? b : a));
  if (last.limit === undefined) return;
  const adjusted = new Set(
    book.ofType('TX_STOCK_CLASS_AUTHORIZED_SHARES_ADJUSTMENT').map(({ data }) => textOf(data, 'stock_class_id'))
  );
  for (const record of book.ofType('STOCK_CLASS')) {
    // An adjustment can only be a number.
    if (record.data.initial_shares_authorized !== 'UNLIMITED' || adjusted.has(record.id)) continue;
    report.add('unbounded_class_under_bounded_issuer', {
      record,
      message: `${record.subject} is authorized without limit, but the issuer has only ${formatUnits(last.limit)} authorized shares`,
      details: { issuerAuthorized: formatUnits(last.limit) },
    });
  }
}

const isHigher = ({ limit }: LimitChange, { limit: other }: LimitChange): boolean =>
  limit === undefined || (other !== undefined && limit > other);

/** One finding per stretch of time above the limit, named by its first day, so that each can be acknowledged. */
export function reportExcesses(
  rule: OcfBookRuleId,
  definition: BookRecord,
  excesses: readonly Excess[],
  words: string,
  report: Reporter
): void {
  for (const { from, to, peak, records } of excesses) {
    // Nothing is over a limit below zero, which `negative_quantity` reports
    if (peak.total <= 0n) continue;
    const excess: Units = peak.total - peak.limit;
    report.add(rule, {
      subject: from === EVER ? definition.subject : `${definition.subject}/${from}`,
      message:
        `${definition.subject} has ${formatUnits(peak.total)} ${words} ${formatUnits(peak.limit)} ` +
        `on ${peak.date} (above since ${from}, ${to === undefined ? 'not cured' : `cured on ${to}`})`,
      recordIds: records.map(({ id }) => id),
      ...(from === EVER ? {} : { date: from }),
      details: {
        from,
        ...(to === undefined ? {} : { to }),
        cured: to !== undefined,
        peakDate: peak.date,
        total: formatUnits(peak.total),
        limit: formatUnits(peak.limit),
        excess: formatUnits(excess),
      },
    });
  }
}
