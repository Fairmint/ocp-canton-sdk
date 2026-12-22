/**
 * What an OCF record points at, as `CapTable_Update` reads it (a port of `Fairmint.OpenCapTable.References`): the
 * references the ledger checks when a record is written, and the securities a stock record is on, consumed or names as
 * its outputs. References the ledger only stores (a document's related objects, a financing's issuances, legends, ...)
 * are not listed.
 */

import type { OcfEntityType } from '../functions/OpenCapTable/capTable/entityTypes';
import type { OcfStockIssuance } from '../types/native';
import type { UpdateOperation } from '../types/register';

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

/** Records on a security that leave it outstanding, and that a lot without a state may still take. */
export const NON_CONSUMING_TYPES: ReadonlySet<OcfEntityType> = new Set<OcfEntityType>([
  'stockAcceptance',
  'vestingStart',
  'vestingEvent',
  'vestingAcceleration',
]);

const STOCK_CLASS_TYPES: ReadonlySet<OcfEntityType> = new Set<OcfEntityType>([
  'stockIssuance',
  'equityCompensationIssuance',
  'stockClassAuthorizedSharesAdjustment',
  'stockClassConversionRatioAdjustment',
  'stockClassSplit',
]);

const INSTRUMENT_EVENT = /^(convertible|warrant|equityCompensation)(?!Issuance$)/;

/** A record named by its entity kind and object ID. */
export interface RecordName {
  entityType: OcfEntityType;
  objectId: string;
}

/** The references of one record that the ledger checks. */
export interface RecordReferences {
  records: RecordName[];
  /** Securities whose issuance must exist */
  securities: string[];
}

function text(data: Record<string, unknown>, field: string): string[] {
  const value = data[field];
  return typeof value === 'string' ? [value] : [];
}

function texts(data: Record<string, unknown>, field: string): string[] {
  const value = data[field];
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function fieldsOf(data: object): Record<string, unknown> {
  return data as Record<string, unknown>;
}

/** The records and securities a record names that must exist when it is written. */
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
  if (entityType === 'stockPlanPoolAdjustment' || entityType === 'stockPlanReturnToPool') {
    name('stockPlan', text(data, 'stock_plan_id'));
  }
  if (entityType === 'issuerAuthorizedSharesAdjustment') name('issuer', text(data, 'issuer_id'));
  if (entityType === 'stockReissuance') name('stockClassSplit', text(data, 'split_transaction_id'));
  const securities = INSTRUMENT_EVENT.test(entityType)
    ? [...text(data, 'security_id'), ...texts(data, 'resulting_security_ids'), ...text(data, 'balance_security_id')]
    : [];
  return { records, securities: [...new Set(securities)] };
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

/** Whether a stock event may name another instrument's security among its results, without writing it. */
export function namesAnyInstrument(entityType: OcfEntityType): boolean {
  return entityType === 'stockConversion' || entityType === 'stockReissuance';
}

/** A record's entity kind and native data. */
export interface NamedRecord {
  entityType: OcfEntityType;
  data: object;
}

/** The records an operation creates, in the order the ledger writes them. */
export function createdRecords(operation: UpdateOperation): NamedRecord[] {
  const issuances = (list: readonly OcfStockIssuance[], balance?: OcfStockIssuance | null): NamedRecord[] =>
    [...list, ...(balance === undefined || balance === null ? [] : [balance])].map((data) => ({
      entityType: 'stockIssuance',
      data,
    }));
  switch (operation.kind) {
    case 'record':
      return [{ entityType: operation.type, data: operation.data }];
    case 'stockTransfer':
      return [
        { entityType: 'stockTransfer', data: operation.transfer },
        ...issuances(operation.resulting, operation.balance),
      ];
    case 'stockCancellation':
      return [{ entityType: 'stockCancellation', data: operation.cancellation }, ...issuances([], operation.balance)];
    case 'stockRepurchase':
      return [{ entityType: 'stockRepurchase', data: operation.repurchase }, ...issuances([], operation.balance)];
    case 'stockConversion':
      return [
        { entityType: 'stockConversion', data: operation.conversion },
        ...issuances(operation.resulting, operation.balance),
      ];
    case 'stockReissuance':
      return [{ entityType: 'stockReissuance', data: operation.reissuance }, ...issuances(operation.resulting)];
    case 'stockConsolidation':
      return [
        { entityType: 'stockConsolidation', data: operation.consolidation },
        ...issuances([operation.resultingIssuance]),
      ];
    case 'vestingSnapshot':
    case 'preSplitShard':
    case 'edit':
    case 'delete':
    case 'setState':
    case 'endState':
    case 'splitUnitsIssuance':
    case 'splitUnitsEvent':
    case 'splitUnitsHold':
    case 'splitUnitsState':
    case 'freezeClass':
    case 'unfreezeClass':
    case 'withdrawSplit':
    default:
      return [];
  }
}
