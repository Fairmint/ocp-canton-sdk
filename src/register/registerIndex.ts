/**
 * The key index of one OpenCapTable-v36 book: the keys the Ledger API cannot filter by, kept off the ledger.
 *
 * Contract keys do not help on Canton 3.4 (none) or 3.5 (not unique), so readers keep (cap table, object type and ID) and
 * (cap table, security ID) themselves, key on the full `Context`, and use each lot's `seq` and
 * `issuance_id` to check that they hold every record for a security. One index holds one book: the contracts
 * whose `Context` is its anchor's.
 */

import { OcpContractError, OcpErrorCodes, OcpValidationError } from '../errors';
import type { OcfEntityType } from '../functions/OpenCapTable/capTable/entityTypes';
import type { CantonRecordIndex, CantonSecurityHolder } from '../functions/OpenCapTable/capTable/types';
import type {
  AdmittedRegisterContract,
  OpenHold,
  RecordedSplit,
  RegisterAnchor,
  RegisterClassSplits,
  RegisterContext,
  RegisterIndexFlag,
  RegisterLot,
  RegisterNonStock,
  RegisterRecord,
  RegisterRecordOf,
  RegisterRejectedContract,
  RegisterShard,
  RegisterTransaction,
  RegisterTransactionResult,
  StockLotState,
} from '../types/register';
import { admitContract } from './admission';
import { contextKey, rejectedContract, sameContext } from './admissionRules';
import { requireDate } from './dates';
import { coveringShardPrefix } from './ids';
import { isCurrentLot, scaleQuantityAcross, splitsDatedIn } from './splits';

/** How to build a {@link RegisterIndex}. */
export interface RegisterIndexOptions {
  /** The book's `Context`: its anchor's cap table ID and three parties */
  context: RegisterContext;
  /** The offset the index is current at (the snapshot's `activeAtOffset`) */
  offset: number;
  /**
   * Keep each OCF record's native data (default `true`). A consumer that streams a large book through `onContract`
   * can set it to `false`: the index then keeps every key, lot, other security, split list and shard, but no
   * record data.
   */
  retainPayloads?: boolean;
}

/** The issuance kinds, of every instrument, whose `security_id` the index keys. */
const ISSUANCE_TYPES: ReadonlySet<OcfEntityType> = new Set<OcfEntityType>([
  'stockIssuance',
  'warrantIssuance',
  'convertibleIssuance',
  'equityCompensationIssuance',
]);

/** The number of 8-bit-or-longer prefixes' worth of hash space: shards partition `2^256` hashes. */
const HASH_SPACE = 1n << 256n;

function requireOffset(offset: unknown, fieldPath: string): number {
  if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) {
    throw new OcpValidationError(fieldPath, 'Must be a non-negative ledger offset', {
      code: OcpErrorCodes.INVALID_TYPE,
      expectedType: 'non-negative safe integer',
      receivedValue: offset,
    });
  }
  return offset;
}

function addKey<Key>(index: Map<Key, Set<string>>, key: Key, contractId: string): void {
  const existing = index.get(key);
  if (existing === undefined) index.set(key, new Set([contractId]));
  else existing.add(contractId);
}

function removeKey<Key>(index: Map<Key, Set<string>>, key: Key, contractId: string): void {
  const existing = index.get(key);
  if (existing === undefined) return;
  existing.delete(contractId);
  if (existing.size === 0) index.delete(key);
}

function recordKey(entityType: OcfEntityType, objectId: string): string {
  return `${entityType}:${objectId}`;
}

function isRecordObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The key index of one book (one `Context`): its anchor, records by object ID, issuances by security ID, lots and other
 * securities by security ID, split lists by class and shards by prefix, kept current by {@link RegisterIndex.applyTransaction}.
 *
 * Accessors return the one contract under a key, or `null`; under a key that holds more than one contract (which
 * {@link RegisterIndex.flags} reports) they throw rather than pick one.
 */
export class RegisterIndex {
  /** The book's `Context` */
  readonly context: RegisterContext;

  /** Whether the index keeps each OCF record's native data */
  readonly retainsPayloads: boolean;

  private currentOffset: number;
  private readonly anchors = new Map<string, RegisterAnchor>();
  private readonly recordsById = new Map<string, RegisterRecord>();
  private readonly recordsByKey = new Map<string, Set<string>>();
  private readonly recordsByType = new Map<OcfEntityType, Set<string>>();
  private readonly issuancesBySecurityId = new Map<string, Set<string>>();
  private readonly recordsBySecurityId = new Map<string, Set<string>>();
  private readonly lotsById = new Map<string, RegisterLot>();
  private readonly lotsBySecurityId = new Map<string, Set<string>>();
  private readonly lotsByClass = new Map<string, Set<string>>();
  private readonly nonStockById = new Map<string, RegisterNonStock>();
  private readonly nonStockBySecurityId = new Map<string, Set<string>>();
  private readonly classSplitsById = new Map<string, RegisterClassSplits>();
  private readonly classSplitsByClass = new Map<string, Set<string>>();
  private readonly shardsById = new Map<string, RegisterShard>();
  private readonly shardsByPrefix = new Map<string, Set<string>>();
  private readonly unreadable = new Map<string, RegisterRejectedContract>();

  constructor(options: RegisterIndexOptions) {
    this.context = { ...options.context };
    this.currentOffset = requireOffset(options.offset, 'offset');
    this.retainsPayloads = options.retainPayloads ?? true;
  }

  /** The offset the index is current at: its snapshot's, or the last transaction it applied. */
  get offset(): number {
    return this.currentOffset;
  }

  /** The book's anchor, or `null` when the read found none. */
  get anchor(): RegisterAnchor | null {
    return this.single(new Set(this.anchors.keys()), this.anchors, `anchor of cap table ${this.context.cap_table_id}`);
  }

  /** How many active contracts of each kind the index holds. */
  counts(): {
    anchors: number;
    records: number;
    lots: number;
    nonStock: number;
    classSplits: number;
    shards: number;
  } {
    return {
      anchors: this.anchors.size,
      records: this.recordsById.size,
      lots: this.lotsById.size,
      nonStock: this.nonStockById.size,
      classSplits: this.classSplitsById.size,
      shards: this.shardsById.size,
    };
  }

  /** Every OCF record, in the order the index admitted them. */
  records(): IterableIterator<RegisterRecord> {
    return this.recordsById.values();
  }

  /** Every stock lot, outstanding or ended. */
  lots(): IterableIterator<RegisterLot> {
    return this.lotsById.values();
  }

  /** Every convertible, warrant and equity compensation security, outstanding or ended. */
  nonStock(): IterableIterator<RegisterNonStock> {
    return this.nonStockById.values();
  }

  /** Every stock class's recorded splits. */
  classSplits(): IterableIterator<RegisterClassSplits> {
    return this.classSplitsById.values();
  }

  /** Every active ID shard. */
  shards(): IterableIterator<RegisterShard> {
    return this.shardsById.values();
  }

  /** Every OCF record of one entity kind, in the order the index admitted them. */
  recordsOf(entityType: OcfEntityType): RegisterRecord[] {
    return this.collect(this.recordsByType.get(entityType), this.recordsById);
  }

  /**
   * Every OCF record that names a security, as its `OcfObject` view lists security IDs: the issuance that carries it,
   * the events on it, and the events that name it as a resulting or balance security. In the order the index admitted
   * them.
   */
  recordsNaming(securityId: string): RegisterRecord[] {
    return this.collect(this.recordsBySecurityId.get(securityId), this.recordsById);
  }

  /** Every stock lot of a class, outstanding or ended. */
  lotsOfClass(stockClassId: string): RegisterLot[] {
    return this.collect(this.lotsByClass.get(stockClassId), this.lotsById);
  }

  /** Whether the index holds this contract active (any contract of the book). */
  contains(contractId: string): boolean {
    return (
      this.anchors.has(contractId) ||
      this.recordsById.has(contractId) ||
      this.lotsById.has(contractId) ||
      this.nonStockById.has(contractId) ||
      this.classSplitsById.has(contractId) ||
      this.shardsById.has(contractId)
    );
  }

  /**
   * The data of an active record, lot, other security or split list by its contract ID; `null` for any other, and for a
   * record kept without
   */
  payloadOf(contractId: string): object | null {
    return (
      this.recordsById.get(contractId)?.data ??
      this.lotsById.get(contractId)?.lot ??
      this.nonStockById.get(contractId)?.security ??
      this.classSplitsById.get(contractId)?.classSplits ??
      null
    );
  }

  /** The active ID shard with a contract ID, or `null`. */
  shardOf(contractId: string): RegisterShard | null {
    return this.shardsById.get(contractId) ?? null;
  }

  /** The record of an entity kind with an object ID (IDs are unique within an object type), or `null`. */
  record<EntityType extends OcfEntityType>(
    entityType: EntityType,
    objectId: string
  ): RegisterRecordOf<EntityType> | null {
    const found = this.single(
      this.recordsByKey.get(recordKey(entityType, objectId)),
      this.recordsById,
      `${entityType} ${objectId}`
    );
    // The key names the entity kind, which the union of records cannot be narrowed by.
    return found as RegisterRecordOf<EntityType> | null;
  }

  /** The issuance (stock, warrant, convertible or equity compensation) that created a security, or `null`. */
  issuanceOf(securityId: string): RegisterRecord | null {
    return this.single(this.issuancesBySecurityId.get(securityId), this.recordsById, `issuance of ${securityId}`);
  }

  /** A stock security's lot, outstanding or ended (`lot.ended`), or `null` when no stock issuance carries the security. */
  lotOf(securityId: string): RegisterLot | null {
    return this.single(this.lotsBySecurityId.get(securityId), this.lotsById, `lot of ${securityId}`);
  }

  /** A convertible, warrant or equity compensation security, outstanding or ended, or `null`. */
  nonStockOf(securityId: string): RegisterNonStock | null {
    return this.single(this.nonStockBySecurityId.get(securityId), this.nonStockById, `contract of ${securityId}`);
  }

  /** A stock class's recorded splits, or `null` when the book has no such class. */
  classSplitsOf(stockClassId: string): RegisterClassSplits | null {
    return this.single(
      this.classSplitsByClass.get(stockClassId),
      this.classSplitsById,
      `splits of class ${stockClassId}`
    );
  }

  /** The shard whose prefix covers a claim hash (64 lowercase hex characters), or `null` when none does. */
  shardFor(hash: string): RegisterShard | null {
    const prefix = coveringShardPrefix(hash, this.shardsByPrefix);
    return prefix === null ? null : this.single(this.shardsByPrefix.get(prefix), this.shardsById, `shard ${prefix}`);
  }

  /** The shard with exactly this prefix, or `null` (a `splitShard` names its shard by prefix). */
  shardAt(prefix: string): RegisterShard | null {
    return this.single(this.shardsByPrefix.get(prefix), this.shardsById, `shard ${prefix}`);
  }

  /**
   * A stock security's quantity in the units of `asOf`: its lot's quantity, in the units of its last event date,
   * stepped through each split of its class dated after that and on or before `asOf`, with the shared floor function
   * (the ledger applies them the same way at the lot's next event).
   *
   * @throws OcpContractError when the security has no outstanding lot
   * @throws OcpValidationError when `asOf` is before the lot's last event date
   */
  currentQuantity(securityId: string, asOf: string): string {
    const { lot, splits } = this.lotWithSplits(securityId);
    if (lot.ended !== null) {
      throw new OcpContractError(`Security ${securityId} was ended by ${lot.ended.ended_by.objectId}`, {
        code: OcpErrorCodes.CONTRACT_NOT_FOUND,
        classification: 'register_lot_ended',
        context: { capTableId: this.context.cap_table_id, securityId },
      });
    }
    requireDate(asOf, 'asOf');
    if (asOf < lot.last_event_date) {
      throw new OcpValidationError(
        'asOf',
        `Security ${securityId} is in the units of its last event date ${lot.last_event_date}`,
        { code: OcpErrorCodes.OUT_OF_RANGE, receivedValue: asOf }
      );
    }
    return scaleQuantityAcross(lot.quantity, splits, lot.last_event_date, asOf);
  }

  /**
   * The holds open on a stock security, as an event on it dated `asOf` finds them: a settlement hold is void when it
   * already was, or when a split of its class that the lot has yet to apply is dated on or before `asOf`.
   *
   * @throws OcpContractError when no stock issuance carries the security
   */
  openHolds(securityId: string, asOf: string): OpenHold[] {
    const { lot, splits } = this.lotWithSplits(securityId);
    requireDate(asOf, 'asOf');
    const due = splitsDatedIn(splits, lot.last_event_date, asOf).length > 0;
    return lot.holds.map((hold) => ({ ...hold, void: hold.void || (due && hold.hold_type === 'REGISTER_SETTLEMENT') }));
  }

  /** The book's records as the minimal {@link CantonRecordIndex} that replication diffing and extraction consume. */
  toRecordIndex(): CantonRecordIndex {
    const entities = new Map<OcfEntityType, Set<string>>();
    const contractIds = new Map<OcfEntityType, Map<string, string>>();
    for (const record of this.recordsById.values()) {
      let ids = entities.get(record.entityType);
      if (ids === undefined) {
        ids = new Set();
        entities.set(record.entityType, ids);
      }
      ids.add(record.objectId);
      let byId = contractIds.get(record.entityType);
      if (byId === undefined) {
        byId = new Map();
        contractIds.set(record.entityType, byId);
      }
      byId.set(record.objectId, record.contractId);
    }
    const securityIds = new Map<string, CantonSecurityHolder>();
    for (const [securityId, ids] of this.issuancesBySecurityId) {
      const [issuance] = this.collect(ids, this.recordsById);
      if (issuance !== undefined) {
        securityIds.set(securityId, { entityType: issuance.entityType, id: issuance.objectId });
      }
    }
    return { entities, contractIds, securityIds };
  }

  /**
   * Index a contract the reader admitted for this book.
   *
   * @throws OcpValidationError when the contract's `Context` is not this book's
   */
  add(admitted: AdmittedRegisterContract): void {
    if (!sameContext(admitted.context, this.context)) {
      throw new OcpValidationError(
        'context',
        `Contract ${admitted.contract.contractId} is not of this book's context`,
        {
          code: OcpErrorCodes.INVALID_FORMAT,
          receivedValue: admitted.context,
        }
      );
    }
    const { contractId } = admitted.contract;
    this.remove(contractId);
    switch (admitted.kind) {
      case 'anchor':
        this.anchors.set(contractId, admitted.contract);
        return;
      case 'record': {
        const record = this.retainsPayloads
          ? admitted.contract
          : ({ ...admitted.contract, data: null } as RegisterRecord);
        this.recordsById.set(contractId, record);
        addKey(this.recordsByKey, recordKey(record.entityType, record.objectId), contractId);
        addKey(this.recordsByType, record.entityType, contractId);
        if (ISSUANCE_TYPES.has(record.entityType)) {
          for (const securityId of record.securityIds) addKey(this.issuancesBySecurityId, securityId, contractId);
        }
        for (const securityId of record.securityIds) addKey(this.recordsBySecurityId, securityId, contractId);
        return;
      }
      case 'lot':
        this.lotsById.set(contractId, admitted.contract);
        addKey(this.lotsBySecurityId, admitted.contract.lot.security_id, contractId);
        addKey(this.lotsByClass, admitted.contract.lot.stock_class_id, contractId);
        return;
      case 'nonStock':
        this.nonStockById.set(contractId, admitted.contract);
        addKey(this.nonStockBySecurityId, admitted.contract.security.security_id, contractId);
        return;
      case 'classSplits':
        this.classSplitsById.set(contractId, admitted.contract);
        addKey(this.classSplitsByClass, admitted.contract.classSplits.stock_class_id, contractId);
        return;
      case 'shard':
        this.shardsById.set(contractId, admitted.contract);
        addKey(this.shardsByPrefix, admitted.contract.shard.prefix, contractId);
    }
  }

  /**
   * Record a contract signed by this book's three parties that the reader could not admit, so that {@link flags}
   * reports the book as incomplete.
   */
  addUnreadable(rejection: RegisterRejectedContract): void {
    this.unreadable.set(rejection.contractId, rejection);
  }

  /** The book's contracts that the reader could not admit: what they hold is unknown. */
  unreadableContracts(): RegisterRejectedContract[] {
    return [...this.unreadable.values()];
  }

  /** Drop a contract the ledger archived. Returns whether the index held it. */
  remove(contractId: string): boolean {
    if (this.anchors.delete(contractId)) return true;
    if (this.unreadable.delete(contractId)) return true;
    const record = this.recordsById.get(contractId);
    if (record !== undefined) {
      this.recordsById.delete(contractId);
      removeKey(this.recordsByKey, recordKey(record.entityType, record.objectId), contractId);
      removeKey(this.recordsByType, record.entityType, contractId);
      if (ISSUANCE_TYPES.has(record.entityType)) {
        for (const securityId of record.securityIds) removeKey(this.issuancesBySecurityId, securityId, contractId);
      }
      for (const securityId of record.securityIds) removeKey(this.recordsBySecurityId, securityId, contractId);
      return true;
    }
    const lot = this.lotsById.get(contractId);
    if (lot !== undefined) {
      this.lotsById.delete(contractId);
      removeKey(this.lotsBySecurityId, lot.lot.security_id, contractId);
      removeKey(this.lotsByClass, lot.lot.stock_class_id, contractId);
      return true;
    }
    const nonStock = this.nonStockById.get(contractId);
    if (nonStock !== undefined) {
      this.nonStockById.delete(contractId);
      removeKey(this.nonStockBySecurityId, nonStock.security.security_id, contractId);
      return true;
    }
    const classSplits = this.classSplitsById.get(contractId);
    if (classSplits !== undefined) {
      this.classSplitsById.delete(contractId);
      removeKey(this.classSplitsByClass, classSplits.classSplits.stock_class_id, contractId);
      return true;
    }
    const shard = this.shardsById.get(contractId);
    if (shard !== undefined) {
      this.shardsById.delete(contractId);
      removeKey(this.shardsByPrefix, shard.shard.prefix, contractId);
      return true;
    }
    return false;
  }

  /**
   * Apply a ledger-effects transaction read with the reader's event format (`registerEventFormat`): drop the contracts
   * it consumed and index those of this book it created, so a writer keeps the index current without reading the
   * active contract set again. Contracts the transaction both creates and consumes are skipped, and contracts of other
   * cap tables ignored; one of this cap table under other parties is rejected as `foreign_context`. A transaction at or
   * before the index's offset was applied already and changes nothing.
   *
   * @throws OcpValidationError when the transaction is malformed
   */
  applyTransaction(transaction: RegisterTransaction): RegisterTransactionResult {
    if (!isRecordObject(transaction)) {
      throw new OcpValidationError('transaction', 'Must be a ledger transaction', {
        code: OcpErrorCodes.INVALID_TYPE,
        receivedValue: transaction,
      });
    }
    const offset = requireOffset(transaction.offset, 'transaction.offset');
    if (!Array.isArray(transaction.events)) {
      throw new OcpValidationError('transaction.events', 'Must be a list of events', {
        code: OcpErrorCodes.INVALID_TYPE,
        receivedValue: transaction.events,
      });
    }
    if (offset <= this.currentOffset) return { applied: false, created: 0, consumed: 0, rejected: [] };

    const createdEvents: unknown[] = [];
    const createdIds = new Set<string>();
    const consumedIds = new Set<string>();
    for (const event of transaction.events as readonly unknown[]) {
      if (!isRecordObject(event)) continue;
      const created = event.CreatedEvent;
      const archived = event.ArchivedEvent;
      const exercised = event.ExercisedEvent;
      if (isRecordObject(created)) {
        createdEvents.push(created);
        if (typeof created.contractId === 'string') createdIds.add(created.contractId);
      } else if (isRecordObject(archived) && typeof archived.contractId === 'string') {
        consumedIds.add(archived.contractId);
      } else if (
        isRecordObject(exercised) &&
        exercised.consuming === true &&
        typeof exercised.contractId === 'string'
      ) {
        consumedIds.add(exercised.contractId);
      }
    }

    let consumed = 0;
    for (const contractId of consumedIds) {
      if (!createdIds.has(contractId) && this.remove(contractId)) consumed += 1;
    }
    let createdCount = 0;
    const rejected: RegisterRejectedContract[] = [];
    for (const created of createdEvents) {
      const { contractId } = created as { contractId?: unknown };
      if (typeof contractId === 'string' && consumedIds.has(contractId)) continue;
      const result = admitContract(created, { requireView: true });
      if (result.ok) {
        if (sameContext(result.contract.context, this.context)) {
          this.add(result.contract);
          createdCount += 1;
        } else if (result.contract.context.cap_table_id === this.context.cap_table_id) {
          const { contract } = result.contract;
          rejected.push(
            rejectedContract(
              { contractId: contract.contractId, templateId: contract.templateId, packageName: null },
              'foreign_context',
              `Contract of cap table ${this.context.cap_table_id} under parties other than its anchor's`,
              this.context.cap_table_id
            )
          );
        }
        continue;
      }
      if (result.signedBy !== null && contextKey(result.signedBy) === contextKey(this.context)) {
        this.addUnreadable(result.rejection);
        rejected.push(result.rejection);
      } else if (result.rejection.capTableId === this.context.cap_table_id) {
        rejected.push(result.rejection);
      }
    }
    this.currentOffset = offset;
    return { applied: true, created: createdCount, consumed, rejected };
  }

  /**
   * Mark the index current at a later offset once every update up to it has been applied: a reader of the update
   * stream calls it when the updates it read stop short of the offset it read to. An offset at or before the index's
   * changes nothing.
   *
   * @throws OcpValidationError when the offset is not a non-negative safe integer
   */
  advance(offset: number): void {
    const target = requireOffset(offset, 'offset');
    if (target > this.currentOffset) this.currentOffset = target;
  }

  /**
   * What is wrong with the book, computed from the contracts the index holds now. A genuine, completely read book has
   * no flags, except a `stale_lot` for each lot that a split recorded or corrected behind it has yet to reach.
   */
  flags(): RegisterIndexFlag[] {
    const flags: RegisterIndexFlag[] = [];
    if (this.anchors.size === 0) flags.push({ kind: 'missing_anchor' });
    if (this.anchors.size > 1) flags.push({ kind: 'duplicate_anchor', contractIds: [...this.anchors.keys()] });
    for (const ids of this.recordsByKey.values()) {
      const [first] = this.collect(ids, this.recordsById);
      if (ids.size > 1 && first !== undefined) {
        const { objectType, objectId } = first;
        flags.push({ kind: 'duplicate_object_id', objectType, objectId, contractIds: [...ids] });
      }
    }
    for (const [securityId, ids] of this.issuancesBySecurityId) {
      if (ids.size > 1) flags.push({ kind: 'duplicate_security_id', securityId, contractIds: [...ids] });
    }
    const securities = new Set([...this.lotsBySecurityId.keys(), ...this.nonStockBySecurityId.keys()]);
    for (const securityId of securities) {
      const contractIds = [
        ...(this.lotsBySecurityId.get(securityId) ?? []),
        ...(this.nonStockBySecurityId.get(securityId) ?? []),
      ];
      if (contractIds.length > 1) flags.push({ kind: 'duplicate_security', securityId, contractIds });
    }
    for (const [stockClassId, ids] of this.classSplitsByClass) {
      if (ids.size > 1) flags.push({ kind: 'duplicate_class_splits', stockClassId, contractIds: [...ids] });
    }
    flags.push(...this.shardFlags());

    // Each issuance has one contract for its security, a lot or the other instruments' own, from its write to its deletion.
    for (const [securityId, ids] of this.issuancesBySecurityId) {
      for (const { entityType, objectId, contractId } of this.collect(ids, this.recordsById)) {
        const contracts = entityType === 'stockIssuance' ? this.lotsBySecurityId : this.nonStockBySecurityId;
        if (!contracts.has(securityId)) {
          flags.push({ kind: 'missing_security', securityId, issuanceId: objectId, contractId });
        }
      }
    }
    for (const { contractId, security } of this.nonStockById.values()) {
      const { security_id: securityId, issuance } = security;
      if (!this.issuesSecurity(securityId, issuance.objectId)) {
        flags.push({ kind: 'missing_issuance', securityId, issuanceId: issuance.objectId, contractId });
      }
    }
    // A hold raises its lot's `seq` by one, and no hold record is ever deleted. A hold's cancellation does not count, as
    // a stop cancels a settlement hold in the event that places the stop.
    const holdRecords = new Map<string, number>();
    for (const record of this.recordsOf('stockHold')) {
      for (const securityId of record.securityIds) holdRecords.set(securityId, (holdRecords.get(securityId) ?? 0) + 1);
    }
    for (const { contractId, lot } of this.lotsById.values()) {
      const { security_id: securityId, issuance_id: issuanceId, seq } = lot;
      if (!this.issuesSecurity(securityId, issuanceId)) {
        flags.push({ kind: 'missing_issuance', securityId, issuanceId, contractId });
      }
      const count = holdRecords.get(securityId) ?? 0;
      if (seq < count) {
        flags.push({ kind: 'seq_below_hold_records', securityId, seq, holdRecords: count, contractId });
      }
      const [classSplits] = this.collect(this.classSplitsByClass.get(lot.stock_class_id), this.classSplitsById);
      if (lot.ended === null && classSplits !== undefined && !isCurrentLot(classSplits.classSplits.splits, lot)) {
        flags.push({ kind: 'stale_lot', securityId, contractId });
      }
    }
    for (const rejection of this.unreadable.values()) {
      flags.push({
        kind: 'unreadable_contract',
        contractId: rejection.contractId,
        templateId: rejection.templateId,
        reason: rejection.reason,
        message: rejection.message,
      });
    }
    return flags;
  }

  private shardFlags(): RegisterIndexFlag[] {
    const flags: RegisterIndexFlag[] = [];
    let overlapping = false;
    for (const [prefix, ids] of this.shardsByPrefix) {
      if (ids.size > 1) {
        overlapping = true;
        const [first, second] = [...ids];
        if (first !== undefined && second !== undefined) {
          flags.push({ kind: 'overlapping_shards', prefixes: [prefix, prefix], contractIds: [first, second] });
        }
      }
    }
    // After sorting, a prefix that starts another sorts directly before one that it starts.
    const prefixes = [...this.shardsByPrefix.keys()].sort();
    for (let i = 0; i + 1 < prefixes.length; i += 1) {
      const shorter = prefixes[i];
      const longer = prefixes[i + 1];
      if (shorter === undefined || longer?.startsWith(shorter) !== true) continue;
      overlapping = true;
      const shorterId = this.shardsByPrefix.get(shorter)?.values().next().value;
      const longerId = this.shardsByPrefix.get(longer)?.values().next().value;
      if (shorterId !== undefined && longerId !== undefined) {
        flags.push({ kind: 'overlapping_shards', prefixes: [shorter, longer], contractIds: [shorterId, longerId] });
      }
    }
    if (!overlapping) {
      let covered = 0n;
      for (const prefix of prefixes) covered += HASH_SPACE >> BigInt(prefix.length);
      if (covered !== HASH_SPACE) flags.push({ kind: 'incomplete_shard_partition', shardCount: this.shardsById.size });
    }
    return flags;
  }

  private issuesSecurity(securityId: string, issuanceId: string): boolean {
    return this.collect(this.issuancesBySecurityId.get(securityId), this.recordsById).some(
      (issuance) => issuance.objectId === issuanceId
    );
  }

  private lotWithSplits(securityId: string): { lot: StockLotState; splits: readonly RecordedSplit[] } {
    const entry = this.lotOf(securityId);
    if (entry === null) {
      throw new OcpContractError(`Security ${securityId} has no lot in cap table ${this.context.cap_table_id}`, {
        code: OcpErrorCodes.CONTRACT_NOT_FOUND,
        classification: 'register_lot_not_found',
        context: { capTableId: this.context.cap_table_id, securityId },
      });
    }
    const classSplits = this.classSplitsOf(entry.lot.stock_class_id);
    if (classSplits === null) {
      throw new OcpContractError(
        `Stock class ${entry.lot.stock_class_id} has no split list in cap table ${this.context.cap_table_id}`,
        {
          code: OcpErrorCodes.CONTRACT_NOT_FOUND,
          classification: 'register_class_splits_not_found',
          context: { capTableId: this.context.cap_table_id, stockClassId: entry.lot.stock_class_id },
        }
      );
    }
    return { lot: entry.lot, splits: classSplits.classSplits.splits };
  }

  private collect<T>(ids: ReadonlySet<string> | undefined, from: ReadonlyMap<string, T>): T[] {
    const found: T[] = [];
    for (const contractId of ids ?? []) {
      const entry = from.get(contractId);
      if (entry !== undefined) found.push(entry);
    }
    return found;
  }

  private single<T>(ids: ReadonlySet<string> | undefined, from: ReadonlyMap<string, T>, what: string): T | null {
    if (ids === undefined || ids.size === 0) return null;
    if (ids.size > 1) {
      throw new OcpContractError(`The ${what} is ambiguous: ${ids.size} active contracts`, {
        code: OcpErrorCodes.SCHEMA_MISMATCH,
        classification: 'ambiguous_register_key',
        context: { capTableId: this.context.cap_table_id, contractIds: [...ids] },
      });
    }
    const [contractId] = ids;
    return contractId === undefined ? null : (from.get(contractId) ?? null);
  }
}
