import { isRecord } from '../../../utils/typeConversions';
import type { Book } from '../book';
import { compareText, groupBy } from '../collections';
import { eventQuantity, ISSUANCE_FAMILIES, issuedQuantity } from '../events';
import { objectOf, textOf, textsOf, unitsOf, type BookRecord } from '../records';
import { nameSome, type Reporter } from '../report';
import { takesSomething, usedUpOn, type SecurityTimeline } from '../timeline';
import { formatUnits } from '../units';

/** Ids that must be unique, and records that look like the same thing twice. */
export function checkIdentity(book: Book, report: Reporter): void {
  checkIssuerCount(book, report);
  checkObjectIds(book, report);
  checkSecurityIds(book, report);
  checkProbableDuplicates(book, report);
  checkCustomIds(book, report);
}

function checkIssuerCount(book: Book, report: Reporter): void {
  const issuers = book.ofType('ISSUER');
  if (issuers.length === 1 || (issuers.length === 0 && !book.full)) return;
  report.add('issuer_count', {
    subject: 'ISSUER',
    message: `A book needs exactly one issuer, but this one has ${issuers.length}`,
    recordIds: issuers.map(({ id }) => id),
    details: { count: issuers.length },
  });
}

function checkObjectIds(book: Book, report: Reporter): void {
  for (const [subject, records] of groupBy(book.allRecords, ({ id, subject: name }) =>
    id === '' ? undefined : name
  )) {
    const [first] = records;
    if (first === undefined || records.length < 2) continue;
    const identical = records.every(({ data }) => isSameJson(data, first.data));
    report.add('duplicate_object_id', {
      record: first,
      message:
        `${records.length} ${identical ? 'identical' : 'different'} objects have the id of ${subject}; ` +
        'only one is followed',
      details: {
        count: records.length,
        identical,
        positions: records.map(({ position }) => position).sort((a, b) => a - b),
      },
    });
  }
  for (const [id, records] of groupBy(book.records, (record) => (record.id === '' ? undefined : record.id))) {
    if (records.length < 2) continue;
    const types = records.map(({ type }) => type);
    report.add('object_id_reused_across_types', {
      subject: `ID:${id}`,
      message: `The id ${id} is used by objects of ${types.length} types: ${types.join(', ')}`,
      recordIds: [id],
      details: { types },
    });
  }
  for (const record of book.allRecords) {
    for (const field of ['id', 'security_id', 'stakeholder_id']) {
      if (record.data[field] !== '') continue;
      report.add('empty_identifier', {
        record,
        path: field,
        message: `${record.subject} has an empty ${field}`,
        details: { field },
      });
    }
  }
}

/**
 * Whether two JSON values are equal, whatever the order of their members. Without recursion: they may nest deeply.
 * `ocfDeepEqual` also takes different spellings of a value as equal, but a copy that differs in any way is worth a look.
 */
function isSameJson(a: unknown, b: unknown): boolean {
  const pending: Array<[unknown, unknown]> = [[a, b]];
  for (let pair = pending.pop(); pair !== undefined; pair = pending.pop()) {
    const [left, right] = pair;
    if (left === right) continue;
    if (Array.isArray(left) && Array.isArray(right)) {
      if (left.length !== right.length) return false;
      left.forEach((value: unknown, index) => pending.push([value, right[index]]));
    } else if (isRecord(left) && isRecord(right)) {
      const keys = Object.keys(left);
      if (keys.length !== Object.keys(right).length || !keys.every((key) => key in right)) return false;
      for (const key of keys) pending.push([left[key], right[key]]);
    } else return false;
  }
  return true;
}

function checkSecurityIds(book: Book, report: Reporter): void {
  for (const [securityId, issuances] of book.issuances) {
    for (const record of issuances) {
      if (record.id !== securityId || securityId === '') continue;
      report.add('security_id_equals_issuance_id', {
        record,
        message: `${record.subject} uses its own object id as its security_id`,
        securityIds: [securityId],
      });
    }
    if (issuances.length < 2) continue;
    const types = [...new Set(issuances.map(({ type }) => type))];
    const cause = report.add('duplicate_security_id', {
      subject: `SECURITY:${securityId}`,
      message: `${issuances.length} issuances share the security_id ${securityId}, ${
        types.length === 1 ? 'all of one instrument' : `across instruments (${types.join(', ')})`
      }, so what refers to it is ambiguous`,
      recordIds: issuances.map(({ id }) => id),
      securityIds: [securityId],
      details: { count: issuances.length, types, sameInstrument: types.length === 1 },
    });
    report.blame(securityId, cause);
  }
}

/** What a transaction acts on and states, besides its date and quantity. */
const IDENTIFYING_FIELDS = [
  'security_id',
  'stakeholder_id',
  'stock_class_id',
  'stock_plan_id',
  'issuer_id',
  'custom_id',
  'vesting_condition_id',
  'trigger_id',
  'new_status',
  'relationship_started',
  'relationship_ended',
] as const;

/**
 * Several equal exercises or releases on one day are normal. Repeated acceptances and splits have rules of their own.
 */
function mayRepeat({ type }: BookRecord): boolean {
  return (
    type === 'TX_EQUITY_COMPENSATION_EXERCISE' ||
    type === 'TX_EQUITY_COMPENSATION_RELEASE' ||
    type === 'TX_STOCK_CLASS_SPLIT' ||
    type.endsWith('_ACCEPTANCE')
  );
}

function eventKey(record: BookRecord): string | undefined {
  const { type, data, date } = record;
  if (date === undefined || mayRepeat(record) || !(type.startsWith('TX_') || type.startsWith('CE_'))) return undefined;
  const issuance = ISSUANCE_FAMILIES.has(type);
  const quantity = issuance ? issuedQuantity(record) : eventQuantity(record);
  const total = quantity?.units ?? unitsOf(data, 'new_shares_authorized') ?? unitsOf(data, 'shares_reserved');
  return JSON.stringify([
    type,
    date,
    // Two issuances of one event have different security ids.
    ...IDENTIFYING_FIELDS.map((field) => (issuance && field === 'security_id' ? null : (textOf(data, field) ?? null))),
    // Only a consolidation has several sources, and nothing else tells two of them apart.
    textsOf(data, 'security_ids').sort(),
    total === undefined ? null : formatUnits(total),
    quantity?.currency ?? null,
    // Two repricings of one day to different prices are two events.
    unitsOf(objectOf(data, 'new_exercise_price') ?? {}, 'amount')?.toString() ?? null,
    textOf(objectOf(data, 'new_exercise_price') ?? {}, 'currency') ?? null,
  ]);
}

function checkProbableDuplicates(book: Book, report: Reporter): void {
  for (const records of groupBy(book.records, eventKey).values()) {
    const [first, ...repeats] = records;
    if (first === undefined || repeats.length === 0) continue;
    const securityIds = new Set(records.map(({ data }) => textOf(data, 'security_id') ?? ''));
    report.add('probable_duplicate_record', {
      record: first,
      message: `${first.subject} states the same event as ${nameSome(repeats.map(({ id }) => id))}`,
      recordIds: records.map(({ id }) => id),
      securityIds: [...securityIds].filter((id) => id !== ''),
    });
  }
}

/**
 * The day a security ended, was exercised or released in full, or was replaced by what looks like its balance. An
 * exercised warrant may have a remainder, but nobody can tell unless something happens to it.
 */
function lastedUntil(security: SecurityTimeline, book: Book): string | undefined {
  const { end, steps, family } = security;
  if (end !== undefined) return end.date;
  const replacedOn = book.unnamedBalances.of.get(security)?.replacedOn;
  if (replacedOn !== undefined) return replacedOn;
  if (family === 'warrant' && steps.some(({ event }) => event.action === 'exercise'))
    return steps.filter(({ event }) => takesSomething(event)).pop()?.date;
  return usedUpOn(security);
}

/** After every date of a book. */
const FOREVER = '9999-12-31~';

const PLACEHOLDER_CUSTOM_ID = /^(?:|-+|\.+|n\/?a|none|null|tbd|unknown)$/i;

function checkCustomIds(book: Book, report: Reporter): void {
  const groups = groupBy(book.securities.values(), ({ issuance, family, end }) => {
    // A retracted security never took effect, so its replacement may have the same number and date.
    if (end?.event.action === 'retraction') return undefined;
    const customId = (textOf(issuance.data, 'custom_id') ?? '').trim();
    if (PLACEHOLDER_CUSTOM_ID.test(customId)) return undefined;
    const scope = family === 'stock' ? (textOf(issuance.data, 'stock_class_id') ?? '') : family;
    return `CUSTOM_ID:${scope}/${customId}`;
  });
  for (const [subject, securities] of groups) {
    if (securities.length < 2) continue;
    // Sweep by issuance date: a balance or reissued certificate may keep the number, because its source has ended. Of
    // those issued on one day, the first to end may be the source of the others.
    const ordered = securities
      .map((security) => ({ security, until: lastedUntil(security, book) ?? FOREVER }))
      .sort((a, b) => compareText(a.security.issuedOn, b.security.issuedOn) || compareText(a.until, b.until));
    const overlapping = new Set<SecurityTimeline>();
    let last: (typeof ordered)[number] | undefined;
    for (const entry of ordered) {
      if (last !== undefined && entry.security.issuedOn < last.until) {
        overlapping.add(last.security).add(entry.security);
      }
      if (last === undefined || entry.until > last.until) last = entry;
    }
    if (overlapping.size === 0) continue;
    const holders = [...overlapping];
    report.add('duplicate_custom_id', {
      subject,
      message: `${holders.length} securities outstanding at one time share the custom_id of ${holders[0]?.issuance.subject ?? subject}`,
      recordIds: holders.map(({ issuance }) => issuance.id),
      securityIds: holders.map(({ securityId }) => securityId),
      details: { customId: textOf(holders[0]?.issuance.data ?? {}, 'custom_id') },
    });
  }
}
