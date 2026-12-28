/**
 * The existing contracts one write must be given (`Fairmint.OpenCapTable.Book.BookInputs`), read off a book's key
 * index from what the write's operations name.
 *
 * Operations name everything by OCF ID, so the ledger reads only the contracts the write gives it: the lots and other
 * securities its records are on or name, the splits of the classes it touches, the records its references point at and
 * the shards covering each ID it claims or releases. What an operation of the same update creates needs no input, and
 * what neither holds is listed ({@link ResolvedInputs.missing}).
 *
 * Source: https://github.com/Fairmint/open-captable-protocol-daml/blob/main/OpenCapTable-v36/daml/Fairmint/OpenCapTable/Book.daml
 */

import { OcpErrorCodes } from '../errors/codes';
import { OcpValidationError } from '../errors/OcpValidationError';
import {
  OCF_OBJECT_TYPE_TO_ENTITY_TYPE,
  type OcfEntityType,
  type OcfReadableObjectType,
} from '../functions/OpenCapTable/capTable/entityTypes';
import type { OcfStockIssuance } from '../types/native';
import type {
  BookInputs,
  IdNamespace,
  LotCorrection,
  OcfObjectKey,
  PlaceHoldLot,
  RegisterLot,
  RegisterRecord,
  SettleBuyer,
  SettleLot,
  UpdateOperation,
} from '../types/register';
import { ocfDeepEqual } from '../utils/ocfComparison';
import { claimHash, isDerivedForm, objectClaimId } from './ids';
import {
  consumedSecurities,
  createdRecords,
  ISSUANCE_TYPES,
  namedBalance,
  nonStockBalanceOf,
  objectKeyOf,
  outputSecurities,
  referencesOf,
  sharesResults,
  stockEventUses,
  usesOf,
  type NamedRecord,
  type SecurityUse,
} from './references';
import type { RegisterIndex } from './registerIndex';

/** What a write needs and neither the book nor the write holds. */
export interface MissingInput {
  kind: 'record' | 'security' | 'stockClass' | 'shard';
  /** The operation that needs it, by place */
  operationIndex: number;
  /** The object, security or stock class ID, the shard's prefix, or the claim a shard should cover */
  id: string;
  /** For a record, its entity kind */
  entityType?: OcfEntityType;
}

/** The inputs of a write, and what it needs that nothing holds: the ledger would refuse the write. */
export interface ResolvedInputs {
  inputs: BookInputs;
  missing: MissingInput[];
}

/** One line naming a missing input. */
export function describeMissingInput(missing: MissingInput): string {
  const what = {
    record: `${missing.entityType ?? 'record'} ${missing.id}`,
    security: `an issuance of security ${missing.id}`,
    stockClass: `stock class ${missing.id}`,
    shard: `a shard covering ${missing.id}`,
  }[missing.kind];
  return `operation ${missing.operationIndex} needs ${what}`;
}

/** The entity kind of a record named by its key. */
export function entityTypeOf(key: OcfObjectKey): OcfEntityType {
  return OCF_OBJECT_TYPE_TO_ENTITY_TYPE[key.objectType as OcfReadableObjectType];
}

/** The native data of a record that the index holds. */
export function recordData(record: RegisterRecord): object {
  if (record.data === null) {
    throw new OcpValidationError('index', `The index holds no data of ${record.entityType} ${record.objectId}`, {
      code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
      expectedType: 'an index read with record payloads',
    });
  }
  return record.data;
}

const idOf = (data: object): string => {
  const { id } = data as { id?: unknown };
  return typeof id === 'string' ? id : '';
};

class InputCollector {
  private readonly lots = new Set<string>();
  private readonly nonStock = new Set<string>();
  private readonly classSplits = new Set<string>();
  private readonly shards = new Set<string>();
  private readonly records = new Map<string, BookInputs['records'][number]>();
  private readonly missing: MissingInput[] = [];
  private readonly missingKeys = new Set<string>();
  private readonly createdKeys = new Set<string>();
  /** The issuances the update writes, by their security; by an edit that renames one too */
  private readonly createdSecurities = new Map<string, object>();
  /** The records the update deletes, by entity kind and object ID */
  private readonly deleted = new Set<string>();
  /** The events whose totals or balance holder are given already, so that one with many outputs stays cheap */
  private readonly checked = new Set<string>();
  operationIndex = 0;

  constructor(
    private readonly index: RegisterIndex,
    operations: readonly UpdateOperation[] = []
  ) {
    for (const operation of operations) {
      if (operation.kind === 'delete') this.deleted.add(`${operation.type}:${operation.objectId}`);
      const written: NamedRecord[] =
        operation.kind === 'edit' ? [{ entityType: operation.type, data: operation.data }] : createdRecords(operation);
      for (const { entityType, data } of written) {
        if (operation.kind === 'create') this.createdKeys.add(`${entityType}:${idOf(data)}`);
        if (ISSUANCE_TYPES.has(entityType)) {
          this.createdSecurities.set((data as OcfStockIssuance).security_id, data);
        }
      }
    }
  }

  result(): ResolvedInputs {
    return {
      inputs: {
        lots: [...this.lots],
        nonStock: [...this.nonStock],
        classSplits: [...this.classSplits],
        shards: [...this.shards],
        records: [...this.records.values()],
      },
      missing: this.missing,
    };
  }

  private miss(kind: MissingInput['kind'], id: string, entityType?: OcfEntityType): void {
    const key = `${kind}:${entityType ?? ''}:${id}`;
    if (this.missingKeys.has(key)) return;
    this.missingKeys.add(key);
    this.missing.push({
      kind,
      operationIndex: this.operationIndex,
      id,
      ...(entityType !== undefined ? { entityType } : {}),
    });
  }

  private give(record: RegisterRecord): void {
    this.records.set(record.contractId, { entityType: record.entityType, contractId: record.contractId });
  }

  /** Give a record the write needs, unless the update creates it. */
  private record(entityType: OcfEntityType, id: string): RegisterRecord | null {
    // The record of a kind that is not a literal is one of the union of records.
    const record = this.index.record(entityType, id) as RegisterRecord | null;
    if (record !== null) this.give(record);
    else if (!this.createdKeys.has(`${entityType}:${id}`)) this.miss('record', id, entityType);
    return record;
  }

  private issuance(securityId: string): void {
    const issuance = this.index.issuanceOf(securityId);
    if (issuance !== null) this.give(issuance);
    else if (!this.createdSecurities.has(securityId)) this.miss('security', securityId);
  }

  /** Give the issuance with an object ID, of whichever instrument has one the update leaves in the book. */
  private anyIssuance(id: string): void {
    const types = [...ISSUANCE_TYPES];
    if (types.some((type) => this.createdKeys.has(`${type}:${id}`))) return;
    const found = types.find((type) => !this.deleted.has(`${type}:${id}`) && this.index.record(type, id) !== null);
    if (found === undefined) this.miss('record', id);
    else this.record(found, id);
  }

  shard(namespace: IdNamespace, id: string): void {
    const shard = this.index.shardFor(claimHash(namespace, id));
    if (shard === null) this.miss('shard', `${namespace} ${id}`);
    else this.shards.add(shard.contractId);
  }

  /** The shard a split names by its exact prefix. */
  shardAt(prefix: string): void {
    const shard = this.index.shardAt(prefix);
    if (shard === null) this.miss('shard', prefix);
    else this.shards.add(shard.contractId);
  }

  private splitsOf(stockClassId: string): void {
    const splits = this.index.classSplitsOf(stockClassId);
    if (splits !== null) this.classSplits.add(splits.contractId);
    else if (!this.createdKeys.has(`stockClass:${stockClassId}`)) this.miss('stockClass', stockClassId);
  }

  /** Give the contract of a security, of any instrument. */
  private security(securityId: string): void {
    const lot = this.index.lotOf(securityId);
    const other = this.index.nonStockOf(securityId);
    if (lot !== null) this.lots.add(lot.contractId);
    if (other !== null) this.nonStock.add(other.contractId);
    if (lot === null && other === null && !this.createdSecurities.has(securityId)) this.miss('security', securityId);
  }

  /** Give a lot whose quantity the write reads, with its class's splits. */
  lot(securityId: string): RegisterLot | null {
    this.security(securityId);
    const lot = this.index.lotOf(securityId);
    if (lot !== null) this.splitsOf(lot.lot.stock_class_id);
    return lot;
  }

  private references(entityType: OcfEntityType, data: object, old?: object): void {
    const made = old === undefined ? null : referencesOf(entityType, old);
    const { records, issuanceIds, triggerOf, vestingConditionOf } = referencesOf(entityType, data);
    for (const { entityType: type, objectId } of records) {
      if (made?.records.some((known) => known.entityType === type && known.objectId === objectId) === true) continue;
      this.record(type, objectId);
    }
    const namedBefore = new Set(made?.issuanceIds);
    for (const id of issuanceIds) if (!namedBefore.has(id)) this.anyIssuance(id);
    if (triggerOf !== null) this.issuance(triggerOf);
    const condition = (record: object | undefined): unknown =>
      (record as { vesting_condition_id?: unknown } | undefined)?.vesting_condition_id;
    if (vestingConditionOf === null) return;
    // As with the records above, the ledger checks what an edit newly names.
    if (made?.vestingConditionOf === vestingConditionOf && condition(old) === condition(data)) return;
    this.vestingTermsOf(vestingConditionOf);
  }

  /** Give the issuance of a security and its vesting terms, whose conditions a vesting start or event names. */
  private vestingTermsOf(securityId: string): void {
    this.issuance(securityId);
    const issuance = this.index.issuanceOf(securityId);
    const data = this.createdSecurities.get(securityId) ?? (issuance === null ? null : recordData(issuance));
    if (data === null) return;
    for (const { entityType, objectId } of referencesOf('stockIssuance', data).records) {
      if (entityType === 'vestingTerms') this.record(entityType, objectId);
    }
  }

  /** The shards of the IDs a record claims, or gives up. */
  private claims(entityType: OcfEntityType, data: object): void {
    const { cap_table_id: capTableId } = this.index.context;
    if (!isDerivedForm(capTableId, idOf(data))) {
      this.shard('object', objectClaimId(objectKeyOf(entityType, idOf(data))));
    }
    if (ISSUANCE_TYPES.has(entityType)) this.securityClaim((data as OcfStockIssuance).security_id);
  }

  private securityClaim(securityId: string): void {
    if (!isDerivedForm(this.index.context.cap_table_id, securityId)) this.shard('security', securityId);
  }

  create(event: NamedRecord, outputs: readonly NamedRecord[]): void {
    for (const { entityType, data } of [event, ...outputs]) {
      this.claims(entityType, data);
      this.references(entityType, data);
      if (entityType === 'stockIssuance' || entityType === 'stockClassSplit') {
        this.splitsOf((data as OcfStockIssuance).stock_class_id);
      }
    }
    const { entityType, data } = event;
    const wrote = outputs.map((output) => (output.data as OcfStockIssuance).security_id);
    const others = stockEventUses(entityType, data, wrote);
    if (entityType === 'stockTransfer') for (const { securityId } of others) this.transferResult(securityId);
    for (const { securityId } of [...usesOf(entityType, data), ...others]) {
      // An acceleration on a stock lot reads its quantity; the other records on one only name it.
      if (entityType === 'vestingAcceleration') this.lot(securityId);
      else this.security(securityId);
    }
    for (const securityId of consumedSecurities(entityType, data)) this.lot(securityId);
  }

  edit(entityType: OcfEntityType, next: object): void {
    const record = this.record(entityType, idOf(next));
    if (record === null) return;
    const old = recordData(record);
    this.references(entityType, next, old);
    const same = (...fields: string[]): boolean =>
      fields.every((field) =>
        ocfDeepEqual(
          { [field]: (old as Record<string, unknown>)[field] },
          { [field]: (next as Record<string, unknown>)[field] }
        )
      );
    const [before, after] = [usesOf(entityType, old), usesOf(entityType, next)];
    const usesDiffer = JSON.stringify(before) !== JSON.stringify(after);
    // The ledger keeps the dates of what ends a security and of what acts on it
    const isDated = after.some(({ kind }) => kind === 'ends' || kind === 'acts');
    if (usesDiffer || (isDated && !same('date'))) {
      for (const { securityId } of [...before, ...after]) this.security(securityId);
    }
    if (usesDiffer) this.leaveResults(before);
    if (ISSUANCE_TYPES.has(entityType)) {
      this.editIssuance(entityType, old as OcfStockIssuance, next as OcfStockIssuance, same);
    } else if (entityType === 'stockClassSplit') {
      this.splitsOf((old as { stock_class_id: string }).stock_class_id);
    } else if (entityType === 'vestingAcceleration') {
      if (!same('date', 'quantity')) for (const { securityId } of after) this.security(securityId);
    } else if (consumedSecurities(entityType, old).length > 0) {
      if (!same('quantity', 'quantity_converted', 'split_transaction_id')) this.eventTotals(record);
    }
  }

  private editIssuance(
    entityType: OcfEntityType,
    old: OcfStockIssuance,
    next: OcfStockIssuance,
    same: (...fields: string[]) => boolean
  ): void {
    if (entityType !== 'stockIssuance') {
      if (same('security_id', 'stakeholder_id')) return;
      this.security(old.security_id);
      if (!same('security_id')) {
        this.securityClaim(old.security_id);
        this.securityClaim(next.security_id);
      }
      this.balanceHolders(old.security_id);
      return;
    }
    const sameTerms = same('quantity', 'stock_class_id', 'date', 'vestings', 'vesting_terms_id');
    if (sameTerms && same('stakeholder_id')) return;
    this.security(old.security_id);
    if (!sameTerms) {
      this.splitsOf(old.stock_class_id);
      this.splitsOf(next.stock_class_id);
    }
    if (same('quantity', 'stakeholder_id', 'stock_class_id', 'date')) return;
    const lot = this.index.lotOf(old.security_id)?.lot;
    for (const event of [lot?.written_by, lot?.ended?.ended_by]) this.eventTotalsOf(event);
    this.transfersInto(old.security_id);
  }

  private recordAt(event: OcfObjectKey | null | undefined): RegisterRecord | null {
    if (event === null || event === undefined) return null;
    const entityType = entityTypeOf(event);
    if (this.deleted.has(`${entityType}:${event.objectId}`)) return null;
    return this.index.record(entityType, event.objectId) as RegisterRecord | null;
  }

  private eventTotalsOf(event: OcfObjectKey | null | undefined): void {
    const record = this.recordAt(event);
    if (record !== null) this.eventTotals(record);
  }

  /** What the check of each transfer that results in a lot reads. */
  private transfersInto(securityId: string): void {
    const lot = this.index.lotOf(securityId)?.lot;
    for (const event of [lot?.written_by, ...(lot?.also_from ?? [])]) {
      if (event?.objectType === 'TX_STOCK_TRANSFER') this.eventTotalsOf(event);
    }
  }

  /** The ledger adds up a transfer's results with every other transfer that shares one. */
  private transferResult(securityId: string): void {
    const lot = this.index.lotOf(securityId);
    if (lot === null) return;
    this.lots.add(lot.contractId);
    this.splitsOf(lot.lot.stock_class_id);
    this.issuance(securityId);
    // Whether the lot is the balance of the conversion that wrote it, which no transfer brings anything to
    const writer = lot.lot.written_by?.objectType === 'TX_STOCK_CONVERSION' ? this.recordAt(lot.lot.written_by) : null;
    if (writer !== null) this.give(writer);
    this.transfersInto(securityId);
  }

  /** What the ledger checks again on the securities that a record no longer results in. */
  private leaveResults(uses: readonly SecurityUse[]): void {
    for (const { securityId, kind } of uses) if (kind === 'results') this.transfersInto(securityId);
  }

  /**
   * What the check of a stock event's totals reads: the event, the lots it ended and the issuances it wrote; and for a
   * transfer, all its results.
   */
  private eventTotals(record: RegisterRecord): void {
    if (this.checked.has(record.contractId)) return;
    this.checked.add(record.contractId);
    this.give(record);
    const { entityType } = record;
    const data = recordData(record);
    this.references(entityType, data);
    // A balance that an event on a whole lot names, and another event wrote or none, holds no shares
    const balance = namedBalance(entityType, data);
    if (balance !== null) this.security(balance);
    const wrote = new Set<string>();
    for (const securityId of consumedSecurities(entityType, data)) {
      this.lot(securityId)?.lot.ended?.wrote.forEach((output) => wrote.add(output));
    }
    for (const securityId of wrote) {
      this.issuance(securityId);
      const stockClassId = this.index.lotOf(securityId)?.lot.stock_class_id;
      if (stockClassId !== undefined) this.splitsOf(stockClassId);
    }
    if (entityType !== 'stockTransfer') return;
    for (const securityId of outputSecurities(entityType, data)) this.transferResult(securityId);
  }

  /** What the check that a balance stays with its holder reads, for the events a security came from and ended by. */
  private balanceHolders(securityId: string): void {
    const security = this.index.nonStockOf(securityId)?.security;
    for (const event of [security?.written_by, security?.ended?.ended_by]) {
      const record = this.recordAt(event);
      if (record === null || this.checked.has(record.contractId)) continue;
      this.checked.add(record.contractId);
      this.give(record);
      const named = nonStockBalanceOf(record.entityType, recordData(record));
      if (named === null) continue;
      this.security(named.source);
      this.security(named.balance);
    }
  }

  remove(entityType: OcfEntityType, id: string): void {
    const record = this.record(entityType, id);
    if (record === null) return;
    const data = recordData(record);
    this.claims(entityType, data);
    const uses = usesOf(entityType, data);
    for (const { securityId } of uses) this.security(securityId);
    this.leaveResults(uses);
    if (entityType === 'stockClass') this.splitsOf(id);
    if (entityType === 'stockClassSplit') this.splitsOf((data as { stock_class_id: string }).stock_class_id);
    if (ISSUANCE_TYPES.has(entityType)) {
      const { security_id: securityId } = data as OcfStockIssuance;
      this.security(securityId);
      // Written again in the update, the security keeps the events it came from and ended by.
      if (this.createdSecurities.has(securityId)) {
        this.balanceHolders(securityId);
        this.transfersInto(securityId);
      }
    }
    const sources = consumedSecurities(entityType, data);
    if (sources.length === 0) return;
    for (const securityId of sources) this.security(securityId);
    const [first] = sources;
    const wrote = first === undefined ? [] : (this.index.lotOf(first)?.lot.ended?.wrote ?? []);
    const others = stockEventUses(entityType, data, wrote);
    for (const { securityId } of others) this.security(securityId);
    this.leaveResults(others);
    for (const securityId of wrote) {
      this.security(securityId);
      const issuance = this.index.issuanceOf(securityId);
      if (issuance !== null && !this.deleted.has(`stockIssuance:${issuance.objectId}`)) this.adopters(securityId);
    }
  }

  /** The events that stay and name a lot whose own event the update deletes: the ledger then counts it as theirs. */
  private adopters(securityId: string): void {
    for (const event of this.index.lotOf(securityId)?.lot.also_from ?? []) {
      if (sharesResults(entityTypeOf(event))) this.eventTotalsOf(event);
    }
  }

  correctLot({ security_id: securityId }: LotCorrection): void {
    this.issuance(securityId);
    this.eventTotalsOf(this.lot(securityId)?.lot.ended?.ended_by);
  }
}

/**
 * The inputs of a `CapTable_Update`, from its book's key index at the update's submission.
 *
 * The index must hold record payloads (read without `retainPayloads: false`) where the update corrects a record, or
 * writes a vesting start or event on a security it does not issue.
 */
export function resolveUpdateInputs(index: RegisterIndex, operations: readonly UpdateOperation[]): ResolvedInputs {
  const collector = new InputCollector(index, operations);
  operations.forEach((operation, operationIndex) => {
    collector.operationIndex = operationIndex;
    switch (operation.kind) {
      case 'create': {
        const [event, ...outputs] = createdRecords(operation);
        if (event !== undefined) collector.create(event, outputs);
        return;
      }
      case 'edit':
        collector.edit(operation.type, operation.data);
        return;
      case 'delete':
        collector.remove(operation.type, operation.objectId);
        return;
      case 'correctLot':
        collector.correctLot(operation.lot);
        return;
      case 'vestingSnapshot':
        collector.lot(operation.securityId);
        return;
      case 'splitShard':
        collector.shardAt(operation.prefix);
    }
  });
  return collector.result();
}

function resolveLots(
  index: RegisterIndex,
  securityIds: readonly string[],
  buyer: SettleBuyer | null = null
): ResolvedInputs {
  const collector = new InputCollector(index);
  securityIds.forEach((securityId, place) => {
    collector.operationIndex = place;
    collector.lot(securityId);
  });
  if (buyer?.kind === 'new') {
    collector.shard('object', objectClaimId(objectKeyOf('stakeholder', buyer.stakeholder.id)));
  }
  return collector.result();
}

/** The inputs of a `CapTable_PlaceHolds`: each lot and its class's splits. */
export function resolvePlaceHoldsInputs(
  index: RegisterIndex,
  lots: ReadonlyArray<Pick<PlaceHoldLot, 'security_id'>>
): ResolvedInputs {
  return resolveLots(
    index,
    lots.map((lot) => lot.security_id)
  );
}

/** The inputs of a `CapTable_CancelHolds`: each lot and its class's splits. */
export function resolveCancelHoldsInputs(
  index: RegisterIndex,
  holds: ReadonlyArray<{ security_id: string }>
): ResolvedInputs {
  return resolveLots(
    index,
    holds.map((hold) => hold.security_id)
  );
}

/**
 * The inputs of a `CapTable_Settle`: each lot and its class's splits, and the shard a new buyer's stakeholder is
 * claimed in. Everything a settlement writes itself takes a derived ID, which claims nothing.
 */
export function resolveSettleInputs(
  index: RegisterIndex,
  buyer: SettleBuyer,
  lots: readonly SettleLot[]
): ResolvedInputs {
  return resolveLots(
    index,
    lots.map((lot) => (lot.kind === 'draw' ? lot.lot.security_id : lot.hold.security_id)),
    buyer
  );
}
