import type { Book } from '../book';
import { compareText, countPrefix, take } from '../collections';
import { objectsOf, textOf } from '../records';
import { MAX_KNOWN_IDS, nameSome, type Reporter } from '../report';
import { usedUpOn, type SecurityStep, type SecurityTimeline } from '../timeline';
import type { VestingGraph } from '../vestingGraph';

/** Vesting starts and events against the terms of their security: the right condition, once, on the path taken. */
export function checkVestingEvents(book: Book, report: Reporter): void {
  const started = new Set<string>();
  for (const { action, sourceIds } of book.events) {
    // A balance or transferred security often does not repeat the start recorded for its source.
    if (action === 'vesting_start') for (const id of sourceIds) started.add(book.lineageOf(id));
  }

  const paths = new Map<string, VestingPath>();
  for (const security of sourcesFirst(book)) {
    if (security.family === 'convertible') continue;
    const inherited = conditionsBefore(security, paths, book);
    const graph = book.vestingGraphOf(textOf(security.issuance.data, 'vesting_terms_id'));
    const met = security.steps.filter(
      ({ event }) => event.action === 'vesting_start' || event.action === 'vesting_event'
    );
    const own = met.length > 0 ? checkRecords(security, met, graph, inherited, book, report) : [];
    paths.set(security.securityId, { inherited, own });
    if (graph !== undefined && book.full && !started.has(book.lineageOf(security.securityId))) {
      checkNotStarted(security, graph, report);
    }
  }
}

interface MetCondition {
  readonly step: SecurityStep;
  readonly conditionId: string;
}

/** A condition met on the path, with the last ones of all paths after it. */
interface PathStep {
  readonly condition: MetCondition;
  readonly latest: readonly string[];
}

/**
 * The conditions a security went through. OCF takes one path only, but shares that came to different conditions before
 * they were put in one certificate each go on from their own.
 */
interface VestingPath {
  /** The last ones met on the securities it was made of. */
  readonly inherited: readonly string[];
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

/** The last conditions met on the sources of a security when it was made of them. A conversion makes other shares. */
function conditionsBefore(
  { securityId, issuedOn }: SecurityTimeline,
  paths: ReadonlyMap<string, VestingPath>,
  book: Book
): string[] {
  const conditions = new Set<string>();
  for (const { event } of book.claims.get(securityId) ?? []) {
    if (event.action === 'conversion') continue;
    const date = event.record.date ?? issuedOn;
    for (const sourceId of event.sourceIds) {
      const { own = [], inherited = [] } = paths.get(sourceId) ?? {};
      const last = own[countPrefix(own, ({ condition }) => dateOf(condition) <= date) - 1];
      for (const id of last?.latest ?? inherited) conditions.add(id);
    }
  }
  return [...conditions];
}

function checkRecords(
  security: SecurityTimeline,
  steps: readonly SecurityStep[],
  graph: VestingGraph | undefined,
  inherited: readonly string[],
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
  inherited: readonly string[],
  book: Book,
  report: Reporter
): PathStep[] {
  const securityIds = [securityId];
  const path: PathStep[] = [];
  const first = new Map<string, MetCondition>();
  let latest = inherited;
  let earlierEvent: MetCondition | undefined;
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
              : `${record.subject} meets the condition ${conditionId} of ${securityId}, which does not follow from ${nameSome(latest)}`,
          securityIds,
          details: { conditionId, ...(latest.length === 0 ? {} : { after: latest.join(',') }) },
        });
        continue;
      }
    }
    const isFollowed = (id: string): boolean => id === conditionId || graph.leadsTo(id, conditionId);
    // Shares that came from another path are still where they were.
    const elsewhere = latest.some(isFollowed) ? latest.filter((id) => graph.nodes.has(id) && !isFollowed(id)) : [];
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
  latest: readonly string[],
  graph: VestingGraph,
  { full }: Book
): boolean {
  if (!graph.hasPredecessor(conditionId)) return false;
  // Part of a book may lack the records before.
  if (latest.length === 0) return full;
  // The sources had other terms, so how far they had come on these is not known.
  if (latest.some((id) => !graph.nodes.has(id))) return false;
  return !latest.some((id) => id === conditionId || graph.leadsTo(id, conditionId));
}

function checkNotStarted(security: SecurityTimeline, graph: VestingGraph, report: Reporter): void {
  const { securityId, issuance, end, intervals } = security;
  const isGone = end !== undefined || intervals[intervals.length - 1]?.units === 0n || usedUpOn(security) !== undefined;
  // Explicit vestings stand in for the terms, and then nothing depends on a start.
  if (isGone || objectsOf(issuance.data, 'vestings').length > 0) return;
  const start = [...graph.nodes.values()].find(({ trigger }) => trigger === 'VESTING_START_DATE');
  if (start === undefined) return;
  report.add('vesting_not_started', {
    record: issuance,
    message: `${securityId} vests from the condition ${start.id}, but no vesting start is recorded for it`,
    securityIds: [securityId],
    details: { conditionId: start.id },
  });
}
