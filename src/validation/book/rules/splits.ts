import { finiteAuthorization, type Book } from '../book';
import { dayNumber } from '../dates';
import { textOf, type BookRecord } from '../records';
import type { Reporter } from '../report';
import { splitRatioOf } from '../splits';
import type { SecurityTimeline } from '../timeline';
import type { ValidateOcfBookOptions } from '../types';
import { formatUnits, ONE } from '../units';

const DEFAULT_AUTHORIZATION_WINDOW_DAYS = 90;

/** Splits themselves. Quantities on either side of one are the business of the quantity rules. */
export function checkSplits(book: Book, report: Reporter, options: ValidateOcfBookOptions): void {
  const seen = new Map<string, BookRecord>();
  for (const record of book.ofType('TX_STOCK_CLASS_SPLIT')) {
    const { numerator, denominator } = splitRatioOf(record);
    if (numerator === undefined || denominator === undefined) continue;
    const ratio = `${formatUnits(numerator)}:${formatUnits(denominator)}`;
    if (numerator <= 0n || denominator <= 0n) {
      report.add('split_ratio_not_positive', {
        record,
        message: `${record.subject} has the ratio ${ratio}, which no share count can be scaled by`,
        details: { ratio },
      });
      continue;
    }

    const classId = textOf(record.data, 'stock_class_id');
    if (record.date === undefined || classId === undefined) continue;
    const key = JSON.stringify([classId, record.date, ratio]);
    const earlier = seen.get(key);
    if (earlier === undefined) {
      seen.set(key, record);
      continue;
    }
    report.add('duplicate_split', {
      record,
      message: `${record.subject} repeats ${earlier.subject}: the same class, date and ratio ${ratio}`,
      recordIds: [record.id, earlier.id],
      details: { ratio },
    });
  }

  checkSmallLots(book, report);
  // The adjustment may be outside a part of a book.
  if (!book.full) return;
  checkAuthorizations(book, report, options.splitAuthorizationWindowDays ?? DEFAULT_AUTHORIZATION_WINDOW_DAYS);
}

function checkSmallLots(book: Book, report: Reporter): void {
  const small = new Map<BookRecord, string[]>();
  const reverse = new Map<SecurityTimeline['splits'], boolean>();
  for (const security of book.securities.values()) {
    const { splits, securityId } = security;
    if (splits.splits.length === 0) continue;
    const shrinks = reverse.get(splits) ?? splits.splits.some(({ numerator, denominator }) => numerator < denominator);
    reverse.set(splits, shrinks);
    const split = shrinks ? splitBelowOneShare(security) : undefined;
    if (split === undefined) continue;
    const lots = small.get(split);
    if (lots === undefined) small.set(split, [securityId]);
    else lots.push(securityId);
  }
  for (const [record, securityIds] of small) {
    report.add('split_below_one_share', {
      record,
      message: `${record.subject} leaves ${securityIds.length} lot(s) with less than one share`,
      securityIds,
    });
  }
}

/** The split that takes a lot from a share or more to less than one while it is outstanding. */
function splitBelowOneShare({ intervals, splits }: SecurityTimeline): BookRecord | undefined {
  for (const { from, to, units } of intervals) {
    let held = units;
    if (held === undefined || held < ONE) continue;
    const end = to === undefined ? splits.splits.length : splits.countBefore(to);
    for (let index = splits.countThrough(from); index < end; index += 1) {
      held = splits.scale(held, index, index + 1);
      if (held < ONE) return splits.splits[index]?.record;
    }
  }
  return undefined;
}

function checkAuthorizations(book: Book, report: Reporter, windowDays: number): void {
  const adjustments = new Map<string, Array<{ record: BookRecord; day: number }>>();
  for (const record of book.ofType('TX_STOCK_CLASS_AUTHORIZED_SHARES_ADJUSTMENT')) {
    const classId = textOf(record.data, 'stock_class_id');
    if (classId === undefined || record.date === undefined) continue;
    const entry = { record, day: dayNumber(record.date) };
    const known = adjustments.get(classId);
    if (known === undefined) adjustments.set(classId, [entry]);
    else known.push(entry);
  }
  for (const list of adjustments.values()) list.sort((a, b) => a.day - b.day);

  for (const stockClass of book.ofType('STOCK_CLASS')) {
    const list = adjustments.get(stockClass.id) ?? [];
    let next = 0;
    // The splits are in date order, so one pass over the adjustments serves them all.
    for (const { record, date, numerator, denominator } of book.splitsOf(stockClass.id).splits) {
      const day = dayNumber(date);
      while ((list[next]?.day ?? Infinity) < day - windowDays) next += 1;
      if (numerator <= denominator || (list[next]?.day ?? Infinity) <= day + windowDays) continue;
      const inForce = list[next - 1]?.record.data.new_shares_authorized ?? stockClass.data.initial_shares_authorized;
      const authorized = finiteAuthorization(inForce);
      if (authorized === undefined) continue;
      report.add('split_without_authorized_adjustment', {
        record,
        message:
          `${record.subject} splits ${stockClass.subject}, but its ${formatUnits(authorized)} authorized shares are not ` +
          `adjusted within ${windowDays} days`,
        details: { authorized: formatUnits(authorized), windowDays },
      });
    }
  }
}
