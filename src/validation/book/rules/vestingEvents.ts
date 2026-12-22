import type { Book } from '../book';
import { compareText, take } from '../collections';
import { objectsOf, textOf } from '../records';
import { MAX_KNOWN_IDS, type Reporter } from '../report';
import { usedUpOn, type SecurityStep, type SecurityTimeline } from '../timeline';
import type { VestingGraph } from '../vestingGraph';

/** Vesting starts and events against the terms of their security: the right condition, once, on the path taken. */
export function checkVestingEvents(book: Book, report: Reporter): void {
  const started = new Set<string>();
  for (const { action, sourceIds } of book.events) {
    // A balance or transferred security often does not repeat the start recorded for its source.
    if (action === 'vesting_start') for (const id of sourceIds) started.add(book.lineageOf(id));
  }

  for (const security of book.securities.values()) {
    if (security.family === 'convertible') continue;
    const graph = book.vestingGraphOf(textOf(security.issuance.data, 'vesting_terms_id'));
    const met = security.steps.filter(
      ({ event }) => event.action === 'vesting_start' || event.action === 'vesting_event'
    );
    if (met.length > 0) checkRecords(security, met, graph, report);
    if (graph !== undefined && book.full && !started.has(book.lineageOf(security.securityId))) {
      checkNotStarted(security, graph, report);
    }
  }
}

interface MetCondition {
  readonly step: SecurityStep;
  readonly conditionId: string;
}

function checkRecords(
  security: SecurityTimeline,
  steps: readonly SecurityStep[],
  graph: VestingGraph | undefined,
  report: Reporter
): void {
  const { securityId, issuance } = security;
  const securityIds = [securityId];
  if (graph === undefined) {
    // Terms that do not exist are reported as a missing reference.
    if (textOf(issuance.data, 'vesting_terms_id') !== undefined) return;
    const hasVestings = objectsOf(issuance.data, 'vestings').length > 0;
    for (const { event } of steps) {
      report.add(hasVestings ? 'vesting_record_beside_vestings' : 'vesting_record_without_terms', {
        record: event.record,
        message: `${event.record.subject} is on ${securityId}, which has ${hasVestings ? 'explicit vestings and ' : ''}no vesting terms`,
        securityIds,
      });
    }
    return;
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
  checkOrder(security, met, graph, report);
}

function checkOrder(
  { securityId }: SecurityTimeline,
  met: readonly MetCondition[],
  graph: VestingGraph,
  report: Reporter
): void {
  const securityIds = [securityId];
  const first = new Map<string, MetCondition>();
  let latest: MetCondition | undefined;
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
      if (isOffPath(condition, latest, graph)) {
        report.add('vesting_off_path', {
          record,
          message:
            latest === undefined
              ? `${record.subject} meets the condition ${conditionId} of ${securityId}, but none of those before it is recorded`
              : `${record.subject} meets the condition ${conditionId} of ${securityId}, which does not follow from ${latest.conditionId}`,
          securityIds,
          details: { conditionId, ...(latest === undefined ? {} : { after: latest.conditionId }) },
        });
        continue;
      }
    }
    latest = condition;
  }
}

/** The record's own date: the timeline moves one that is before the issuance. */
const dateOf = ({ step }: MetCondition): string => step.event.record.date ?? step.date;

function isOffPath({ conditionId }: MetCondition, latest: MetCondition | undefined, graph: VestingGraph): boolean {
  if (!graph.hasPredecessor(conditionId)) return false;
  return latest === undefined || !graph.leadsTo(latest.conditionId, conditionId);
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
