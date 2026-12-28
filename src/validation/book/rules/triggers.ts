import { isRecord } from '../../../utils/typeConversions';
import type { Book } from '../book';
import { compareText } from '../collections';
import { parseDate } from '../dates';
import { objectOf, objectsOf, textOf, unitsOf, type BookRecord } from '../records';
import type { Reporter } from '../report';
import { formatUnits } from '../units';

type JsonObject = Readonly<Record<string, unknown>>;

interface Mechanism {
  /** Where the mechanism is in its record. */
  readonly path: string;
  readonly mechanism: JsonObject;
}

/** The triggers of warrants and convertibles, and the conversion terms of any record. */
export function checkTriggers(book: Book, report: Reporter): void {
  for (const type of ['TX_CONVERTIBLE_ISSUANCE', 'TX_WARRANT_ISSUANCE']) {
    for (const record of book.ofType(type)) {
      checkTriggerList(record, report);
      checkMechanisms(record, report);
    }
  }
  for (const type of ['STOCK_CLASS', 'TX_STOCK_CLASS_CONVERSION_RATIO_ADJUSTMENT']) {
    for (const record of book.ofType(type)) checkMechanisms(record, report);
  }
  for (const { record, sourceIds } of book.events) {
    const triggerId = textOf(record.data, 'trigger_id');
    const security = triggerId === undefined ? undefined : book.securities.get(sourceIds[0] ?? '');
    const trigger = security === undefined ? undefined : book.triggersOf(security).get(triggerId ?? '');
    if (trigger !== undefined && record.date !== undefined) checkTriggerDate(record, record.date, trigger, report);
  }
}

/** The triggers of an issuance, each with its place in the record. */
function placedTriggers({ data }: BookRecord): Array<{ path: string; trigger: JsonObject }> {
  return ['conversion_triggers', 'exercise_triggers'].flatMap((field) =>
    objectsOf(data, field).map((trigger, index) => ({ path: `${field}[${index}]`, trigger }))
  );
}

const securityIdsOf = ({ data }: BookRecord): string[] => {
  const id = textOf(data, 'security_id');
  return id === undefined ? [] : [id];
};

function checkTriggerList(record: BookRecord, report: Reporter): void {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const { path, trigger } of placedTriggers(record)) {
    const id = textOf(trigger, 'trigger_id');
    if (id !== undefined) {
      if (seen.has(id)) repeated.add(id);
      seen.add(id);
    }
    const [start, end] = [parseDate(trigger.start_date), parseDate(trigger.end_date)];
    if (start === undefined || end === undefined || start <= end) continue;
    report.add('trigger_range_reversed', {
      record,
      path,
      message: `The trigger ${id} of ${record.subject} ends on ${end}, before it starts on ${start}`,
      securityIds: securityIdsOf(record),
      details: { triggerId: id, startDate: start, endDate: end },
    });
  }
  for (const triggerId of repeated) {
    report.add('duplicate_trigger_id', {
      record,
      path: triggerId,
      message: `Several triggers of ${record.subject} have the id ${triggerId}, so a trigger_id does not tell them apart`,
      securityIds: securityIdsOf(record),
      details: { triggerId },
    });
  }
}

/**
 * On-condition, at-will and unspecified triggers have no date to compare with. A trigger in a range can only be used in
 * it: one that was extended needs its issuance corrected, because OCF has no event for that.
 */
function checkTriggerDate(record: BookRecord, date: string, trigger: JsonObject, report: Reporter): void {
  const type = textOf(trigger, 'type');
  if (type === 'ELECTIVE_IN_RANGE') {
    const [start, end] = [parseDate(trigger.start_date), parseDate(trigger.end_date)];
    if (start === undefined || end === undefined || start > end || (date >= start && date <= end)) return;
    report.add('trigger_outside_range', {
      record,
      message: `${record.subject} is dated ${date}, outside the range of its trigger from ${start} to ${end}`,
      securityIds: securityIdsOf(record),
      details: { triggerId: trigger.trigger_id, startDate: start, endDate: end },
    });
  } else if (type === 'AUTOMATIC_ON_DATE') {
    const expected = parseDate(trigger.trigger_date);
    if (expected === undefined || expected === date) return;
    report.add('trigger_date_mismatch', {
      record,
      message: `${record.subject} is dated ${date}, but its trigger converts on ${expected}`,
      securityIds: securityIdsOf(record),
      details: { triggerId: trigger.trigger_id, triggerDate: expected },
    });
  }
}

function mechanismsOf(record: BookRecord): Mechanism[] {
  const { data } = record;
  const found: Mechanism[] = [];
  const add = (path: string, mechanism: unknown): void => {
    if (isRecord(mechanism)) found.push({ path, mechanism });
  };
  add('new_ratio_conversion_mechanism', data.new_ratio_conversion_mechanism);
  objectsOf(data, 'conversion_rights').forEach((right, index) => {
    add(`conversion_rights[${index}]`, right.conversion_mechanism);
  });
  for (const { path, trigger } of placedTriggers(record)) {
    add(path, objectOf(trigger, 'conversion_right')?.conversion_mechanism);
  }
  return found;
}

function checkMechanisms(record: BookRecord, report: Reporter): void {
  const securityIds = securityIdsOf(record);
  for (const { path, mechanism } of mechanismsOf(record)) {
    for (const field of ['ratio', 'exit_multiple']) {
      const ratio = objectOf(mechanism, field) ?? {};
      const [numerator, denominator] = [unitsOf(ratio, 'numerator'), unitsOf(ratio, 'denominator')];
      if (numerator === undefined || denominator === undefined) continue;
      // Two negative terms make a positive ratio.
      if (denominator !== 0n && numerator * denominator >= 0n) continue;
      report.add(denominator === 0n ? 'conversion_ratio_invalid' : 'negative_quantity', {
        record,
        path: `${path}.${field}`,
        message: `${record.subject} has a ${field} of ${formatUnits(numerator)}/${formatUnits(denominator)}`,
        securityIds,
        details: { path, field },
      });
    }

    const periods = objectsOf(mechanism, 'interest_rates').flatMap((rate, index) => {
      const start = parseDate(rate.accrual_start_date);
      const end = parseDate(rate.accrual_end_date);
      return start === undefined ? [] : [{ place: `${path}.interest_rates[${index}]`, start, end }];
    });
    for (const { place, start, end } of periods) {
      if (end === undefined || start <= end) continue;
      report.add('interest_period_reversed', {
        record,
        path: place,
        message: `Interest on ${record.subject} accrues from ${start} to ${end}`,
        securityIds,
        details: { path, startDate: start, endDate: end },
      });
    }
    const ordered = periods
      .filter(({ start, end }) => end === undefined || start <= end)
      .sort((a, b) => compareText(a.start, b.start));
    // The end is inclusive. A period without one lasts until the next begins.
    const overlap = ordered.find(({ start }, index) => {
      const earlier = ordered[index - 1];
      return earlier !== undefined && (earlier.start === start || (earlier.end !== undefined && earlier.end >= start));
    });
    if (overlap === undefined) continue;
    report.add('interest_periods_overlap', {
      record,
      path: overlap.place,
      message: `The interest period of ${record.subject} from ${overlap.start} begins before the one before it has ended`,
      securityIds,
      details: { path, startDate: overlap.start },
    });
  }
}
