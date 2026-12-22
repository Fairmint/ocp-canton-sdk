import { getOcfSchema, OCF_OBJECT_SCHEMA_PATHS } from '../../utils/ocfZodSchemas';
import { normalizeObjectType } from '../../utils/planSecurityAliases';
import { isRecord } from '../../utils/typeConversions';
import { normalizeZeroUuidReferences, optionalReferenceFields } from '../../utils/zeroUuidNormalization';
import { compareText, pushTo } from './collections';
import { parseDate } from './dates';
import type { Reporter } from './report';
import type { OcfBookInput, OcfBookManifest } from './types';
import { parseUnits, type Units } from './units';

type JsonObject = Readonly<Record<string, unknown>>;

/** One readable OCF object of the book. Its fields are unchecked: read them through the helpers below. */
export interface BookRecord {
  /** Place in the input, only to help find the object there: no finding may depend on it. */
  readonly position: number;
  /** `object_type` with the `TX_PLAN_SECURITY_*` aliases resolved to `TX_EQUITY_COMPENSATION_*`. */
  readonly type: string;
  /** The object id, or `''` when it is absent. */
  readonly id: string;
  /** Stable name of the record in violations: its type and id, or a number when it has no id. */
  readonly subject: string;
  /** `undefined` for definitions and for a date that is not one. */
  readonly date: string | undefined;
  /** A plain copy of the source with deprecated spellings and database placeholders resolved. */
  readonly data: JsonObject;
  /** The plain copy as it is in the input. */
  readonly source: JsonObject;
  /** Whether the source keeps to its OCF schema. */
  readonly isValid: boolean;
}

/** A string field, or `undefined` when it is absent, null or no string. */
export function textOf(data: JsonObject, field: string): string | undefined {
  const value = data[field];
  return typeof value === 'string' ? value : undefined;
}

/** The strings of a list field. Other members are schema violations and are left out. */
export function textsOf(data: JsonObject, field: string): string[] {
  const value = data[field];
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

/** The objects of a list field. Other members are schema violations and are left out. */
export function objectsOf(data: JsonObject, field: string): JsonObject[] {
  const value = data[field];
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

export function objectOf(data: JsonObject, field: string): JsonObject | undefined {
  const value = data[field];
  return isRecord(value) ? value : undefined;
}

export function unitsOf(data: JsonObject, field: string): Units | undefined {
  return parseUnits(data[field]);
}

/** Visits every nested object with the field it came from, without recursion: input may be nested to any depth. */
export function forEachObject(data: JsonObject, visit: (object: JsonObject, field: string) => void): void {
  const pending: Array<{ value: unknown; field: string }> = [{ value: data, field: '' }];
  for (let entry = pending.pop(); entry !== undefined; entry = pending.pop()) {
    const { value, field } = entry;
    if (Array.isArray(value)) {
      for (const item of value) if (typeof item === 'object') pending.push({ value: item, field });
    } else if (isRecord(value)) {
      visit(value, field);
      for (const [name, item] of Object.entries(value)) {
        if (typeof item === 'object') pending.push({ value: item, field: name });
      }
    }
  }
}

const MANIFEST_LISTS = [
  'stakeholders',
  'stockClasses',
  'stockPlans',
  'vestingTerms',
  'stockLegendTemplates',
  'transactions',
  'valuations',
  'documents',
  'financings',
] as const satisfies ReadonlyArray<keyof OcfBookManifest>;

function isIterable(value: unknown): value is Iterable<unknown> {
  return value !== null && typeof value === 'object' && Symbol.iterator in value;
}

function collectEntries(input: OcfBookInput, report: Reporter): unknown[] {
  const entries: unknown[] = [];
  // Reading a property or the next entry can run code of the caller's, which may throw. So can asking what there is.
  const read = (subject: string, valueOf: () => unknown): void => {
    try {
      const value = valueOf();
      if (value === undefined) return;
      if (!isIterable(value)) throw new TypeError('it is not a list');
      for (const entry of value) entries.push(entry);
    } catch (error) {
      const message = `The ${subject} cannot be read as OCF objects: ${errorText(error)}`;
      report.add('unreadable_object', { subject, message });
    }
  };

  read('input', () => {
    if (isIterable(input)) return input;
    if (!isRecord(input)) return null;
    if ('object_type' in input || !['issuer', ...MANIFEST_LISTS].some((key) => key in input)) {
      throw new TypeError('it is one object, and neither a list of them nor a manifest');
    }
    read('issuer', () => (input.issuer === undefined || input.issuer === null ? undefined : [input.issuer]));
    for (const list of MANIFEST_LISTS) read(list, () => input[list]);
    // A misspelled list would otherwise go unchecked without a word.
    for (const key of Object.keys(input)) {
      if (key === 'issuer' || (MANIFEST_LISTS as readonly string[]).includes(key)) continue;
      read(key, () => {
        const value = input[key];
        if (value === undefined || value === null) return undefined;
        throw new TypeError('a manifest has no such member');
      });
    }
    return undefined;
  });
  return entries;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown failure';
}

/** JSON has no such numbers, and `JSON.stringify` turns them into `null`, which is valid in some fields. */
function refuseNonFinite(field: string, value: unknown): unknown {
  if (typeof value === 'number' && !Number.isFinite(value)) throw new TypeError(`${field} is ${value}`);
  return value;
}

/**
 * Copies an entry through JSON, so that getters, proxies, cycles and class instances meet the validator once, here, and
 * the rules read only plain data.
 */
function plainCopy(entry: unknown): { value: unknown; text: string } | { failure: string } {
  try {
    const text = JSON.stringify(entry) as string | undefined;
    if (text === undefined) return { failure: 'it is not JSON data' };
    // Only then, because a replacer gives up on less deeply nested data.
    if (text.includes('null')) JSON.stringify(entry, refuseNonFinite);
    return { value: JSON.parse(text), text };
  } catch (error) {
    return { failure: errorText(error) };
  }
}

/**
 * Resolves deprecated spellings, so every rule reads one form. The schema check has already seen the original.
 *
 * `normalizeOcfData` does the same for the writers, but it throws on data that the schema refuses, which has to be
 * readable here, and removes fields that rules compare, such as `option_grant_type`.
 */
function normalize(type: string, source: JsonObject): JsonObject {
  const data: Record<string, unknown> = { ...normalizeZeroUuidReferences(source) };
  const move = (from: string, to: string, convert: (value: unknown) => unknown = (value) => value): void => {
    if (data[to] === undefined && data[from] !== undefined) data[to] = convert(data[from]);
    delete data[from];
  };

  // An optional reference that is empty is absent for the writers too: `empty_text` reports it.
  for (const field of optionalReferenceFields(type)) {
    if (data[field] === '') delete data[field];
  }
  switch (type) {
    case 'STOCK_PLAN':
      move('stock_class_id', 'stock_class_ids', (id) => [id]);
      break;
    case 'TX_STOCK_CLASS_SPLIT':
      if (data.split_ratio === undefined && data.split_ratio_numerator !== undefined) {
        data.split_ratio = { numerator: data.split_ratio_numerator, denominator: data.split_ratio_denominator };
      }
      break;
    case 'TX_STOCK_CONVERSION':
      move('quantity', 'quantity_converted');
      break;
    case 'TX_STOCK_CONSOLIDATION':
      move('resulting_security_ids', 'resulting_security_id', (ids) => (Array.isArray(ids) ? ids[0] : ids));
      break;
  }
  return data;
}

const MAX_ISSUES_IN_MESSAGE = 3;
const UNKNOWN_PROPERTY = /must NOT have additional properties (\{.*\})$/s;
const NO_ALTERNATIVE = /must match (?:exactly one|a) schema in (?:oneOf|anyOf)/;

interface SchemaIssue {
  readonly path: string;
  readonly message: string;
}

/** Names a place in a record as `vestings[0].amount`. */
function pathText(segments: readonly PropertyKey[]): string {
  return segments.reduce<string>(
    (path, segment) =>
      typeof segment === 'number' ? `${path}[${segment}]` : `${path}${path === '' ? '' : '.'}${String(segment)}`,
    ''
  );
}

/**
 * Groups the issues of an object by the place they are at. A value that fits none of several alternatives breaks a
 * keyword of each, anywhere below it, so all of that is one group.
 */
function groupIssues(issues: ReadonlyArray<{ path: PropertyKey[]; message: string }>): Map<string, SchemaIssue[]> {
  const alternatives = new Set(
    issues
      .filter(({ path, message }) => path.length > 0 && NO_ALTERNATIVE.test(message))
      .map(({ path }) => pathText(path))
  );
  const groups = new Map<string, SchemaIssue[]>();
  for (const { path, message } of issues) {
    const unknown = UNKNOWN_PROPERTY.exec(message)?.[1];
    const property =
      unknown === undefined ? undefined : textOf(JSON.parse(unknown) as JsonObject, 'additionalProperty');
    const segments = property === undefined ? path : [...path, property];
    const above = segments.map((_, index) => pathText(segments.slice(0, index + 1)));
    pushTo(groups, above.find((place) => alternatives.has(place)) ?? pathText(segments), {
      path: pathText(segments),
      message,
    });
  }
  return groups;
}

type SchemaIssues = ReadonlyMap<string, readonly SchemaIssue[]>;

function reportSchemaIssues(record: BookRecord, groups: SchemaIssues, report: Reporter): void {
  for (const [path, issues] of groups) {
    const shown = issues.slice(0, MAX_ISSUES_IN_MESSAGE).map(({ message }) => message);
    const hidden = issues.length - shown.length;
    report.add('schema_violation', {
      record,
      path,
      message: `${record.subject} breaks its OCF schema: ${shown.join('; ')}${hidden > 0 ? `; and ${hidden} more` : ''}`,
      // Nothing else tells where an object without an id is.
      details: { path, issues, ...(record.id === '' ? { position: record.position } : {}) },
    });
  }
}

function isKnownObjectType(value: unknown): value is keyof typeof OCF_OBJECT_SCHEMA_PATHS {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(OCF_OBJECT_SCHEMA_PATHS, value);
}

/**
 * Reads every entry of the input, reports the bad ones and returns the rest, invalid fields included.
 *
 * The records come in date order, definitions first, then by type, id and content. The input may have any order, so
 * everything that follows from the order of the records has to follow from the data.
 */
export function readRecords(input: OcfBookInput, report: Reporter): { records: BookRecord[]; objects: number } {
  const entries = collectEntries(input, report);
  const unreadable: Array<{ position: number; reason: string; text: string }> = [];
  const read: Array<{ record: Omit<BookRecord, 'subject'>; issues: SchemaIssues | undefined }> = [];
  entries.forEach((entry, position) => {
    const copy = plainCopy(entry);
    const source = 'value' in copy && isRecord(copy.value) ? copy.value : undefined;
    const declaredType = source?.object_type;
    if (source === undefined || !isKnownObjectType(declaredType)) {
      const reason =
        'failure' in copy
          ? copy.failure
          : source === undefined
            ? 'it is not a JSON object'
            : `its object_type ${JSON.stringify(declaredType)} is not an OCF object type`;
      unreadable.push({ position, reason, text: 'text' in copy ? copy.text : '' });
      return;
    }
    const type = normalizeObjectType(declaredType);
    const parsed = getOcfSchema(declaredType).safeParse(source);
    const record = {
      position,
      type,
      id: textOf(source, 'id') ?? '',
      date: parseDate(source.date),
      data: normalize(type, source),
      source,
      isValid: parsed.success,
    };
    read.push({ record, issues: parsed.success ? undefined : groupIssues(parsed.error.issues) });
  });

  unreadable.sort((a, b) => compareText(a.reason, b.reason) || compareText(a.text, b.text));
  for (const { position, reason } of unreadable) {
    report.add('unreadable_object', {
      subject: 'ENTRY',
      message: `Entry ${position} cannot be read as an OCF object: ${reason}`,
      details: { position },
    });
  }

  // Only needed for copies of one object.
  const texts = new Map<JsonObject, string>();
  const contentOf = ({ source }: { source: JsonObject }): string => {
    const known = texts.get(source);
    if (known !== undefined) return known;
    const copy = plainCopy(source);
    const text = 'text' in copy ? copy.text : '';
    texts.set(source, text);
    return text;
  };
  read.sort(
    ({ record: a }, { record: b }) =>
      compareText(a.date ?? '', b.date ?? '') ||
      compareText(a.type, b.type) ||
      compareText(a.id, b.id) ||
      compareText(contentOf(a), contentOf(b))
  );
  const nameless = new Map<string, number>();
  const records = read.map(({ record, issues }): BookRecord => {
    const { type, id } = record;
    const number = (nameless.get(type) ?? 0) + (id === '' ? 1 : 0);
    nameless.set(type, number);
    const named = { ...record, subject: `${type}:${id === '' ? `#${number}` : id}` };
    if (issues !== undefined) reportSchemaIssues(named, issues, report);
    return named;
  });
  return { records, objects: entries.length };
}
