import { compareText } from './collections';
import type { BookRecord } from './records';
import { NO_SPLITS, type ClassSplits } from './splits';
import type { Units } from './units';

/** Something that raises or lowers a total on a day, in the units after that day's splits. */
export interface LevelChange {
  readonly date: string;
  readonly units: Units;
  readonly record?: BookRecord;
}

/** A new limit from a day on. `undefined` stands for none. */
export interface LimitChange {
  readonly date: string;
  readonly limit: Units | undefined;
  readonly record?: BookRecord;
}

/** A stretch of days on which a total is above its limit. */
export interface Excess {
  readonly from: string;
  /** The first day the total is within the limit again, or `undefined` when it never is. */
  readonly to: string | undefined;
  /** The day of the largest excess, with the numbers of that day. */
  readonly peak: { readonly date: string; readonly total: Units; readonly limit: Units };
  /** What changed on the first day. */
  readonly records: readonly BookRecord[];
}

export interface LevelInput {
  readonly changes: readonly LevelChange[];
  /** Of several on one day, whose order is unknown, the highest counts. */
  readonly limits: readonly LimitChange[];
  /** Raises the limit for good, whatever limit is set later. */
  readonly additions?: readonly LevelChange[];
  /** The splits that scale the total. */
  readonly splits?: ClassSplits;
  /** Whether the splits scale the limit too. */
  readonly limitIsScaled?: boolean;
  /** An excess below this is rounding. */
  readonly tolerance?: Units;
}

/** Before every date of a book. */
export const EVER = '0000-01-01';

/**
 * Compares a total with its limit at the end of every day, in one pass over the days on which something changes. OCF
 * dates have no time of day, so the order within a day is unknown and only its end counts.
 */
export function findExcesses(input: LevelInput): { excesses: Excess[]; totals: Array<{ date: string; total: Units }> } {
  const { splits = NO_SPLITS, limitIsScaled = false, tolerance = 0n } = input;
  const changes = byDate(input.changes);
  const limits = byDate(input.limits);
  const additions = byDate(input.additions ?? []);
  const dates = [...new Set([...changes, ...limits, ...additions, ...splits.splits].map(({ date }) => date))].sort(
    compareText
  );

  const totals: Array<{ date: string; total: Units }> = [];
  const excesses: Excess[] = [];
  let [total, added]: [Units, Units] = [0n, 0n];
  let limit: Units | undefined;
  let open: { from: string; peak: Excess['peak']; records: BookRecord[] } | undefined;
  let [split, change, nextLimit, addition] = [0, 0, 0, 0];

  for (const date of dates) {
    const today: BookRecord[] = [];
    const through = splits.countThrough(date);
    if (through > split) {
      for (const { record } of splits.splits.slice(split, through)) today.push(record);
      total = splits.scale(total, split, through);
      if (limitIsScaled) {
        added = splits.scale(added, split, through);
        limit = limit === undefined ? undefined : splits.scale(limit, split, through);
      }
      split = through;
    }
    let isFirst = true;
    for (let entry = limits[nextLimit]; entry?.date === date; entry = limits[nextLimit]) {
      if (isFirst || entry.limit === undefined || (limit !== undefined && entry.limit > limit)) ({ limit } = entry);
      isFirst = false;
      if (entry.record !== undefined) today.push(entry.record);
      nextLimit += 1;
    }
    for (let entry = additions[addition]; entry?.date === date; entry = additions[addition]) {
      added += entry.units;
      addition += 1;
    }
    for (let entry = changes[change]; entry?.date === date; entry = changes[change]) {
      total += entry.units;
      if (entry.record !== undefined && entry.units > 0n) today.push(entry.record);
      change += 1;
    }
    totals.push({ date, total });

    const allowed = limit === undefined ? undefined : limit + added;
    if (allowed === undefined || total <= allowed || total - allowed < tolerance) {
      if (open !== undefined) excesses.push({ ...open, to: date });
      open = undefined;
    } else if (open === undefined) {
      open = { from: date, peak: { date, total, limit: allowed }, records: today };
    } else if (total - allowed > open.peak.total - open.peak.limit) {
      open.peak = { date, total, limit: allowed };
    }
  }
  if (open !== undefined) excesses.push({ ...open, to: undefined });
  return { excesses, totals };
}

function byDate<T extends { readonly date: string }>(entries: readonly T[]): T[] {
  return [...entries].sort((a, b) => compareText(a.date, b.date));
}
