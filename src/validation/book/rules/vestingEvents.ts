import type { Book } from '../book';
import { compareText, countPrefix, take } from '../collections';
import { addPeriod } from '../dates';
import { objectsOf, textOf } from '../records';
import { MAX_KNOWN_IDS, nameSome, type Reporter } from '../report';
import { usedUpOn, type SecurityStep, type SecurityTimeline } from '../timeline';
import type { VestingGraph, VestingNode } from '../vestingGraph';

/** Vesting starts and events against the terms of their security: the right condition, once, on the path taken. */
export function checkVestingEvents(book: Book, report: Reporter): void {
  const started = new Set<string>();
  for (const { action, sourceIds } of book.events) {
    if (action === 'vesting_start') for (const id of sourceIds) started.add(id);
  }

  const paths = new Map<string, VestingPath>();
  for (const security of sourcesFirst(book)) {
    if (security.family === 'convertible') continue;
    const { securityId } = security;
    // A balance or transferred security often does not repeat the start recorded for its source.
    if (sourcesOf(securityId, book).some(({ sourceId }) => started.has(sourceId))) started.add(securityId);
    const termsId = textOf(security.issuance.data, 'vesting_terms_id');
    const inherited = conditionsBefore(security, termsId, paths, book);
    const graph = book.vestingGraphOf(termsId);
    const met = security.steps.filter(
      ({ event }) => event.action === 'vesting_start' || event.action === 'vesting_event'
    );
    const own = met.length > 0 ? checkRecords(security, met, graph, inherited, book, report) : [];
    paths.set(securityId, { termsId, inherited, own });
    if (graph?.start !== undefined && book.full && !started.has(securityId)) {
      checkNotStarted(security, graph.start, book, report);
    }
  }
}

interface MetCondition {
  readonly step: SecurityStep;
  readonly conditionId: string;
}

/** The id of a condition, or `undefined` for one of other terms: how far that is on these is not known. */
type LastMet = string | undefined;

/** A condition met on the path, with the last ones of all paths after it. */
interface PathStep {
  readonly condition: MetCondition;
  readonly latest: readonly LastMet[];
}

/**
 * The conditions a security went through. OCF takes one path only, but shares that came to different conditions before
 * they were put in one certificate each go on from their own.
 */
interface VestingPath {
  readonly termsId: string | undefined;
  /** The last ones met on the securities it was made of. */
  readonly inherited: readonly LastMet[];
  /** Those recorded on itself, in date order. */
  readonly own: readonly PathStep[];
}

/** Every security after those it was made of. In a circle, some have to come before. */
function* sourcesFirst(book: Book): Iterable<SecurityTimeline> {
  const seen = new Set<string>();
  for (const id of book.securities.keys()) {
    const pending = [{ id, isReady: false }];
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      if (next.isReady) {
        const security = book.securities.get(next.id);
        if (security !== undefined) yield security;
      } else if (!seen.has(next.id)) {
        seen.add(next.id);
        pending.push({ id: next.id, isReady: true });
        for (const { event } of book.claims.get(next.id) ?? []) {
          for (const sourceId of event.sourceIds)
            if (!seen.has(sourceId)) pending.push({ id: sourceId, isReady: false });
        }
      }
    }
  }
}

/** What a security was made of, with the date of each event if it has one. A conversion makes other shares. */
function sourcesOf(securityId: string, book: Book): Array<{ sourceId: string; date: string | undefined }> {
  return (book.claims.get(securityId) ?? []).flatMap(({ event: { action, sourceIds, record } }) =>
    action === 'conversion' ? [] : sourceIds.map((sourceId) => ({ sourceId, date: record.date }))
  );
}

/** The last conditions met on the sources of a security when it was made of them. */
function conditionsBefore(
  { securityId, issuedOn }: SecurityTimeline,
  termsId: string | undefined,
  paths: ReadonlyMap<string, VestingPath>,
  book: Book
): LastMet[] {
  const conditions = new Set<LastMet>();
  for (const { sourceId, date = issuedOn } of sourcesOf(securityId, book)) {
    const path = paths.get(sourceId);
    if (path === undefined) continue;
    const last = path.own[countPrefix(path.own, ({ condition }) => dateOf(condition) <= date) - 1];
    // Other terms can use the same ids for other conditions.
    for (const id of last?.latest ?? path.inherited) conditions.add(path.termsId === termsId ? id : undefined);
  }
  return [...conditions];
}

function checkRecords(
  security: SecurityTimeline,
  steps: readonly SecurityStep[],
  graph: VestingGraph | undefined,
  inherited: readonly LastMet[],
  book: Book,
  report: Reporter
): PathStep[] {
  const { securityId, issuance } = security;
  const securityIds = [securityId];
  if (graph === undefined) {
    // Terms that do not exist are reported as a missing reference.
    if (textOf(issuance.data, 'vesting_terms_id') !== undefined) return [];
    const hasVestings = objectsOf(issuance.data, 'vestings').length > 0;
    for (const { event } of steps) {
      report.add(hasVestings ? 'vesting_record_beside_vestings' : 'vesting_record_without_terms', {
        record: event.record,
        message: `${event.record.subject} is on ${securityId}, which has ${hasVestings ? 'explicit vestings and ' : ''}no vesting terms`,
        securityIds,
      });
    }
    return [];
  }

  const met: MetCondition[] = [];
  for (const step of steps) {
    const { record, action } = step.event;
    const conditionId = textOf(record.data, 'vesting_condition_id');
    if (conditionId === undefined) continue;
    const node = graph.nodes.get(conditionId);
    if (node === undefined) {
      report.add('unknown_vesting_condition', {
        record,
        message: `${record.subject} names the condition ${conditionId}, which the vesting terms of ${securityId} do not have`,
        securityIds,
        details: { conditionId, known: take(graph.nodes.keys(), MAX_KNOWN_IDS) },
      });
      continue;
    }
    const expected = action === 'vesting_start' ? 'VESTING_START_DATE' : 'VESTING_EVENT';
    if (node.trigger !== undefined && node.trigger !== expected) {
      report.add('vesting_condition_trigger_mismatch', {
        record,
        message: `${record.subject} names the condition ${conditionId}, whose trigger is ${node.trigger}, not ${expected}`,
        securityIds,
        details: { conditionId, expected, actual: node.trigger },
      });
      continue;
    }
    met.push({ step, conditionId });
  }
  // OCF does not order the records of one day.
  const place = ({ conditionId }: MetCondition): number => graph.order.get(conditionId) ?? 0;
  met.sort((a, b) => compareText(dateOf(a), dateOf(b)) || place(a) - place(b));
  return checkOrder(security, met, graph, inherited, book, report);
}

/** Returns the conditions that were met on the path. */
function checkOrder(
  { securityId }: SecurityTimeline,
  met: readonly MetCondition[],
  graph: VestingGraph,
  inherited: readonly LastMet[],
  book: Book,
  report: Reporter
): PathStep[] {
  const securityIds = [securityId];
  const path: PathStep[] = [];
  const first = new Map<string, MetCondition>();
  let latest = inherited;
  let earlierEvent: MetCondition | undefined;
  let firstRoot: MetCondition | undefined;
  let start: MetCondition | undefined;
  for (const condition of met) {
    const { step, conditionId } = condition;
    const { record, action } = step.event;
    const known = first.get(conditionId);
    if (known !== undefined) {
      report.add('vesting_repeated', {
        record,
        message: `${record.subject} records the condition ${conditionId} of ${securityId} again, after ${known.step.event.record.subject}`,
        recordIds: [record.id, known.step.event.record.id],
        securityIds,
        details: { conditionId },
      });
      continue;
    }
    first.set(conditionId, condition);

    if (action === 'vesting_start') {
      if (start !== undefined) {
        report.add('second_vesting_start', {
          record,
          message: `${record.subject} starts the vesting of ${securityId} on ${conditionId}, but it had started on ${start.conditionId}`,
          recordIds: [record.id, start.step.event.record.id],
          securityIds,
          details: { conditionIds: [start.conditionId, conditionId] },
        });
      }
      start ??= condition;
      if (earlierEvent !== undefined && dateOf(earlierEvent) < dateOf(condition)) {
        report.add('vesting_start_after_event', {
          record,
          message: `The vesting of ${securityId} starts on ${dateOf(condition)}, after ${earlierEvent.step.event.record.subject}`,
          recordIds: [record.id, earlierEvent.step.event.record.id],
          securityIds,
        });
      }
    } else {
      earlierEvent ??= condition;
      if (isOffPath(condition, latest, graph, book)) {
        report.add('vesting_off_path', {
          record,
          message:
            latest.length === 0
              ? `${record.subject} meets the condition ${conditionId} of ${securityId}, but none of those before it is recorded`
              : `${record.subject} meets the condition ${conditionId} of ${securityId}, which does not follow from ${nameSome(latest.flatMap((id) => id ?? []))}`,
          securityIds,
          details: { conditionId, ...(latest.length === 0 ? {} : { after: latest.join(',') }) },
        });
        continue;
      }
      const taken = graph.hasPredecessor(conditionId) ? dueBefore(condition, latest, first, graph) : undefined;
      const otherRoot = graph.hasPredecessor(conditionId) ? undefined : firstRoot;
      if (!graph.hasPredecessor(conditionId)) firstRoot ??= condition;
      if (taken !== undefined || otherRoot !== undefined) {
        report.add('vesting_off_path', {
          record,
          message:
            taken === undefined
              ? `${record.subject} meets the condition ${conditionId} of ${securityId}, but ${otherRoot?.conditionId} was met before, and only one path is taken`
              : `${record.subject} meets the condition ${conditionId} of ${securityId}, but its terms had gone on to ${taken.id} on ${taken.on}`,
          securityIds,
          details: { conditionId, taken: taken?.id ?? otherRoot?.conditionId },
        });
        continue;
      }
    }
    const isFollowed = (id: LastMet): boolean => id !== undefined && comesTo(id, conditionId, graph);
    // Shares that came from another path are still where they were.
    const elsewhere = latest.length > 1 ? latest.filter((id) => !isFollowed(id)) : [];
    latest = action === 'vesting_start' ? [conditionId] : [...elsewhere, conditionId];
    path.push({ condition, latest });
  }
  return path;
}

/** The record's own date: the timeline moves one that is before the issuance. */
const dateOf = ({ step }: MetCondition): string => step.event.record.date ?? step.date;

/** Whether a condition can follow none of those met last. A security may repeat the last record of its source. */
function isOffPath(
  { conditionId }: MetCondition,
  latest: readonly LastMet[],
  graph: VestingGraph,
  { full }: Book
): boolean {
  if (!graph.hasPredecessor(conditionId)) return false;
  // Part of a book may lack the records before.
  if (latest.length === 0) return full;
  return !latest.some((id) => id === undefined || comesTo(id, conditionId, graph));
}

/**
 * The condition that the terms had gone on to when a later one was met. After each condition, OCF takes the first of the
 * next ones to be met, and of those on one day the first listed. One with a schedule is met by its date alone.
 */
function dueBefore(
  condition: MetCondition,
  latest: readonly LastMet[],
  met: ReadonlyMap<string, MetCondition>,
  graph: VestingGraph
): { id: string; on: string } | undefined {
  const [last, ...others] = latest;
  const { conditionId } = condition;
  const next = last === undefined ? [] : (graph.nodes.get(last)?.next ?? []);
  const place = next.indexOf(conditionId);
  // Shares from several places, or a condition further on, may have come another way.
  if (others.length > 0 || place < 0) return undefined;
  for (const [index, id] of next.entries()) {
    const node = graph.nodes.get(id);
    if (node === undefined || index === place || graph.leadsTo(id, conditionId)) continue;
    const from = met.get(node.relativeTo ?? '');
    const on = node.on ?? (from === undefined ? undefined : firstInstallment(dateOf(from), node.period ?? {}));
    const date = dateOf(condition);
    if (on !== undefined && (on < date || (on === date && index < place))) return { id, on };
  }
  return undefined;
}

/** The day a schedule first vests, counted from the day of another condition. */
function firstInstallment(from: string, period: Readonly<Record<string, unknown>>): string | undefined {
  const { type, length, cliff_installment: cliff, day_of_month: dayOfMonth } = period;
  if (typeof length !== 'number') return undefined;
  const count = length * Math.max(1, typeof cliff === 'number' ? cliff : 1);
  if (type === 'DAYS') return addPeriod(from, count, 'DAYS');
  const [day] = typeof dayOfMonth === 'string' ? (/^\d\d/.exec(dayOfMonth) ?? []) : [];
  if (day === undefined) return addPeriod(from, count, 'MONTHS');
  const month = addPeriod(`${from.slice(0, 8)}01`, count, 'MONTHS');
  const end = month && addPeriod(addPeriod(month, 1, 'MONTHS') ?? month, -1, 'DAYS');
  const stated = month && `${month.slice(0, 8)}${day}`;
  // The last day of a month that does not have the stated one.
  return end !== undefined && stated !== undefined && end < stated ? end : stated;
}

const comesTo = (from: string, to: string, graph: VestingGraph): boolean => from === to || graph.leadsTo(from, to);

function checkNotStarted(security: SecurityTimeline, start: VestingNode, book: Book, report: Reporter): void {
  const { securityId, issuance, end, intervals } = security;
  const isGone =
    end !== undefined ||
    intervals[intervals.length - 1]?.units === 0n ||
    usedUpOn(security) !== undefined ||
    book.unnamedBalances.of.get(security)?.replacedOn !== undefined;
  // Explicit vestings stand in for the terms, and then nothing depends on a start.
  if (isGone || objectsOf(issuance.data, 'vestings').length > 0) return;
  report.add('vesting_not_started', {
    record: issuance,
    message: `${securityId} vests from the condition ${start.id}, but no vesting start is recorded for it`,
    securityIds: [securityId],
    details: { conditionId: start.id },
  });
}
