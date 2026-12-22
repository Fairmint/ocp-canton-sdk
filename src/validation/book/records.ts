import { getOcfSchema, OCF_OBJECT_SCHEMA_PATHS } from '../../utils/ocfZodSchemas';
import { normalizeObjectType } from '../../utils/planSecurityAliases';
import { ZERO_UUID } from '../../utils/zeroUuidNormalization';
import { parseDate } from './dates';
import type { Reporter } from './report';
import type { OcfBookInput, OcfBookManifest } from './types';
import { parseUnits, type Units } from './units';

type JsonObject = Readonly<Record<string, unknown>>;

/** One readable OCF object of the book. Its fields are unchecked: read them through the helpers below. */
export interface BookRecord {
  /** Place in the input, which orders records of one date. */
  readonly position: number;
  /** `object_type` with the `TX_PLAN_SECURITY_*` aliases resolved to `TX_EQUITY_COMPENSATION_*`. */
  readonly type: string;
  /** The object id, or `''` when it is absent. */
  readonly id: string;
  /** Stable name of the record in violations: its type and id, or its position when it has no id. */
  readonly subject: string;
  /** `undefined` for definitions and for a date that is not one. */
  readonly date: string | undefined;
  /** A plain copy of the source with deprecated spellings and database placeholders resolved. */
  readonly data: JsonObject;
}

export function isJsonObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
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
  return Array.isArray(value) ? value.filter(isJsonObject) : [];
}

export function objectOf(data: JsonObject, field: string): JsonObject | undefined {
  const value = data[field];
  return isJsonObject(value) ? value : undefined;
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
    } else if (isJsonObject(value)) {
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
  const collect = (value: unknown, name: string): void => {
    try {
      if (!isIterable(value)) throw new TypeError('it is not a list');
      for (const entry of value) entries.push(entry);
    } catch (error) {
      report.add('unreadable_object', {
        subject: name,
        message: `The ${name} cannot be read as a list of OCF objects: ${errorText(error)}`,
      });
    }
  };

  if (!isJsonObject(input) || isIterable(input)) {
    collect(input, 'input');
    return entries;
  }
  if (input.issuer !== undefined && input.issuer !== null) entries.push(input.issuer);
  for (const list of MANIFEST_LISTS) {
    if (input[list] !== undefined) collect(input[list], list);
  }
  return entries;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown failure';
}

/**
 * Copies an entry through JSON, so that getters, proxies, cycles and class instances meet the validator once, here, and
 * the rules read only plain data.
 */
function plainCopy(entry: unknown): { value: unknown } | { failure: string } {
  try {
    const text = JSON.stringify(entry) as string | undefined;
    return text === undefined ? { failure: 'it is not JSON data' } : { value: JSON.parse(text) };
  } catch (error) {
    return { failure: errorText(error) };
  }
}

/** Optional references that databases fill with the all-zero UUID when nothing is referenced. */
const PLACEHOLDER_REFERENCES = ['balance_security_id', 'stock_plan_id', 'vesting_terms_id'] as const;

/** Resolves deprecated spellings, so every rule reads one form. The schema check has already seen the original. */
function normalize(type: string, source: JsonObject): JsonObject {
  const data: Record<string, unknown> = { ...source };
  const move = (from: string, to: string, convert: (value: unknown) => unknown = (value) => value): void => {
    if (data[to] === undefined && data[from] !== undefined) data[to] = convert(data[from]);
    delete data[from];
  };

  if (type.startsWith('TX_')) {
    for (const field of PLACEHOLDER_REFERENCES) if (data[field] === ZERO_UUID) delete data[field];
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

function checkSchema(declaredType: string, record: BookRecord, source: JsonObject, report: Reporter): void {
  const result = getOcfSchema(declaredType).safeParse(source);
  if (result.success) return;
  const issues = result.error.issues.map(({ path, message }) => ({ path: path.map(String).join('.'), message }));
  const shown = issues.slice(0, MAX_ISSUES_IN_MESSAGE).map(({ message }) => message);
  const hidden = issues.length - shown.length;
  report.add('schema_violation', {
    record,
    message: `${record.subject} breaks its OCF schema: ${shown.join('; ')}${hidden > 0 ? `; and ${hidden} more` : ''}`,
    details: { issues },
  });
}

function isKnownObjectType(value: unknown): value is keyof typeof OCF_OBJECT_SCHEMA_PATHS {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(OCF_OBJECT_SCHEMA_PATHS, value);
}

/** Reads every entry of the input, reports the bad ones and returns the rest, invalid fields included. */
export function readRecords(input: OcfBookInput, report: Reporter): { records: BookRecord[]; objects: number } {
  const entries = collectEntries(input, report);
  const records: BookRecord[] = [];
  entries.forEach((entry, position) => {
    const copy = plainCopy(entry);
    const source = 'value' in copy && isJsonObject(copy.value) ? copy.value : undefined;
    const declaredType = source?.object_type;
    if (source === undefined || !isKnownObjectType(declaredType)) {
      const reason =
        'failure' in copy
          ? copy.failure
          : source === undefined
            ? 'it is not a JSON object'
            : `its object_type ${JSON.stringify(declaredType)} is not an OCF object type`;
      report.add('unreadable_object', {
        subject: `#${position}`,
        message: `Entry ${position} cannot be read as an OCF object: ${reason}`,
        details: { position },
      });
      return;
    }
    const type = normalizeObjectType(declaredType);
    const id = textOf(source, 'id') ?? '';
    const record: BookRecord = {
      position,
      type,
      id,
      subject: `${type}:${id === '' ? `#${position}` : id}`,
      date: parseDate(source.date),
      data: normalize(type, source),
    };
    checkSchema(declaredType, record, source, report);
    records.push(record);
  });
  return { records, objects: entries.length };
}
