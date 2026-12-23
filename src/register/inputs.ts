/**
 * The existing contracts one write must be given (`Fairmint.OpenCapTable.Book.BookInputs`), read off a book's key
 * index from what the write's operations name.
 *
 * Operations name everything by OCF ID, so the ledger reads only the contracts the write gives it: the states an event
 * consumes or reads, the epochs of the classes it touches, the records its references point at and the shards covering
 * each ID it claims and each mark it reads or writes. What an operation of the same update creates needs no input. The
 * ledger ignores an input it does not need, so where a rule depends on state only the ledger computes, the resolution
 * gives every contract the rule may read; it never leaves one out silently ({@link ResolvedInputs.missing}).
 *
 * Source: https://github.com/Fairmint/open-captable-protocol-daml/blob/main/OpenCapTable-v36/daml/Fairmint/OpenCapTable/Book.daml
 */

import { OcpErrorCodes } from '../errors/codes';
import { OcpValidationError } from '../errors/OcpValidationError';
import { ENTITY_REGISTRY } from '../functions/OpenCapTable/capTable/batchTypes';
import {
  OCF_OBJECT_TYPE_TO_ENTITY_TYPE,
  type OcfEntityType,
  type OcfReadableObjectType,
} from '../functions/OpenCapTable/capTable/entityTypes';
import type { OcfStockClassSplit, OcfStockIssuance } from '../types/native';
import type {
  BookInputs,
  IdNamespace,
  OcfObjectKey,
  PlaceHoldLot,
  RegisterRecord,
  SettleBuyer,
  SettleLot,
  SplitRatio,
  StateRestatement,
  UpdateOperation,
} from '../types/register';
import { BookEvents } from './events';
import { claimHash, encodeFields, isDerivedForm, objectClaimId } from './ids';
import {
  consumedSecurities,
  createdRecords,
  ISSUANCE_TYPES,
  namedBalance,
  namesAnyInstrument,
  NON_CONSUMING_TYPES,
  outputSecurities,
  referencesOf,
  resultingSecurities,
  type NamedRecord,
} from './references';
import type { RegisterIndex } from './registerIndex';
import { outputOffsets, showOffset, splitOffset } from './splitUnits';

/** What a write needs and neither the book nor the write holds. */
export interface MissingInput {
  kind: 'record' | 'issuance' | 'state' | 'epoch' | 'shard';
  /** The operation that needs it, by place */
  operationIndex: number;
  /** The object, security or stock class ID, the shard's prefix, or the claim a shard should cover */
  id: string;
  /** For a record, its entity kind */
  entityType?: OcfEntityType;
}

/** The operations that settle what a split found written. */
type SplitUnitsOperation = Extract<
  UpdateOperation,
  { kind: 'splitUnitsIssuance' | 'splitUnitsEvent' | 'splitUnitsHold' | 'splitUnitsState' }
>;

/** The inputs of a write, and what it needs that nothing holds: the ledger would refuse the write. */
export interface ResolvedInputs {
  inputs: BookInputs;
  missing: MissingInput[];
}

/** One line naming a missing input. */
export function describeMissingInput(missing: MissingInput): string {
  const what =
    missing.kind === 'record'
      ? `${missing.entityType ?? 'record'} ${missing.id}`
      : missing.kind === 'issuance'
        ? `an issuance of security ${missing.id}`
        : missing.kind === 'state'
          ? `an active state of stock security ${missing.id}`
          : missing.kind === 'epoch'
            ? `stock class ${missing.id}`
            : `a shard covering ${missing.id}`;
  return `operation ${missing.operationIndex} needs ${what}`;
}

/** The stock security a non-consuming record or a correction changes the state of, which raises its `seq`. */
function touchedSecurity(operation: UpdateOperation): string | null {
  if (operation.kind === 'vestingSnapshot') return operation.securityId;
  if (operation.kind === 'setState') return operation.state.security_id;
  if (operation.kind !== 'record' || !NON_CONSUMING_TYPES.has(operation.type)) return null;
  const { security_id: securityId } = operation.data as { security_id?: unknown };
  return typeof securityId === 'string' ? securityId : null;
}

function objectId(data: object): string {
  const { id } = data as { id?: unknown };
  return typeof id === 'string' ? id : '';
}

function objectKey(entityType: OcfEntityType, id: string): OcfObjectKey {
  return { objectType: ENTITY_REGISTRY[entityType].objectType, objectId: id };
}

class InputCollector {
  private readonly states = new Set<string>();
  private readonly epochs = new Set<string>();
  private readonly shards = new Set<string>();
  private readonly records = new Map<string, BookInputs['records'][number]>();
  private readonly missing: MissingInput[] = [];
  private readonly missingKeys = new Set<string>();
  private readonly createdKeys = new Set<string>();
  private readonly createdIssuances = new Map<string, NamedRecord>();
  private readonly createdSplits = new Map<string, SplitRatio>();
  private readonly consumed = new Set<string>();
  /** How often the update raises each security's `seq` */
  private readonly raised = new Map<string, number>();
  /** The states recreated so far for lots that had ended: later operations of the update find them there */
  private readonly recreated = new Map<string, StateRestatement>();
  /** The records the update deletes, by entity kind and object ID */
  private readonly deleted = new Set<string>();
  /** The events whose outputs are given, so that many corrections around one wide event stay cheap */
  private readonly shownOutputs = new Set<string>();
  /** The events whose classes are given, for the same reason */
  private readonly shownClasses = new Set<string>();
  private readonly settledEvents = new Set<string>();
  /** For each lot looked at, an event that stays and names it as its result without having written it */
  private readonly sharers = new Map<string, RegisterRecord | null>();
  operationIndex = 0;

  constructor(
    private readonly index: RegisterIndex,
    operations: readonly UpdateOperation[] = [],
    private readonly events = new BookEvents(index)
  ) {
    for (const operation of operations) {
      if (operation.kind === 'delete') this.deleted.add(`${operation.type}:${operation.objectId}`);
      const touched = touchedSecurity(operation);
      if (touched !== null) this.raised.set(touched, (this.raised.get(touched) ?? 0) + 1);
      for (const created of createdRecords(operation)) {
        this.createdKeys.add(`${created.entityType}:${objectId(created.data)}`);
        for (const securityId of consumedSecurities(created.entityType, created.data)) this.consumed.add(securityId);
        if (created.entityType === 'stockClassSplit') {
          const split = created.data as OcfStockClassSplit;
          this.createdSplits.set(split.id, split.split_ratio);
        }
        if (ISSUANCE_TYPES.has(created.entityType)) {
          const { security_id: securityId } = created.data as { security_id?: unknown };
          if (typeof securityId === 'string') this.createdIssuances.set(securityId, created);
        }
      }
    }
  }

  result(): ResolvedInputs {
    return {
      inputs: {
        states: [...this.states],
        epochs: [...this.epochs],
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

  private data(record: RegisterRecord): object {
    if (record.data === null) {
      throw new OcpValidationError('index', `The index holds no data of ${record.entityType} ${record.objectId}`, {
        code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
        expectedType: 'an index read with record payloads',
      });
    }
    return record.data;
  }

  /** Give a record the write needs, unless the update creates it. */
  record(entityType: OcfEntityType, id: string): RegisterRecord | null {
    // The record of a kind that is not a literal is one of the union of records.
    const record = this.index.record(entityType, id) as RegisterRecord | null;
    if (record !== null) this.give(record);
    else if (!this.createdKeys.has(`${entityType}:${id}`)) this.miss('record', id, entityType);
    return record;
  }

  /** Give the issuance of a security, of any instrument, if the book holds one. */
  issuance(securityId: string, required: boolean): NamedRecord | null {
    const created = this.createdIssuances.get(securityId);
    const record = this.index.issuanceOf(securityId);
    if (record !== null) this.give(record);
    else if (required && created === undefined) this.miss('issuance', securityId);
    if (created !== undefined) return created;
    return record === null ? null : { entityType: record.entityType, data: this.data(record) };
  }

  shard(namespace: IdNamespace, id: string): void {
    const shard = this.index.shardFor(claimHash(namespace, id));
    if (shard === null) this.miss('shard', `${namespace} ${id}`);
    else this.shards.add(shard.contractId);
  }

  epoch(stockClassId: string): void {
    const epoch = this.index.epochOf(stockClassId);
    if (epoch !== null) this.epochs.add(epoch.contractId);
    else if (!this.createdKeys.has(`stockClass:${stockClassId}`)) this.miss('epoch', stockClassId);
  }

  /** Give a stock security's active state and its class's epoch; returns whether the book holds one. */
  state(securityId: string, required: boolean): boolean {
    const state = this.index.stateOf(securityId);
    if (state === null) {
      const recreated = this.recreated.get(securityId);
      if (recreated !== undefined) {
        this.epoch(recreated.stock_class_id);
        return true;
      }
      const created = this.createdIssuances.get(securityId);
      if (created?.entityType === 'stockIssuance') this.epoch((created.data as OcfStockIssuance).stock_class_id);
      else if (required) this.miss('state', securityId);
      return false;
    }
    this.states.add(state.contractId);
    this.epoch(state.state.stock_class_id);
    return true;
  }

  /** The IDs a new record claims, and what its references point at. */
  private createPlain({ entityType, data }: NamedRecord): void {
    const { cap_table_id: capTableId } = this.index.context;
    const id = objectId(data);
    if (!isDerivedForm(capTableId, id)) this.shard('object', objectClaimId(objectKey(entityType, id)));
    this.references(entityType, data);
    if (ISSUANCE_TYPES.has(entityType)) {
      const { security_id: securityId } = data as OcfStockIssuance;
      if (!isDerivedForm(capTableId, securityId)) this.shard('security', securityId);
    }
    if (entityType === 'stockIssuance' || entityType === 'stockClassSplit') {
      this.epoch((data as OcfStockIssuance).stock_class_id);
    }
  }

  private references(entityType: OcfEntityType, data: object): void {
    const { records, securities } = referencesOf(entityType, data);
    for (const { entityType: type, objectId: id } of records) {
      const record = this.record(type, id);
      if (entityType === 'stockReissuance' && record !== null) {
        this.epoch((this.data(record) as { stock_class_id: string }).stock_class_id);
      }
    }
    for (const securityId of securities) this.issuance(securityId, true);
  }

  /** The records that ended a stock security, with the issuances of what they wrote. */
  private consumers(securityId: string): void {
    for (const record of this.index.recordsNaming(securityId)) {
      const data = this.data(record);
      if (!this.events.of(record).consumed.has(securityId)) continue;
      this.give(record);
      this.outputs(record.entityType, record.objectId, data);
    }
  }

  /**
   * The classes that an event of the book carries a quantity of, for a correction the ledger allows only while none of
   * them is frozen: the event's sources with their issuances, and what it wrote.
   */
  private classesOf(record: RegisterRecord): void {
    if (this.shownClasses.has(record.contractId)) return;
    this.shownClasses.add(record.contractId);
    const { consumed, wrote } = this.events.of(record);
    for (const securityId of [...consumed, ...wrote]) {
      const issuance = this.issuance(securityId, false);
      if (issuance?.entityType === 'stockIssuance') this.epoch((issuance.data as OcfStockIssuance).stock_class_id);
    }
  }

  /** What shows each security a stock event names: its issuance, and the marks that say whether the event wrote it. */
  private outputs(entityType: OcfEntityType, id: string, data: object): void {
    const shown = `${entityType}:${id}`;
    if (this.shownOutputs.has(shown)) return;
    this.shownOutputs.add(shown);
    const key = objectKey(entityType, id);
    for (const securityId of outputSecurities(entityType, data)) {
      this.issuance(securityId, false);
      this.shard('retired_output', securityId);
      if (!isDerivedForm(this.index.context.cap_table_id, securityId)) this.shard('security', securityId);
    }
    if (namedBalance(entityType, data) !== null) this.shard('unwritten_balance', objectClaimId(key));
    if (namesAnyInstrument(entityType)) {
      for (const securityId of resultingSecurities(entityType, data)) {
        this.shard('unwritten_output', encodeFields([key.objectType, key.objectId, securityId]));
      }
    }
  }

  /** A record on a security that leaves it outstanding: its lot, or for an ended one what became of it. */
  private onSecurity(securityId: string): void {
    const active = this.state(securityId, false);
    if (active && !this.consumed.has(securityId)) return;
    const issuance = this.issuance(securityId, true);
    if (issuance?.entityType !== 'stockIssuance') return;
    this.epoch((issuance.data as OcfStockIssuance).stock_class_id);
    if (!active) this.consumers(securityId);
  }

  create(operation: UpdateOperation): void {
    const [event, ...outputs] = createdRecords(operation);
    if (event === undefined) return;
    this.createPlain(event);
    const { entityType, data } = event;
    if (NON_CONSUMING_TYPES.has(entityType)) {
      this.onSecurity((data as { security_id: string }).security_id);
      return;
    }
    const sources = consumedSecurities(entityType, data);
    if (sources.length === 0) return;
    const { cap_table_id: capTableId } = this.index.context;
    const key = objectKey(entityType, objectId(data));
    for (const securityId of sources) {
      this.state(securityId, true);
      const held = this.index.stateOf(securityId)?.state ?? this.recreated.get(securityId);
      const { hold_events_through: through, seq: heldSeq } = held ?? {};
      if (through === undefined || through === null || isDerivedForm(capTableId, key.objectId)) continue;
      const first = (heldSeq ?? 0) + 1;
      const last = first + (this.raised.get(securityId) ?? 0);
      for (let seq = first; seq <= last; seq += 1) {
        this.shard('hold_history_end', encodeFields([securityId, String(seq), through]));
      }
    }
    const written = new Set<string>();
    for (const output of outputs) {
      this.createPlain(output);
      const issuance = output.data as OcfStockIssuance;
      written.add(issuance.security_id);
      if (!isDerivedForm(capTableId, issuance.id)) this.shard('written_output', issuance.security_id);
    }
    const balance = namedBalance(entityType, data);
    if (balance !== null && !written.has(balance)) this.shard('unwritten_balance', objectClaimId(key));
    if (!namesAnyInstrument(entityType)) return;
    for (const securityId of resultingSecurities(entityType, data)) {
      if (written.has(securityId)) continue;
      this.shard('unwritten_output', encodeFields([key.objectType, key.objectId, securityId]));
      this.issuance(securityId, true);
    }
  }

  /**
   * An event that results in a lot too, with the mark that says it did not write it. The lot may then outlive the event
   * that wrote it: the ledger keeps it for the other one.
   */
  private sharer(securityId: string): void {
    let sharer = this.sharers.get(securityId);
    if (sharer === undefined) {
      sharer =
        this.index.recordsNaming(securityId).find((record) => {
          const { entityType, objectId: id } = record;
          if (!namesAnyInstrument(entityType) || this.deleted.has(`${entityType}:${id}`)) return false;
          return (
            this.events.of(record).namedOnly.has(securityId) &&
            resultingSecurities(entityType, this.data(record)).includes(securityId)
          );
        }) ?? null;
      this.sharers.set(securityId, sharer);
    }
    if (sharer === null) return;
    this.give(sharer);
    const { objectType } = objectKey(sharer.entityType, sharer.objectId);
    this.shard('unwritten_output', encodeFields([objectType, sharer.objectId, securityId]));
  }

  /** What a correction of a stock issuance reads: its lot, what consumed it, what wrote it and its marks. */
  private correctedIssuance(data: OcfStockIssuance): void {
    const { security_id: securityId, stock_class_id: stockClassId } = data;
    this.state(securityId, false);
    this.epoch(stockClassId);
    this.shard('security', securityId);
    for (const mark of ['hold_history', 'settlement_history', 'written_output', 'retired_output'] as const) {
      this.shard(mark, securityId);
    }
    this.consumers(securityId);
    for (const record of this.index.recordsNaming(securityId)) {
      const { outputs, namedOnly } = this.events.of(record);
      // One that only named the lot has no part in it, and there may be many
      if (!outputs.has(securityId) || namedOnly.has(securityId)) continue;
      this.give(record);
      this.classesOf(record);
      this.outputs(record.entityType, record.objectId, this.data(record));
    }
  }

  /** What a correction of any record reads besides the record itself. */
  private corrected(entityType: OcfEntityType, id: string, data: object): void {
    if (entityType === 'stockIssuance') {
      this.correctedIssuance(data as OcfStockIssuance);
      return;
    }
    if (ISSUANCE_TYPES.has(entityType)) this.shard('security', (data as OcfStockIssuance).security_id);
    if (entityType === 'stockClass') {
      this.epoch(id);
      this.shard('class_settlement_history', id);
    }
    if (entityType === 'stockClassSplit') this.epoch((data as OcfStockIssuance).stock_class_id);
    const onLot = NON_CONSUMING_TYPES.has(entityType) ? [(data as { security_id: string }).security_id] : [];
    for (const securityId of [...onLot, ...consumedSecurities(entityType, data)]) {
      this.state(securityId, false);
      const issuance = this.issuance(securityId, false);
      if (issuance === null) {
        this.shard('security', securityId);
        this.shard('retired_output', securityId);
      } else if (issuance.entityType === 'stockIssuance') {
        this.epoch((issuance.data as OcfStockIssuance).stock_class_id);
      }
    }
    const written = outputSecurities(entityType, data);
    if (written.length === 0) return;
    this.outputs(entityType, id, data);
    for (const securityId of written) {
      this.shard('written_output', securityId);
      if (this.deleted.has(`${entityType}:${id}`)) this.sharer(securityId);
      const issuance = this.issuance(securityId, false);
      if (issuance?.entityType === 'stockIssuance') {
        this.epoch((issuance.data as OcfStockIssuance).stock_class_id);
      }
    }
  }

  correct(entityType: OcfEntityType, id: string, next: object | null): void {
    const record = this.record(entityType, id);
    if (record === null) return;
    const data = this.data(record);
    this.corrected(entityType, id, data);
    if (next === null) {
      this.shard('object', objectClaimId(objectKey(entityType, id)));
      return;
    }
    this.references(entityType, next);
    this.corrected(entityType, id, next);
    if (entityType !== 'stockIssuance') return;
    const { security_id: securityId, stock_class_id: stockClassId } = data as OcfStockIssuance;
    if (stockClassId === (next as OcfStockIssuance).stock_class_id) return;
    // A source of a consolidation keeps its class while that of the result is frozen
    for (const named of this.index.recordsNaming(securityId)) {
      if (this.events.of(named).consumed.has(securityId)) this.classesOf(named);
    }
  }

  setState(state: StateRestatement): void {
    const { security_id: securityId, seq, hold_events_through: through } = state;
    this.state(securityId, false);
    this.epoch(state.stock_class_id);
    this.record('stockIssuance', state.origin_transaction_id);
    if (this.index.stateOf(securityId) === null) this.recreated.set(securityId, state);
    if (seq === undefined || seq === null) return;
    this.shard('hold_history', securityId);
    this.shard('settlement_history', securityId);
    if (through !== undefined && through !== null) {
      this.shard('hold_history_end', encodeFields([securityId, String(seq), through]));
    }
  }

  withdrawSplit(stockClassId: string): void {
    this.epoch(stockClassId);
    const splitId = this.index.epochOf(stockClassId)?.epoch.split_window?.split_id;
    if (splitId === undefined) return;
    this.record('stockClassSplit', splitId);
    this.shard('object', objectClaimId(objectKey('stockClassSplit', splitId)));
  }

  private splitClaims(entityType: OcfEntityType, id: string, splitId: string): void {
    const key = objectKey(entityType, id);
    const claim = encodeFields([key.objectType, key.objectId, splitId]);
    this.shard('split_scaled', claim);
    this.shard('split_stated', claim);
  }

  /** A split's ratio: one the class's epoch has recorded, or one this update records. */
  private splitRatio(stockClassId: string, splitId: string): SplitRatio | undefined {
    const recorded = this.index.epochOf(stockClassId)?.epoch.splits.find((split) => split.split_id === splitId);
    return recorded?.ratio ?? this.createdSplits.get(splitId);
  }

  private splitOffsetMark(issuanceId: string, splitId: string, stockClassId: string, offset: string): void {
    const ratio = this.splitRatio(stockClassId, splitId);
    if (ratio === undefined) return;
    const { objectType } = objectKey('stockIssuance', issuanceId);
    this.shard('split_offset', encodeFields([objectType, issuanceId, splitId, showOffset(splitOffset(ratio, offset))]));
  }

  /** The origin issuance whose units a settlement reads, with its split claims and its offset mark. */
  private origin(issuanceId: string, splitId: string, offset: string): string | null {
    const record = this.record('stockIssuance', issuanceId);
    if (record === null) return null;
    const { stock_class_id: stockClassId } = this.data(record) as OcfStockIssuance;
    this.epoch(stockClassId);
    this.splitClaims('stockIssuance', issuanceId, splitId);
    this.splitOffsetMark(issuanceId, splitId, stockClassId, offset);
    return stockClassId;
  }

  /** What shows no event dated before the split took an issuance's shares: its state, or what became of it. */
  private settledIssuance(issuanceId: string, splitId: string, offset: string): void {
    const record = this.record('stockIssuance', issuanceId);
    if (record === null) return;
    const { security_id: securityId } = this.data(record) as OcfStockIssuance;
    this.origin(issuanceId, splitId, offset);
    this.state(securityId, false);
    for (const named of this.index.recordsNaming(securityId)) {
      if (named.entityType === 'vestingAcceleration') this.give(named);
    }
    this.consumers(securityId);
  }

  /** The stock events that name the security of an issuance as their output, but for those that only name it. */
  private writersOf(issuanceId: string): OcfObjectKey[] {
    const record = this.index.record('stockIssuance', issuanceId);
    if (record === null) return [];
    const { security_id: securityId } = this.data(record) as OcfStockIssuance;
    return this.index
      .recordsNaming(securityId)
      .filter((named) => {
        const { outputs, namedOnly } = this.events.of(named);
        return outputs.has(securityId) && !namedOnly.has(securityId);
      })
      .map(({ entityType, objectId: id }) => objectKey(entityType, id));
  }

  /** A stock event a settlement reads: the event, its sources' issuances and all it names. */
  private settledEvent(
    event: OcfObjectKey
  ): { record: RegisterRecord; entityType: OcfEntityType; data: object } | null {
    const type = event.objectType as OcfReadableObjectType;
    const entityType: OcfEntityType | undefined = OCF_OBJECT_TYPE_TO_ENTITY_TYPE[type];
    const record = this.record(entityType, event.objectId);
    if (record === null) return null;
    const data = this.data(record);
    // Around one wide event it is asked for again with each of its outputs
    if (!this.settledEvents.has(record.contractId)) {
      this.settledEvents.add(record.contractId);
      for (const securityId of consumedSecurities(entityType, data)) this.issuance(securityId, true);
      this.outputs(entityType, event.objectId, data);
    }
    return { record, entityType, data };
  }

  splitUnits(operation: SplitUnitsOperation): void {
    switch (operation.kind) {
      case 'splitUnitsIssuance':
        this.settledIssuance(operation.issuanceId, operation.splitId, '0');
        if (operation.writtenBy !== undefined && operation.writtenBy !== null) {
          this.settledEvent(operation.writtenBy.event);
        }
        // Shown the event that wrote the issuance, the ledger refuses to settle it as a root when it is the event's
        this.writersOf(operation.issuanceId).forEach((event) => this.settledEvent(event));
        return;
      case 'splitUnitsEvent': {
        const { splitId, event, originIssuanceIds, originOffsets, outputIssuanceIds } = operation;
        const [stockClassId] = originIssuanceIds
          .map((issuanceId, place) => this.origin(issuanceId, splitId, originOffsets[place] ?? '0'))
          .filter((origin) => origin !== null);
        const settled = this.settledEvent(event);
        if (settled === null || stockClassId === undefined) return;
        this.splitClaims(settled.entityType, event.objectId, splitId);
        const ratio = this.splitRatio(stockClassId, splitId);
        if (ratio === undefined) return;
        const offsets = outputOffsets(ratio, settled, originOffsets[0] ?? '0', (securityId) => {
          if (this.events.of(settled.record).namedOnly.has(securityId)) return null;
          const issuance = this.issuance(securityId, false);
          if (issuance?.entityType !== 'stockIssuance') return null;
          const data = issuance.data as OcfStockIssuance;
          return { id: data.id, quantity: data.stock_class_id === stockClassId ? data.quantity : '0' };
        });
        for (const issuanceId of outputIssuanceIds) {
          this.settledIssuance(issuanceId, splitId, offsets.get(issuanceId) ?? '0');
        }
        return;
      }
      case 'splitUnitsHold':
        this.record('stockHold', operation.holdId);
        this.origin(operation.originIssuanceId, operation.splitId, operation.originOffset);
        this.splitClaims('stockHold', operation.holdId, operation.splitId);
        return;
      case 'splitUnitsState': {
        const { securityId, splitId, offset } = operation;
        this.state(securityId, true);
        const state = this.index.stateOf(securityId)?.state;
        if (state === undefined) return;
        this.origin(state.origin_transaction_id, splitId, offset);
        for (const hold of state.holds) {
          if (hold.hold_type !== 'REGISTER_SETTLEMENT') continue;
          this.record('stockHold', hold.hold_id);
          this.splitClaims('stockHold', hold.hold_id, splitId);
        }
      }
    }
  }

  /** A shard a pre-split names by its exact prefix. */
  shardAt(prefix: string): void {
    const shard = this.index.shardAt(prefix);
    if (shard === null) this.miss('shard', prefix);
    else this.shards.add(shard.contractId);
  }

  /** The marks a hold on a security writes: its first hold, and its first settlement hold in the class. */
  holdMarks(securityId: string, settles: boolean): void {
    const state = this.index.stateOf(securityId)?.state;
    if (state === undefined) return;
    if (state.hold_events_through === null) this.shard('hold_history', securityId);
    if (settles && !state.settlement_history) {
      this.shard('settlement_history', securityId);
      this.shard('class_settlement_history', state.stock_class_id);
    }
  }
}

/**
 * The inputs of a `CapTable_Update`, from its book's key index at the update's submission.
 *
 * The index must hold record payloads (read without `retainPayloads: false`) where the update corrects a record or
 * writes on a security whose lot has ended.
 */
export function resolveUpdateInputs(index: RegisterIndex, operations: readonly UpdateOperation[]): ResolvedInputs {
  return resolveInputs(index, operations, new BookEvents(index));
}

/** {@link resolveUpdateInputs} for several updates of one book, which share what they learn of its events. */
export function resolveInputs(
  index: RegisterIndex,
  operations: readonly UpdateOperation[],
  events: BookEvents
): ResolvedInputs {
  const collector = new InputCollector(index, operations, events);
  operations.forEach((operation, operationIndex) => {
    collector.operationIndex = operationIndex;
    switch (operation.kind) {
      case 'vestingSnapshot':
        collector.state(operation.securityId, true);
        return;
      case 'preSplitShard':
        collector.shardAt(operation.prefix);
        return;
      case 'edit':
        collector.correct(operation.type, operation.data.id, operation.data);
        return;
      case 'delete':
        collector.correct(operation.type, operation.objectId, null);
        return;
      case 'setState':
        collector.setState(operation.state);
        return;
      case 'endState':
        collector.state(operation.securityId, true);
        return;
      case 'freezeClass':
      case 'unfreezeClass':
        collector.epoch(operation.stockClassId);
        return;
      case 'withdrawSplit':
        collector.withdrawSplit(operation.stockClassId);
        return;
      case 'splitUnitsIssuance':
      case 'splitUnitsEvent':
      case 'splitUnitsHold':
      case 'splitUnitsState':
        collector.splitUnits(operation);
        return;
      case 'record':
      case 'stockTransfer':
      case 'stockCancellation':
      case 'stockRepurchase':
      case 'stockConversion':
      case 'stockReissuance':
      case 'stockConsolidation':
      default:
        collector.create(operation);
    }
  });
  return collector.result();
}

/** The inputs of a `CapTable_PlaceHolds`: each lot's state and epoch, and the marks its first hold writes. */
export function resolvePlaceHoldsInputs(
  index: RegisterIndex,
  holdType: 'REGISTER_SETTLEMENT' | 'STOP_TRANSFER',
  lots: ReadonlyArray<Pick<PlaceHoldLot, 'security_id'>>
): ResolvedInputs {
  const collector = new InputCollector(index);
  lots.forEach((lot, place) => {
    collector.operationIndex = place;
    collector.state(lot.security_id, true);
    collector.holdMarks(lot.security_id, holdType === 'REGISTER_SETTLEMENT');
  });
  return collector.result();
}

/** The inputs of a `CapTable_CancelHolds`: each lot's state and epoch. */
export function resolveCancelHoldsInputs(
  index: RegisterIndex,
  holds: ReadonlyArray<{ security_id: string }>
): ResolvedInputs {
  const collector = new InputCollector(index);
  holds.forEach((hold, place) => {
    collector.operationIndex = place;
    collector.state(hold.security_id, true);
  });
  return collector.result();
}

/**
 * The inputs of a `CapTable_Settle`: each lot's state and epoch, and the shard a new buyer's stakeholder is claimed
 * in. Everything a settlement writes itself takes a derived ID, which claims nothing.
 */
export function resolveSettleInputs(
  index: RegisterIndex,
  buyer: SettleBuyer,
  lots: readonly SettleLot[]
): ResolvedInputs {
  const collector = new InputCollector(index);
  lots.forEach((lot, place) => {
    collector.operationIndex = place;
    collector.state(lot.kind === 'draw' ? lot.lot.security_id : lot.hold.security_id, true);
  });
  if (buyer.kind === 'new') {
    collector.shard('object', objectClaimId(objectKey('stakeholder', buyer.stakeholder.id)));
  }
  return collector.result();
}
