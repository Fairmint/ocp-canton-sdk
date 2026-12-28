/**
 * What an OCF record points at, as `CapTable_Update` reads it (a port of `Fairmint.OpenCapTable.References`): the
 * references the ledger checks when a record is written, what it does to the securities it names, and the securities a
 * stock event ends and names as its outputs. The IDs in a capitalization definition, which the ledger only stores, are
 * not listed.
 */

import { ENTITY_REGISTRY } from '../functions/OpenCapTable/capTable/batchTypes';
import { mapOcfObjectTypeToEntityType, type OcfEntityType } from '../functions/OpenCapTable/capTable/entityTypes';
import type { OcfObjectKey, UpdateOperation } from '../types/register';
import { normalizeObjectType } from '../utils/planSecurityAliases';
import { isRecord } from '../utils/typeConversions';
import { ZERO_UUID } from '../utils/zeroUuidNormalization';

/** The issuance kinds, of every instrument, whose `security_id` names a security. */
export const ISSUANCE_TYPES: ReadonlySet<OcfEntityType> = new Set<OcfEntityType>([
  'stockIssuance',
  'warrantIssuance',
  'convertibleIssuance',
  'equityCompensationIssuance',
]);

/** The stock events that end the securities they are on. */
const CONSUMING_TYPES: ReadonlySet<OcfEntityType> = new Set<OcfEntityType>([
  'stockTransfer',
  'stockCancellation',
  'stockRepurchase',
  'stockRetraction',
  'stockConversion',
  'stockReissuance',
  'stockConsolidation',
]);

const STOCK_CLASS_TYPES: ReadonlySet<OcfEntityType> = new Set<OcfEntityType>([
  'stockIssuance',
  'equityCompensationIssuance',
  'stockClassAuthorizedSharesAdjustment',
  'stockClassConversionRatioAdjustment',
  'stockClassSplit',
  'valuation',
]);

/** A record named by its entity kind and object ID. */
export interface RecordName {
  entityType: OcfEntityType;
  objectId: string;
}

/** The references of one record that the ledger checks. */
export interface RecordReferences {
  records: RecordName[];
  /** The object IDs of a financing's issuances: OCF names no type, so an issuance of any instrument has each */
  issuanceIds: string[];
  /** The security whose issuance must have the conversion or exercise trigger the record names, or `null` */
  triggerOf: string | null;
  /** The security whose vesting terms must have the condition the record names, or `null` */
  vestingConditionOf: string | null;
}

/** Whether a value names something: the all-zero UUID and an empty text stand for no reference. */
function isName(value: unknown): value is string {
  return typeof value === 'string' && value !== '' && value !== ZERO_UUID;
}

function text(data: Record<string, unknown>, field: string): string[] {
  const value = data[field];
  return isName(value) ? [value] : [];
}

function texts(data: Record<string, unknown>, field: string): string[] {
  const value = data[field];
  return Array.isArray(value) ? value.filter(isName) : [];
}

/** The classes that the conversion rights of a class, a warrant or a convertible convert into. */
function conversionTargets(data: Record<string, unknown>): string[] {
  const items = (field: string): unknown[] => (Array.isArray(data[field]) ? data[field] : []);
  const rights = [
    ...items('conversion_rights'),
    ...[...items('conversion_triggers'), ...items('exercise_triggers')].map((trigger) =>
      isRecord(trigger) ? trigger.conversion_right : undefined
    ),
  ];
  return rights.flatMap((right) => (isRecord(right) ? text(right, 'converts_to_stock_class_id') : []));
}

function fieldsOf(data: object): Record<string, unknown> {
  return data as Record<string, unknown>;
}

/** What a record names that must exist when it is written, but for the securities it is on ({@link usesOf}). */
export function referencesOf(entityType: OcfEntityType, record: object): RecordReferences {
  const data = fieldsOf(record);
  const records: RecordName[] = [];
  const name = (type: OcfEntityType, ids: readonly string[]): void => {
    for (const objectId of ids) records.push({ entityType: type, objectId });
  };
  if (
    ISSUANCE_TYPES.has(entityType) ||
    entityType === 'stakeholderRelationshipChangeEvent' ||
    entityType === 'stakeholderStatusChangeEvent'
  ) {
    name('stakeholder', text(data, 'stakeholder_id'));
  }
  if (STOCK_CLASS_TYPES.has(entityType)) name('stockClass', text(data, 'stock_class_id'));
  if (entityType === 'stockPlan') name('stockClass', texts(data, 'stock_class_ids'));
  if (ISSUANCE_TYPES.has(entityType) && entityType !== 'convertibleIssuance') {
    name('vestingTerms', text(data, 'vesting_terms_id'));
  }
  if (entityType === 'stockClass' || entityType === 'warrantIssuance' || entityType === 'convertibleIssuance') {
    name('stockClass', conversionTargets(data));
  }
  if (entityType === 'stockIssuance') name('stockLegendTemplate', texts(data, 'stock_legend_ids'));
  if (
    entityType === 'stockIssuance' ||
    entityType === 'equityCompensationIssuance' ||
    entityType === 'stockPlanPoolAdjustment' ||
    entityType === 'stockPlanReturnToPool'
  ) {
    name('stockPlan', text(data, 'stock_plan_id'));
  }
  if (entityType === 'issuerAuthorizedSharesAdjustment') name('issuer', text(data, 'issuer_id'));
  if (entityType === 'stockReissuance') name('stockClassSplit', text(data, 'split_transaction_id'));
  if (entityType === 'document' && Array.isArray(data.related_objects)) {
    for (const reference of data.related_objects as unknown[]) {
      if (!isRecord(reference) || typeof reference.object_type !== 'string') continue;
      const type = mapOcfObjectTypeToEntityType(normalizeObjectType(reference.object_type));
      if (type !== null) name(type, text(reference, 'object_id'));
    }
  }
  const issuanceIds = entityType === 'financing' ? texts(data, 'issuance_ids') : [];
  const triggers = entityType === 'convertibleConversion' || entityType === 'warrantExercise';
  const conditions = entityType === 'vestingStart' || entityType === 'vestingEvent';
  const on = text(data, 'security_id')[0] ?? null;
  return { records, issuanceIds, triggerOf: triggers ? on : null, vestingConditionOf: conditions ? on : null };
}

/** The key of a record. */
export function objectKeyOf(entityType: OcfEntityType, objectId: string): OcfObjectKey {
  return { objectType: ENTITY_REGISTRY[entityType].objectType, objectId };
}

/**
 * What a record does to a security it names (`UseKind`): it ends it, creates it (a transfer's result, or an event's
 * balance), acts on it on a date that may not be after its end, results in it without writing it, or only names it.
 */
export type UseKind = 'ends' | 'creates' | 'acts' | 'results' | 'names';

/** One use a record makes of a security. */
export interface SecurityUse {
  securityId: string;
  kind: UseKind;
}

const INSTRUMENT_EVENT =
  /^(convertible|warrant|equityCompensation|stock(?=Acceptance))(Acceptance|Cancellation|Conversion|Exercise|Release|Repricing|Retraction|Transfer)$/;

/**
 * What a record does to the securities it names (`usesOf`). The lots that a stock event ends and writes are its
 * operation's; {@link stockEventUses} gives the rest.
 *
 * A transfer, a retraction and a conversion end the security, and so does a cancellation that names a balance. An
 * exercise, a release, a repricing and a cancellation without a balance leave it outstanding.
 */
export function usesOf(entityType: OcfEntityType, record: object): SecurityUse[] {
  const data = fieldsOf(record);
  const uses = (kind: UseKind, ids: readonly string[]): SecurityUse[] =>
    [...new Set(ids)].map((securityId) => ({ securityId, kind }));
  const on = text(data, 'security_id');
  if (
    entityType === 'vestingStart' ||
    entityType === 'vestingEvent' ||
    entityType === 'vestingAcceleration' ||
    entityType === 'stockPlanReturnToPool'
  ) {
    return uses('names', on);
  }
  const event = INSTRUMENT_EVENT.exec(entityType)?.[2];
  if (event === undefined) return [];
  const balance = text(data, 'balance_security_id');
  const results = texts(data, 'resulting_security_ids');
  switch (event) {
    case 'Acceptance':
      return uses('names', on);
    case 'Retraction':
      return uses('ends', on);
    case 'Cancellation':
      return [...uses(balance.length === 0 ? 'acts' : 'ends', on), ...uses('creates', balance)];
    case 'Transfer':
      return [
        ...uses('ends', on),
        ...uses(
          'creates',
          results.filter((id) => !balance.includes(id))
        ),
        ...uses('creates', balance),
      ];
    case 'Conversion':
      return [...uses('ends', on), ...uses('results', results), ...uses('creates', balance)];
    default:
      return [...uses('acts', on), ...uses('results', results)];
  }
}

/** The balance an event on a convertible, warrant or equity compensation security names, with the security it is on. */
export function nonStockBalanceOf(
  entityType: OcfEntityType,
  record: object
): { source: string; balance: string } | null {
  if (!INSTRUMENT_EVENT.test(entityType)) return null;
  const [source] = text(fieldsOf(record), 'security_id');
  const [balance] = text(fieldsOf(record), 'balance_security_id');
  return source === undefined || balance === undefined ? null : { source, balance };
}

/** The stock securities a record ended. */
export function consumedSecurities(entityType: OcfEntityType, record: object): string[] {
  if (!CONSUMING_TYPES.has(entityType)) return [];
  const data = fieldsOf(record);
  return entityType === 'stockConsolidation' ? texts(data, 'security_ids') : text(data, 'security_id');
}

const RESULTING_TYPES: ReadonlySet<OcfEntityType> = new Set(['stockTransfer', 'stockConversion', 'stockReissuance']);
const BALANCE_TYPES: ReadonlySet<OcfEntityType> = new Set([
  'stockTransfer',
  'stockCancellation',
  'stockRepurchase',
  'stockConversion',
]);

/** The securities a stock event names as its results, in its order; a repeated one is listed once. */
export function resultingSecurities(entityType: OcfEntityType, record: object): string[] {
  const data = fieldsOf(record);
  if (entityType === 'stockConsolidation') return text(data, 'resulting_security_id');
  return RESULTING_TYPES.has(entityType) ? [...new Set(texts(data, 'resulting_security_ids'))] : [];
}

/** The balance security a stock event names, written or not. */
export function namedBalance(entityType: OcfEntityType, record: object): string | null {
  return BALANCE_TYPES.has(entityType) ? (text(fieldsOf(record), 'balance_security_id')[0] ?? null) : null;
}

/** The securities a stock event names as its outputs: its results, then its balance. */
export function outputSecurities(entityType: OcfEntityType, record: object): string[] {
  const balance = namedBalance(entityType, record);
  return [...new Set([...resultingSecurities(entityType, record), ...(balance === null ? [] : [balance])])];
}

/**
 * Whether a stock event may name a result that it does not write: another event's lot or, for a conversion or a
 * reissuance, another instrument's security.
 */
export function sharesResults(entityType: OcfEntityType): boolean {
  return RESULTING_TYPES.has(entityType);
}

/** The securities a stock event names without having written them: `wrote` lists those it wrote. */
export function stockEventUses(entityType: OcfEntityType, record: object, wrote: readonly string[]): SecurityUse[] {
  const written = new Set(wrote);
  const results = new Set(resultingSecurities(entityType, record));
  return outputSecurities(entityType, record)
    .filter((securityId) => !written.has(securityId))
    .map((securityId) => ({ securityId, kind: results.has(securityId) ? 'results' : 'names' }));
}

/** A record's entity kind and native data. */
export interface NamedRecord {
  entityType: OcfEntityType;
  data: object;
}

/** The records an operation creates, in the order the ledger writes them: a stock event's outputs after it. */
export function createdRecords(operation: UpdateOperation): NamedRecord[] {
  if (operation.kind !== 'create') return [];
  return [
    { entityType: operation.type, data: operation.data },
    ...(operation.outputs ?? []).map((data): NamedRecord => ({ entityType: 'stockIssuance', data })),
  ];
}
