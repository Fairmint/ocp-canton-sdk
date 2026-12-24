import type { Book, SuccessorClaim } from '../book';
import type { OcfBookRuleId } from '../catalogue';
import { compareText, groupBy } from '../collections';
import type { BookEvent } from '../events';
import { objectsOf, unitsOf } from '../records';
import { indexPath, type Reporter } from '../report';
import { hasFraction } from '../splits';
import { leavesRest, type SecurityTimeline } from '../timeline';
import { absolute, formatUnits, ONE } from '../units';

/** Whole share numbers, both ends included. */
interface NumberRange {
  readonly start: bigint;
  readonly end: bigint;
}

/** Share-number ranges: each on its own, within an issuance, between outstanding lots, and from source to successor. */
export function checkShareNumbers(book: Book, report: Reporter): void {
  const numbered = new Map<string, readonly NumberRange[]>();
  for (const security of book.securities.values()) {
    if (security.family !== 'stock') continue;
    const ranges = readRanges(security, report);
    if (ranges.length > 0) numbered.set(security.securityId, ranges);
  }
  if (numbered.size === 0) return;

  const securities = [...numbered.keys()].flatMap((id) => book.securities.get(id) ?? []);
  for (const lots of groupBy(securities, ({ classId }) => classId).values()) checkReuse(lots, numbered, report);
  const shared = readSharedResults(numbered, book);
  for (const event of book.events) checkSuccessors(event, numbered, shared, book, report);
}

/** Reads the ranges of an issuance and reports the bad ones. Returns the usable ones in order, adjacent ones joined. */
function readRanges({ issuance: record, securityId, issued }: SecurityTimeline, report: Reporter): NumberRange[] {
  const listed = objectsOf(record.data, 'share_numbers_issued');
  if (listed.length === 0) return [];
  const securityIds = [securityId];
  const ranges: NumberRange[] = [];
  const add = (rule: OcfBookRuleId, index: number, text: string, words: string): void => {
    report.add(rule, {
      record,
      path: indexPath('share_numbers_issued', [index]),
      message: `The share numbers ${text} of ${record.subject} ${words}`,
      securityIds,
      details: { index, range: text },
    });
  };

  listed.forEach((range, index) => {
    const [start, end] = [unitsOf(range, 'starting_share_number'), unitsOf(range, 'ending_share_number')];
    if (start === undefined || end === undefined) return;
    const text = `${formatUnits(start)}-${formatUnits(end)}`;
    if (start === 0n && end === 0n)
      add('placeholder_share_range', index, text, 'name no share, and the ledger does not keep them');
    else if (hasFraction(start) || hasFraction(end))
      add('share_range_not_integer', index, text, 'have a fraction, but a number names one share');
    else if (end < start) add('share_range_reversed', index, text, 'end before they start');
    else if (start < ONE) add('share_range_below_one', index, text, 'start below 1, but shares are counted from 1');
    else ranges.push({ start: start / ONE, end: end / ONE });
  });

  const { merged, overlapping } = mergeRanges(ranges);
  if (overlapping.length > 0) {
    report.add('share_ranges_overlap', {
      record,
      message: `The share numbers of ${record.subject} overlap at ${overlapping[0]}, but a number names one share`,
      securityIds,
      details: { overlapping },
    });
  }

  // The sum says nothing more when a range is already wrong.
  const isSound = ranges.length === listed.length && overlapping.length === 0;
  if (!isSound || issued === undefined || issued.units < 0n) return merged;
  const count = ranges.reduce((total, { start, end }) => total + end - start + 1n, 0n) * ONE;
  const isWhole = !hasFraction(issued.units);
  if (count === issued.units || (!isWhole && absolute(count - issued.units) < ONE)) return merged;
  report.add(isWhole ? 'share_ranges_sum' : 'share_ranges_sum_uncertain', {
    record,
    message: `${record.subject} lists ${formatUnits(count)} share numbers for ${formatUnits(issued.units)} shares`,
    securityIds,
    details: { listed: formatUnits(count), quantity: formatUnits(issued.units) },
  });
  return merged;
}

/** Puts ranges in order and joins those that touch or overlap. Names the ones that overlap an earlier one. */
function mergeRanges(ranges: readonly NumberRange[]): { merged: NumberRange[]; overlapping: string[] } {
  const merged: NumberRange[] = [];
  const overlapping: string[] = [];
  for (const range of [...ranges].sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0))) {
    const last = merged[merged.length - 1];
    if (last === undefined || range.start > last.end + 1n) {
      merged.push(range);
      continue;
    }
    if (range.start <= last.end) overlapping.push(`${range.start}-${range.end}`);
    if (range.end > last.end) merged[merged.length - 1] = { start: last.start, end: range.end };
  }
  return { merged, overlapping };
}

/** Numbered slots, each empty or with the end of a range, that find the last range up to a position to reach a number. */
class SlotTree {
  private readonly size: number;
  /** The highest end below each node, or zero, which no range reaches. */
  private readonly ends: bigint[];

  constructor(length: number) {
    let size = 1;
    while (size < length) size *= 2;
    this.size = size;
    this.ends = new Array<bigint>(2 * size).fill(0n);
  }

  private endOf(node: number): bigint {
    return this.ends[node] ?? 0n;
  }

  set(slot: number, end: bigint): void {
    let node = slot + this.size;
    this.ends[node] = end;
    for (node >>= 1; node >= 1; node >>= 1) {
      const [left, right] = [this.endOf(2 * node), this.endOf(2 * node + 1)];
      this.ends[node] = left > right ? left : right;
    }
  }

  clear(slot: number): void {
    this.set(slot, 0n);
  }

  /** The highest slot that is not above `slot` and whose range ends at `number` or later, or -1. */
  lastReaching(number: bigint, slot: number): number {
    if (slot < 0) return -1;
    let node = slot + this.size;
    if (this.endOf(node) >= number) return slot;
    // Climb until a left neighbour has such a range, then go down to its highest slot.
    while (node > 1 && (node % 2 === 0 || this.endOf(node - 1) < number)) node >>= 1;
    if (node <= 1) return -1;
    node -= 1;
    while (node < this.size) node = this.endOf(2 * node + 1) >= number ? 2 * node + 1 : 2 * node;
    return node - this.size;
  }
}

/**
 * Finds lots of one class that hold the same number at the same time, in one sweep over their dates. OCF does not say
 * how far a share number is unique, so this is only suspicious. Numbers may be used again once their lot has ended, or
 * once a split has given every share a new number.
 */
function checkReuse(
  lots: readonly SecurityTimeline[],
  numbered: ReadonlyMap<string, readonly NumberRange[]>,
  report: Reporter
): void {
  const entries = lots
    .filter(({ end }) => end?.event.action !== 'retraction')
    .flatMap((lot) => {
      const until = numbersEndOn(lot);
      if (until !== undefined && until <= lot.issuedOn) return [];
      return (numbered.get(lot.securityId) ?? []).map((range) => ({ lot, until, range }));
    })
    .sort((a, b) => (a.range.start < b.range.start ? -1 : a.range.start > b.range.start ? 1 : 0))
    .map((entry, slot) => ({ ...entry, slot }));
  // On one day the lots that end make room first.
  const moments = entries
    .flatMap((entry) => [
      { entry, date: entry.lot.issuedOn, starts: true },
      ...(entry.until === undefined ? [] : [{ entry, date: entry.until, starts: false }]),
    ])
    .sort((a, b) => compareText(a.date, b.date) || Number(a.starts) - Number(b.starts));

  const inUse = new SlotTree(entries.length);
  const reported = new Set<SecurityTimeline>();
  // Ranges are in the order of their starts, so one overlaps this one if it is among these and reaches its start.
  const lastStartingUpTo = (number: bigint): number => {
    let low = 0;
    let high = entries.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((entries[middle]?.range.start ?? 0n) <= number) low = middle + 1;
      else high = middle;
    }
    return low - 1;
  };
  for (const { entry, starts } of moments) {
    const { slot, lot, range } = entry;
    if (!starts) {
      inUse.clear(slot);
      continue;
    }
    const other = entries[inUse.lastReaching(range.start, lastStartingUpTo(range.end))];
    // A lot with a finding still has its numbers, which a later one may repeat.
    inUse.set(slot, range.end);
    if (other === undefined || reported.has(lot)) continue;
    reported.add(lot);
    report.add('share_numbers_reused', {
      record: lot.issuance,
      message: `${lot.securityId} has the share numbers ${range.start}-${range.end}, but ${other.lot.securityId} is still outstanding with ${other.range.start}-${other.range.end}`,
      recordIds: [lot.issuance.id, other.lot.issuance.id],
      securityIds: [lot.securityId, other.lot.securityId],
      details: { range: `${range.start}-${range.end}`, other: `${other.range.start}-${other.range.end}` },
    });
  }
}

/**
 * The day from which a lot no longer has its share numbers, or it is not known which: nothing says which shares left a
 * lot that goes on with fewer.
 */
function numbersEndOn({ end, steps, splits, issuedOn }: SecurityTimeline): string | undefined {
  const split = splits.splits[splits.countThrough(issuedOn)]?.date;
  const last = steps.find(leavesRest) ?? end;
  if (last === undefined || (split !== undefined && split < last.date)) return split;
  return last.date;
}

/** Whether a split between two securities gave every share a new number. */
const isRenumbered = ({ splits, issuedOn }: SecurityTimeline, next: SecurityTimeline): boolean =>
  splits.countBefore(issuedOn) < splits.countThrough(next.issuedOn);

/**
 * Whether each security that several events result in has numbers that none of its sources had. Each is read once,
 * because thousands of events can share one certificate.
 */
function readSharedResults(
  numbered: ReadonlyMap<string, readonly NumberRange[]>,
  book: Book
): ReadonlyMap<string, boolean> {
  const shared = new Map<string, boolean>();
  for (const [securityId, claims] of book.claims) {
    const [security, ranges] = [book.securities.get(securityId), numbered.get(securityId)];
    if (claims.length < 2 || security === undefined || ranges === undefined) continue;
    const held = heldBySources(security, claims, numbered, book);
    shared.set(securityId, held !== undefined && hasOthers(ranges, held));
  }
  return shared;
}

/** The numbers of everything that was transferred into a security, or `undefined` when some of its own may be new. */
function heldBySources(
  security: SecurityTimeline,
  claims: readonly SuccessorClaim[],
  numbered: ReadonlyMap<string, readonly NumberRange[]>,
  book: Book
): NumberRange[] | undefined {
  if (claims.some(({ event }) => event.action !== 'transfer')) return undefined;
  const held: NumberRange[] = [];
  for (const sourceId of new Set(claims.map(({ event }) => event.sourceIds[0] ?? ''))) {
    const [source, ranges] = [book.securities.get(sourceId), numbered.get(sourceId)];
    if (source === undefined || ranges === undefined) return undefined;
    if (source.classId !== security.classId || isRenumbered(source, security)) return undefined;
    for (const range of ranges) held.push(range);
  }
  return mergeRanges(held).merged;
}

/** A balance is part of its source, and so is a transferred lot. A new certificate may still carry new numbers. */
function checkSuccessors(
  event: BookEvent,
  numbered: ReadonlyMap<string, readonly NumberRange[]>,
  shared: ReadonlyMap<string, boolean>,
  book: Book,
  report: Reporter
): void {
  const { record, action, sourceIds, balanceId, resultIds } = event;
  const [sourceId] = sourceIds;
  const held = action === 'consolidation' || sourceId === undefined ? undefined : numbered.get(sourceId);
  const source = sourceId === undefined ? undefined : book.securities.get(sourceId);
  if (held === undefined || source === undefined) return;

  const successors = [...(balanceId === undefined ? [] : [balanceId]), ...(action === 'transfer' ? resultIds : [])]
    .filter((id) => id !== sourceId)
    .flatMap((id) => book.securities.get(id) ?? [])
    .filter(({ family, classId }) => family === 'stock' && classId === source.classId);
  if (successors.length === 0 || successors.some((next) => isRenumbered(source, next))) return;

  if (!successors.some(({ securityId }) => numbered.has(securityId))) {
    report.add('share_numbers_lost', {
      record,
      message: `${sourceId} has share numbers, but no successor of ${record.subject} has any`,
      securityIds: [source.securityId, ...successors.map(({ securityId }) => securityId)],
    });
    return;
  }
  // A balance comes from this event alone, whatever else claims it.
  const strangers = successors.filter(
    ({ securityId }) =>
      (securityId === balanceId ? undefined : shared.get(securityId)) ?? hasOthers(numbered.get(securityId) ?? [], held)
  );
  if (strangers.length === 0) return;
  report.add('successor_share_numbers', {
    record,
    message: `${strangers[0]?.securityId} has share numbers that ${sourceId} did not have`,
    securityIds: [source.securityId, ...strangers.map(({ securityId }) => securityId)],
  });
}

/** Whether some of the ranges are not within the merged, ordered ones. */
const hasOthers = (ranges: readonly NumberRange[], held: readonly NumberRange[]): boolean =>
  ranges.some((range) => !isWithin(range, held));

/** Whether one of the merged, ordered ranges contains another range. */
function isWithin(range: NumberRange, held: readonly NumberRange[]): boolean {
  let low = 0;
  let high = held.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((held[middle]?.start ?? 0n) <= range.start) low = middle + 1;
    else high = middle;
  }
  const container = held[low - 1];
  return container !== undefined && container.end >= range.end;
}
