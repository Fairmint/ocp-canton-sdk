import type { SuccessorClaim } from './book';
import { pushTo } from './collections';
import { laterDate } from './dates';
import { issuedQuantity, type BookEvent } from './events';
import { textOf, type BookRecord } from './records';
import type { ClassSplits } from './splits';
import { absolute, ONE, scaleUnits, sum, type Units } from './units';

interface Certificates {
  readonly issuances: ReadonlyMap<string, readonly BookRecord[]>;
  readonly claims: ReadonlyMap<string, readonly SuccessorClaim[]>;
  readonly eventsOn: ReadonlyMap<string, readonly BookEvent[]>;
  readonly find: (type: string, id: string) => BookRecord | undefined;
  readonly splitsOf: (classId: string | undefined) => ClassSplits;
}

export interface SplitsAhead {
  /**
   * The certificates that are in the units after a split before its day, each with that split: those reissued for it,
   * and what is made of them until then. One that is stated in the units before the split all the same is left out.
   */
  readonly splitOf: ReadonlyMap<string, BookRecord>;
  /** Those that may be ahead of another split as well, which is not followed, each with the last day of the splits. */
  readonly ofSeveral: ReadonlyMap<string, string>;
}

export function findSplitsAhead(book: Certificates): SplitsAhead {
  const issuedOn = (id: string): string | undefined => book.issuances.get(id)?.[0]?.date;
  const madeOf = (securityId: string): Set<string> =>
    new Set(
      (book.eventsOn.get(securityId) ?? []).flatMap(({ action, balanceId, resultIds }) =>
        action === 'conversion' ? [] : balanceId === undefined ? resultIds : [balanceId, ...resultIds]
      )
    );
  const candidates = new Map<string, BookRecord>();
  for (const [securityId, claimed] of book.claims) {
    const split = splitBehind(claimed, book.find);
    if (split !== undefined) candidates.set(securityId, split);
  }
  // The map grows while it is read.
  const successors = new Map<string, string[]>();
  const waiting = new Map<string, number>();
  for (const [securityId, split] of candidates) {
    for (const id of madeOf(securityId)) {
      const date = issuedOn(id);
      if (date === undefined || split.date === undefined || id === securityId) continue;
      if (!candidates.has(id)) {
        if (date >= split.date) continue;
        candidates.set(id, split);
      }
      pushTo(successors, securityId, id);
      waiting.set(id, (waiting.get(id) ?? 0) + 1);
    }
  }

  // Sources come before what is made of them. Certificates in a circle never get their turn and stay candidates.
  const ready = [...candidates.keys()].filter((id) => !waiting.has(id));
  const ofSeveral = new Map<string, string>();
  // One event can make thousands of certificates, so what they hold together is added up once.
  const totals = new Map<readonly string[], Units | undefined>();
  const totalOf = (ids: readonly string[]): Units | undefined => {
    if (!totals.has(ids)) totals.set(ids, addUp(ids.map((id) => issuedUnits(book.issuances.get(id)?.[0]))));
    return totals.get(ids);
  };
  for (const id of ready) {
    if (!isAhead(id, candidates, book, totalOf)) candidates.delete(id);
    const split = candidates.get(id);
    for (const successor of successors.get(id) ?? []) {
      const other = candidates.get(successor);
      if (split?.date !== undefined && other !== split && (issuedOn(successor) ?? '') < split.date)
        ofSeveral.set(successor, laterDate(split.date, ofSeveral.get(successor) ?? other?.date ?? ''));
      const left = (waiting.get(successor) ?? 0) - 1;
      waiting.set(successor, left);
      if (left === 0) ready.push(successor);
    }
  }
  // The map grows while it is read. What is made of these certificates before the last split is as uncertain.
  for (const [id, last] of ofSeveral) {
    for (const made of madeOf(id)) {
      if ((issuedOn(made) ?? last) >= last || (ofSeveral.get(made) ?? '') >= last) continue;
      ofSeveral.delete(made);
      ofSeveral.set(made, last);
    }
  }
  return { splitOf: candidates, ofSeveral };
}

function splitBehind(claims: readonly SuccessorClaim[], find: Certificates['find']): BookRecord | undefined {
  for (const { event } of claims) {
    const splitId = event.action === 'reissuance' ? textOf(event.record.data, 'split_transaction_id') : undefined;
    if (splitId !== undefined) return find('TX_STOCK_CLASS_SPLIT', splitId);
  }
  return undefined;
}

/**
 * Whether a certificate is in the units after its split. A source may name the split and still state the shares of the
 * day, or put shares of both kinds in one certificate. Its number then tells, unless both units explain it.
 */
function isAhead(
  securityId: string,
  ahead: ReadonlyMap<string, BookRecord>,
  book: Certificates,
  totalOf: (ids: readonly string[]) => Units | undefined
): boolean {
  const split = ahead.get(securityId);
  const claims = book.claims.get(securityId) ?? [];
  const sourceIds = claims.flatMap(({ event }) => event.sourceIds);
  const isSplitOf = (id: string): boolean => ahead.get(id) === split;
  if (sourceIds.every(isSplitOf)) return true;
  if (splitBehind(claims, book.find) === undefined && !sourceIds.some(isSplitOf)) return false;

  const issuance = book.issuances.get(securityId)?.[0];
  const all = book.splitsOf(textOf(issuance?.data ?? {}, 'stock_class_id'));
  const named = all.splits.find(({ record }) => record === split);
  const resultIds = claims.length === 1 ? (claims[0]?.event.resultIds ?? []) : [securityId];
  const issued = totalOf(resultIds);
  if (named === undefined || issued === undefined) return true;
  const { numerator, denominator } = named;

  // Each lot as its readings on the day of its event, in the units before the split and after it.
  const [before, after]: [Units[][], Units[][]] = [[], []];
  for (const { event, role } of claims) {
    const isOnlyResult = role === 'result' && (claims.length === 1 || event.resultIds.length === 1);
    if (!isOnlyResult || event.action === 'conversion') return true;
    for (const sourceId of event.sourceIds) {
      const source = book.issuances.get(sourceId)?.[0];
      const takesAll = event.action === 'consolidation' || event.action === 'reissuance';
      const units = takesAll ? issuedUnits(source) : event.quantity?.units;
      const on = event.record.date;
      const from = takesAll ? source?.date : on;
      if (units === undefined || from === undefined || on === undefined) return true;
      const ownSplit = ahead.get(sourceId);
      const readings = holdingsOn(on, units, from, ownSplit === undefined ? all : all.without(ownSplit));
      before.push(isSplitOf(sourceId) ? readings.map((held) => scaleUnits(held, denominator, numerator)) : readings);
      after.push(isSplitOf(sourceId) ? readings : readings.map((held) => scaleUnits(held, numerator, denominator)));
    }
  }
  const tolerance = ONE * BigInt(Math.max(resultIds.length, before.length));
  // A share that the split rounded stands for as many before it as the split makes into one.
  const rounded = scaleUnits(ONE, denominator, numerator) * BigInt(sourceIds.filter(isSplitOf).length);
  return explains(after, issued, tolerance) || !explains(before, issued, tolerance + rounded);
}

/** Whether lots add up to a quantity. Several are only added up as the units rule reads them. */
function explains(lots: readonly Units[][], issued: Units, tolerance: Units): boolean {
  const totals = lots.length === 1 ? (lots[0] ?? []) : [sum(lots.map(([first = 0n]) => first))];
  return totals.some((total) => absolute(total - issued) < tolerance);
}

/** What a quantity can be on a later day: a record of a split's day is in the units of either side. */
function holdingsOn(date: string, units: Units, from: string, splits: ClassSplits): Units[] {
  const ends = [splits.countThrough(date), splits.countBefore(date)];
  return [splits.countThrough(from), splits.countBefore(from)].flatMap((start) =>
    ends.map((end) => splits.scale(units, start, end))
  );
}

function issuedUnits(issuance: BookRecord | undefined): Units | undefined {
  return issuance === undefined ? undefined : issuedQuantity(issuance)?.units;
}

function addUp(units: ReadonlyArray<Units | undefined>): Units | undefined {
  const known = units.filter((value) => value !== undefined);
  return known.length === units.length ? sum(known) : undefined;
}
