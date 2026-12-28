import type { Book } from '../book';
import type { OcfBookRuleId } from '../catalogue';
import { groupBy } from '../collections';
import { addPeriod, parseDate } from '../dates';
import { endsOnLedger, isTerminal, sourcePath, type EventAction } from '../events';
import { textOf, unitsOf } from '../records';
import { nameSome, type Reporter } from '../report';
import type { SecurityStep, SecurityTimeline } from '../timeline';

/** The order of events: nothing before an issuance, nothing after the end, and outputs on the day of their event. */
export function checkLifecycle(book: Book, report: Reporter): void {
  checkEventDates(book, report);
  checkOutputDates(book, report);
  checkAdjustmentDates(book, report);
  checkSameDayTotals(book, report);
  for (const security of book.securities.values()) {
    checkEnd(security, report);
    checkAcceptances(security, report);
    checkRetraction(security, book, report);
  }
}

/** The rule an event breaks when it is dated before the issuance of its security. Vesting starts commonly are. */
function earlyEventRule(action: EventAction): OcfBookRuleId | undefined {
  if (action === 'vesting_start') return undefined;
  // Shares may have vested or been accelerated before the paper for them was made.
  if (action === 'vesting_event' || action === 'vesting_acceleration') return 'vesting_event_before_issuance';
  // A holder may sign before the issuer does, and the issuance carries the later date.
  if (action === 'acceptance') return 'acceptance_before_issuance';
  return 'event_before_issuance';
}

function checkEventDates(book: Book, report: Reporter): void {
  for (const event of book.events) {
    const { record, action } = event;
    const { date } = record;
    if (date === undefined) continue;
    const rule = earlyEventRule(action);
    for (const { security } of rule === undefined ? [] : book.effectsOf(event)) {
      const issuanceDate = security.issuance.date;
      if (rule === undefined || issuanceDate === undefined || date >= issuanceDate) continue;
      report.add(rule, {
        record,
        path: sourcePath(event, security.securityId),
        message: `${record.subject} is dated ${date}, before ${security.securityId} was issued on ${issuanceDate}`,
        securityIds: [security.securityId],
        details: { issuanceDate },
      });
    }
  }
}

/** How long after its event a certificate may ordinarily be made out. */
const DAYS_TO_ISSUE = 7;

function checkOutputDates(book: Book, report: Reporter): void {
  // Read once for each certificate, because thousands of events can share one.
  const firstSources = new Map<string, string | undefined>();
  const firstSourceOf = (id: string): string | undefined => {
    if (!firstSources.has(id)) firstSources.set(id, firstSourceDate(id, book));
    return firstSources.get(id);
  };
  for (const { record, action, sourceIds, balanceId, resultIds } of book.events) {
    const { date } = record;
    if (date === undefined) continue;
    // Released shares are delivered on or before the settlement date.
    const settlement = action === 'release' ? parseDate(record.data.settlement_date) : undefined;
    const earliest = settlement !== undefined && settlement < date ? settlement : date;
    const due = settlement !== undefined && settlement > date ? settlement : date;
    const latest = addPeriod(due, DAYS_TO_ISSUE, 'DAYS') ?? due;
    if (earliest < date) {
      report.add('release_settlement_before_release', {
        record,
        message: `${record.subject} settles on ${earliest}, before its own date ${date}`,
        securityIds: sourceIds,
        details: { settlementDate: earliest },
      });
    }

    const outputs = [...(balanceId === undefined ? [] : [balanceId]), ...resultIds]
      .filter((id) => !sourceIds.includes(id))
      .map((id) => ({ id, issuedOn: book.securities.get(id)?.issuance.date }));
    const reportOutputs = (rule: OcfBookRuleId, word: string, wrong: typeof outputs): void => {
      const [first] = wrong;
      if (first === undefined) return;
      report.add(rule, {
        record,
        message: `${record.subject} is dated ${date}, but its output ${first.id} is dated ${word}, on ${first.issuedOn}${
          wrong.length > 1 ? ` (and ${wrong.length - 1} more)` : ''
        }`,
        securityIds: wrong.map(({ id }) => id),
        details: { outputs: wrong },
      });
    };
    // A certificate may be made out some days before its event is recorded, but not before there was anything to turn
    // into it. A security of several sources may keep the date of the first, also when several events share it.
    const isBeforeSources = ({ id, issuedOn = '' }: (typeof outputs)[number]): boolean => {
      const first = firstSourceOf(id);
      return first !== undefined && issuedOn < first;
    };
    const early = outputs.filter(({ issuedOn }) => issuedOn !== undefined && issuedOn < earliest);
    reportOutputs(
      'output_before_source',
      'earlier, before its source was issued',
      early.filter((output) => isBeforeSources(output))
    );
    reportOutputs(
      'output_before_event',
      'earlier',
      early.filter((output) => !isBeforeSources(output))
    );
    reportOutputs(
      'output_after_event',
      'later',
      outputs.filter(({ issuedOn }) => issuedOn !== undefined && issuedOn > latest)
    );
  }
}

/** The day the first source of a security was issued, over all events that create it, when all their dates are known. */
function firstSourceDate(securityId: string, book: Book): string | undefined {
  let first: string | undefined;
  for (const { event } of book.claims.get(securityId) ?? []) {
    for (const sourceId of event.sourceIds) {
      const date = book.securities.get(sourceId)?.issuance.date;
      if (date === undefined) return undefined;
      if (first === undefined || date < first) first = date;
    }
  }
  return first;
}

const DEFINITION_CHANGES = [
  ['TX_STOCK_CLASS_SPLIT', 'STOCK_CLASS', 'stock_class_id'],
  ['TX_STOCK_CLASS_AUTHORIZED_SHARES_ADJUSTMENT', 'STOCK_CLASS', 'stock_class_id'],
  ['TX_STOCK_CLASS_CONVERSION_RATIO_ADJUSTMENT', 'STOCK_CLASS', 'stock_class_id'],
  ['TX_STOCK_PLAN_POOL_ADJUSTMENT', 'STOCK_PLAN', 'stock_plan_id'],
] as const;

function checkAdjustmentDates(book: Book, report: Reporter): void {
  for (const [changeType, definitionType, field] of DEFINITION_CHANGES) {
    for (const record of book.ofType(changeType)) {
      const definition = book.find(definitionType, textOf(record.data, field) ?? '');
      const approvedOn = parseDate(definition?.data.board_approval_date);
      if (definition === undefined || record.date === undefined || approvedOn === undefined) continue;
      if (record.date >= approvedOn) continue;
      report.add('adjustment_before_definition', {
        record,
        message: `${record.subject} is dated ${record.date}, before the board approved ${definition.subject} on ${approvedOn}`,
        details: { boardApprovalDate: approvedOn },
      });
    }
  }
}

/** Adjustments that state a new total, not a change of one. */
const TOTAL_ADJUSTMENTS = [
  ['TX_ISSUER_AUTHORIZED_SHARES_ADJUSTMENT', 'issuer_id', 'new_shares_authorized'],
  ['TX_STOCK_CLASS_AUTHORIZED_SHARES_ADJUSTMENT', 'stock_class_id', 'new_shares_authorized'],
  ['TX_STOCK_PLAN_POOL_ADJUSTMENT', 'stock_plan_id', 'shares_reserved'],
] as const;

function checkSameDayTotals(book: Book, report: Reporter): void {
  for (const [type, target, field] of TOTAL_ADJUSTMENTS) {
    const dated = book.ofType(type).filter(({ date }) => date !== undefined);
    const byDay = groupBy(dated, ({ data, date }) => JSON.stringify([textOf(data, target) ?? '', date]));
    for (const records of byDay.values()) {
      const totals = new Set(records.map(({ data }) => unitsOf(data, field)));
      const [first] = records;
      if (first === undefined || totals.size < 2) continue;
      report.add('same_day_totals_differ', {
        record: first,
        path: field,
        message: `${records.length} adjustments dated ${first.date} set different totals, and OCF does not say which one is in force`,
        recordIds: records.map(({ id }) => id),
        details: { totals: records.map(({ data }) => textOf(data, field) ?? null) },
      });
    }
  }
}

function checkEnd(security: SecurityTimeline, report: Reporter): void {
  const { securityId, steps, family } = security;
  const securityIds = [securityId];
  let exhaustedOn: string | undefined;
  let endOnLedger: SecurityStep | undefined;

  for (const step of steps) {
    const { event, draw, date } = step;
    const { record, action } = event;
    const terminal = isTerminal(action);
    const active = terminal || action === 'exercise' || action === 'release' || action === 'repricing';
    // Whatever an event that ends its security leaves in it, the ledger takes no second end and no later use. A stock
    // event that leaves something has a finding of its own.
    const isRefused = endOnLedger !== undefined && active && (endsOnLedger(event) || date > endOnLedger.date);
    const endedBy = isRefused ? endOnLedger : step.endedBy;
    if (family !== 'stock' && endsOnLedger(event)) endOnLedger ??= step;
    if (endedBy === undefined) {
      if (exhaustedOn !== undefined && date > exhaustedOn && (action === 'acceptance' || action === 'repricing')) {
        report.add('record_after_end', {
          record,
          message: `${record.subject} follows the full exercise or release of ${securityId} on ${exhaustedOn}`,
          securityIds,
          details: { endedOn: exhaustedOn },
        });
      }
      if ((action === 'exercise' || action === 'release') && draw !== undefined && draw.remainder <= 0n) {
        exhaustedOn ??= date;
      }
      continue;
    }

    const details = { endedBy: endedBy.event.record.subject, endedOn: endedBy.date };
    const ending = `${securityId} was ended by ${details.endedBy} on ${details.endedOn}`;
    // A retraction undoes the whole security, so none can follow another end, whatever interest that end left out.
    if (active && !isRefused && action !== 'retraction' && endedBy.endDoubt !== undefined) {
      const check = (terminal ? 'two_terminal_events' : 'event_after_end') satisfies OcfBookRuleId;
      report.add('quantity_mismatch_uncertain', {
        record,
        path: event.sourceIds.length > 1 ? `${check}/${securityId}` : check,
        message: `${record.subject} takes more of a security of which nothing is known to be left: ${ending} (not certain: ${endedBy.endDoubt})`,
        securityIds,
        details: { check, uncertainty: endedBy.endDoubt, ...details },
      });
    } else if (terminal) {
      report.add('two_terminal_events', {
        record,
        path: sourcePath(event, securityId),
        message: `${record.subject} ends a security again: ${ending}`,
        securityIds,
        details,
      });
    } else if (active) {
      report.add('event_after_end', {
        record,
        path: sourcePath(event, securityId),
        message: `${record.subject} comes too late: ${ending}`,
        securityIds,
        details,
      });
    } else if (action !== 'return_to_pool' && date > endedBy.date) {
      report.add('record_after_end', {
        record,
        message: `${record.subject} comes late: ${ending}`,
        securityIds,
        details,
      });
    }
  }
}

function checkAcceptances({ securityId, steps }: SecurityTimeline, report: Reporter): void {
  const acceptances = steps.filter(({ event }) => event.action === 'acceptance');
  if (acceptances.length < 2) return;
  report.add('multiple_acceptances', {
    subject: `SECURITY:${securityId}`,
    message: `${securityId} is accepted ${acceptances.length} times`,
    recordIds: acceptances.map(({ event }) => event.record.id),
    securityIds: [securityId],
  });
}

function checkRetraction({ securityId, steps, end }: SecurityTimeline, book: Book, report: Reporter): void {
  if (end?.event.action !== 'retraction') return;
  const { record } = end.event;
  const activity = steps
    .slice(0, steps.indexOf(end))
    .filter(({ event: { action } }) => action === 'acceptance' || action === 'exercise' || action === 'release');
  if (activity.length > 0) {
    report.add('retraction_after_activity', {
      record,
      message: `${record.subject} retracts ${securityId}, which already had ${nameSome(activity.map(({ event }) => event.record.subject))}`,
      securityIds: [securityId],
      details: { activity: activity.map(({ event }) => event.record.subject) },
    });
  }
  const creators = (book.claims.get(securityId) ?? []).map(({ event }) => event.record.subject);
  if (creators.length > 0) {
    report.add('retraction_with_live_outputs', {
      record,
      message: `${record.subject} retracts ${securityId}, but ${nameSome(creators)}, which created it, still stands`,
      securityIds: [securityId],
      details: { createdBy: creators },
    });
  }
}
