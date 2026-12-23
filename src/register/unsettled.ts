/**
 * What a split left unsettled, which must be nothing before its class is unfrozen.
 *
 * A split may be recorded after records dated on or after it. While its window is open, the `splitUnits*` operations
 * bring those into the units of the split. The ledger settles each of them at most once but cannot list records, so it
 * leaves to its writer to see that none was left out: a record left behind stays in the wrong units unnoticed, and a
 * lot left behind refuses its next event. This is the completeness check of the contract's README.
 */

import { OcpErrorCodes } from '../errors/codes';
import { OcpValidationError } from '../errors/OcpValidationError';
import { ENTITY_REGISTRY } from '../functions/OpenCapTable/capTable/batchTypes';
import type { OcfEntityType, OcfReadableObjectType } from '../functions/OpenCapTable/capTable/entityTypes';
import type { OcfStockClassSplit, OcfStockHold, OcfStockIssuance, OcfValuation } from '../types/native';
import type {
  RegisterRecord,
  SplitRatio,
  UnfreezeClassOperation,
  UpdateOperation,
  ValuationUnits,
} from '../types/register';
import type { Claims } from './claims';
import { BookEvents } from './events';
import { encodeFields } from './ids';
import { divRatioHalfEven, toUnits, wholeRatio } from './numeric';
import { consumedSecurities } from './references';
import type { RegisterIndex } from './registerIndex';
import { outputOffsets, partitionsSource, showOffset } from './splitUnits';

/** Something of a stock class that a split's window leaves in units that nothing vouches for. */
export interface UnsettledItem {
  /**
   * - `record`: a record dated on or after the split that no operation settled
   * - `output`: an issuance that an event dated before the split wrote, settled on its own and not through the event
   * - `valuation`: a valuation effective on or after the split, not declared, or not at the price its units ask for
   * - `state`: a lot that has not taken every split dated on or before its last event
   */
  kind: 'record' | 'output' | 'valuation' | 'state';
  stockClassId: string;
  splitId: string;
  /** The type of the record; `null` for a lot */
  objectType: OcfReadableObjectType | null;
  /** The object ID of the record; for a lot, its security ID */
  id: string;
}

const REMEDIES: Readonly<Record<UnsettledItem['kind'], string>> = {
  record: 'is not settled',
  output: 'is not settled through the event that wrote it',
  valuation: 'is not declared with its price',
  state: 'has not taken the split',
};

/** One line naming something unsettled. */
export function describeUnsettled({ kind, objectType, id }: UnsettledItem): string {
  return `${objectType ?? 'the lot of security'} ${id} ${REMEDIES[kind]}`;
}

/** The records that carry a quantity of the class of a security they are on. */
const QUANTITY_EVENTS = [
  'stockTransfer',
  'stockCancellation',
  'stockRepurchase',
  'stockConversion',
  'stockReissuance',
  'stockConsolidation',
  'vestingAcceleration',
  'stockHold',
] as const satisfies readonly OcfEntityType[];

interface Split {
  id: string;
  date: string;
  ratio: SplitRatio;
}

/** A split's open window on a class. */
interface Window extends Split {
  /** Whether the update itself recorded the split, so that the index still holds the book from before it */
  isOpenedHere: boolean;
}

/**
 * Refuse to judge a split's window on a book with contracts the reader could not admit: any of them may be a record or a
 * lot of the class, which would then stay in the wrong units unnoticed.
 *
 * @throws OcpValidationError with the classification `register_unreadable`
 */
export function requireReadable(index: RegisterIndex): void {
  const unreadable = index.unreadableContracts();
  const [first] = unreadable;
  if (first === undefined) return;
  const more = unreadable.length > 1 ? ` (and ${unreadable.length - 1} more)` : '';
  throw new OcpValidationError(
    'index',
    `What a split left unsettled cannot be known while the book holds contracts this SDK cannot read: ${first.contractId}: ${first.message}${more}`,
    {
      code: OcpErrorCodes.SCHEMA_MISMATCH,
      classification: 'register_unreadable',
      receivedValue: unreadable.map(({ contractId }) => contractId),
    }
  );
}

const claimOf = (objectType: string, objectId: string, splitId: string): string =>
  encodeFields([objectType, objectId, splitId]);

/** Follows the operations of one update up to each unfreeze. */
class SplitWindows {
  private readonly events: BookEvents;
  private readonly claims: Claims;
  /** The window each class has after the operations so far, where they changed it */
  private readonly windows = new Map<string, Window | null>();
  /** The splits the update recorded and did not withdraw */
  private readonly recorded = new Map<string, OcfStockClassSplit>();
  private readonly withdrawn = new Set<string>();
  /** What the update settled so far, by claim: on its own, or with something else */
  private readonly settled = new Map<string, 'alone' | 'along'>();
  /** How many splits the update made each lot take */
  private readonly taken = new Map<string, number>();
  /** The valuations the update edited, or deleted (`null`) */
  private readonly valuations = new Map<string, OcfValuation | null>();

  private readonly offsets = new Map<string, ReadonlyMap<string, string>>();

  constructor(private readonly index: RegisterIndex) {
    this.events = new BookEvents(index);
    this.claims = this.events.claims;
  }

  private data<Data extends object>(record: RegisterRecord): Data {
    if (record.data === null) {
      throw new OcpValidationError(
        'index',
        'Only the records show what a split left unsettled: read the book without `retainPayloads: false`',
        { code: OcpErrorCodes.REQUIRED_FIELD_MISSING, expectedType: 'an index read with record payloads' }
      );
    }
    // The caller names the data of the record's own entity kind.
    return record.data as unknown as Data;
  }

  private windowOf(stockClassId: string): Window | null {
    const changed = this.windows.get(stockClassId);
    if (changed !== undefined) return changed;
    const epoch = this.index.epochOf(stockClassId)?.epoch;
    const split = epoch?.splits.find(({ split_id: id }) => id === epoch.split_window?.split_id);
    return split === undefined
      ? null
      : { id: split.split_id, date: split.date, ratio: split.ratio, isOpenedHere: false };
  }

  private splitsOf(stockClassId: string): Array<{ date: string }> {
    return [
      ...(this.index.epochOf(stockClassId)?.epoch.splits ?? []).filter(({ split_id: id }) => !this.withdrawn.has(id)),
      ...[...this.recorded.values()].filter(({ stock_class_id: id }) => id === stockClassId),
    ];
  }

  apply(operation: UpdateOperation): UnsettledItem[] {
    switch (operation.kind) {
      case 'record':
        if (operation.type === 'stockClassSplit') {
          const { id, date, split_ratio: ratio, stock_class_id: stockClassId } = operation.data;
          this.recorded.set(id, operation.data);
          this.windows.set(stockClassId, { id, date, ratio, isOpenedHere: true });
        }
        return [];
      case 'withdrawSplit': {
        const window = this.windowOf(operation.stockClassId);
        if (window !== null && !this.recorded.delete(window.id)) this.withdrawn.add(window.id);
        this.windows.set(operation.stockClassId, null);
        return [];
      }
      case 'splitUnitsIssuance':
        this.settled.set(claimOf('TX_STOCK_ISSUANCE', operation.issuanceId, operation.splitId), 'alone');
        return [];
      case 'splitUnitsEvent': {
        const { event, outputIssuanceIds, splitId } = operation;
        this.settled.set(claimOf(event.objectType, event.objectId, splitId), 'along');
        for (const id of outputIssuanceIds) this.settled.set(claimOf('TX_STOCK_ISSUANCE', id, splitId), 'along');
        return [];
      }
      case 'splitUnitsHold':
        this.settled.set(claimOf('TX_STOCK_HOLD', operation.holdId, operation.splitId), 'alone');
        return [];
      case 'splitUnitsState': {
        const { securityId, splitId } = operation;
        this.taken.set(securityId, (this.taken.get(securityId) ?? 0) + 1);
        for (const hold of this.index.stateOf(securityId)?.state.holds ?? []) {
          this.settled.set(claimOf('TX_STOCK_HOLD', hold.hold_id, splitId), 'along');
        }
        return [];
      }
      case 'edit':
        if (operation.type === 'valuation') this.valuations.set(operation.data.id, operation.data);
        return [];
      case 'delete':
        if (operation.type === 'valuation') this.valuations.set(operation.objectId, null);
        return [];
      case 'unfreezeClass': {
        const window = this.windowOf(operation.stockClassId);
        this.windows.set(operation.stockClassId, null);
        return window === null ? [] : this.unsettled(operation, window);
      }
      // The class is frozen while its split is settled: no other operation moves what its lists hold
      case 'stockTransfer':
      case 'stockCancellation':
      case 'stockRepurchase':
      case 'stockConversion':
      case 'stockReissuance':
      case 'stockConsolidation':
      case 'vestingSnapshot':
      case 'setState':
      case 'endState':
      case 'freezeClass':
      case 'preSplitShard':
        return [];
    }
  }

  private unsettled({ stockClassId, valuations }: UnfreezeClassOperation, window: Window): UnsettledItem[] {
    requireReadable(this.index);
    const found: UnsettledItem[] = [];
    const add = (kind: UnsettledItem['kind'], entityType: OcfEntityType | null, id: string): void => {
      const objectType = entityType === null ? null : ENTITY_REGISTRY[entityType].objectType;
      found.push({ kind, stockClassId, splitId: window.id, objectType, id });
    };
    // Dates come first: a split has few records dated on or after it, and only those are looked up.
    for (const record of this.index.recordsOf('stockIssuance')) {
      const issuance = this.data<OcfStockIssuance>(record);
      if (issuance.date < window.date || issuance.stock_class_id !== stockClassId) continue;
      if (!this.isSettled('stockIssuance', issuance.id, window)) add('record', 'stockIssuance', issuance.id);
      else if (this.isOffItsEvent(issuance, window)) add('output', 'stockIssuance', issuance.id);
    }
    for (const entityType of QUANTITY_EVENTS) {
      for (const record of this.index.recordsOf(entityType)) {
        const event = this.data<{ date: string; security_id?: string }>(record);
        if (event.date < window.date) continue;
        if (entityType === 'stockHold' && (event as OcfStockHold).hold_type !== 'REGISTER_SETTLEMENT') continue;
        const consumed = consumedSecurities(entityType, event);
        const sources = consumed.length === 0 && event.security_id !== undefined ? [event.security_id] : consumed;
        if (!sources.some((securityId) => this.classOf(securityId) === stockClassId)) continue;
        if (!this.isSettled(entityType, record.objectId, window)) add('record', entityType, record.objectId);
      }
    }
    const declared = new Map((valuations ?? []).map((valuation) => [valuation.valuationId, valuation]));
    for (const record of this.index.recordsOf('valuation')) {
      const before = this.data<OcfValuation>(record);
      const edited = this.valuations.get(before.id);
      const valuation = edited === undefined ? before : edited;
      if (valuation?.stock_class_id !== stockClassId || valuation.effective_date < window.date) continue;
      if (!this.isRestated(before, valuation, declared.get(before.id), window))
        add('valuation', 'valuation', before.id);
    }
    const splits = this.splitsOf(stockClassId);
    for (const { state } of this.index.statesOfClass(stockClassId)) {
      const due = splits.filter(({ date }) => date <= state.last_event_date).length;
      if (state.split_epoch + (this.taken.get(state.security_id) ?? 0) < due) add('state', null, state.security_id);
    }
    return found;
  }

  private classOf(securityId: string): string | undefined {
    const record = this.index.issuanceOf(securityId);
    return record?.entityType === 'stockIssuance' ? this.data<OcfStockIssuance>(record).stock_class_id : undefined;
  }

  private isSettled(entityType: OcfEntityType, id: string, window: Window): boolean {
    const claim = claimOf(ENTITY_REGISTRY[entityType].objectType, id, window.id);
    return this.settled.has(claim) || this.claims.has('split_scaled', claim) || this.claims.has('split_stated', claim);
  }

  /**
   * Whether a settled issuance was written by an event dated before the split and not settled as its output, which is
   * always scaled, at its place in the event's quantity. An event dated on or after the split is settled itself, and
   * with it all that it wrote.
   */
  private isOffItsEvent(issuance: OcfStockIssuance, window: Window): boolean {
    const claim = claimOf('TX_STOCK_ISSUANCE', issuance.id, window.id);
    if (this.settled.get(claim) === 'along') return false;
    const event = this.index.recordsNaming(issuance.security_id).find((record) => {
      if (record.entityType === 'stockIssuance') return false;
      const { consumed, outputs, namedOnly } = this.events.of(record);
      return (
        outputs.has(issuance.security_id) &&
        !namedOnly.has(issuance.security_id) &&
        this.data<{ date: string }>(record).date < window.date &&
        [...consumed].some((id) => this.classOf(id) === issuance.stock_class_id)
      );
    });
    if (event === undefined) return false;
    if (this.settled.has(claim) || !this.claims.has('split_scaled', claim)) return true;
    // A whole ratio scales a piece alike wherever it is.
    const atZero = encodeFields(['TX_STOCK_ISSUANCE', issuance.id, window.id, showOffset('0')]);
    if (wholeRatio(window.ratio) || !this.claims.has('split_offset', atZero)) return false;
    return this.pieceOffsets(issuance.stock_class_id, event, window).get(issuance.id) !== '0';
  }

  /**
   * The shares before each output of an event in its quantity, `0` where they are a multiple of the split's denominator,
   * so that they do not matter. The issuances before an output are scaled already, which makes theirs a multiple of the
   * numerator.
   */
  private pieceOffsets(
    stockClassId: string,
    record: RegisterRecord,
    { id: splitId, ratio: { numerator, denominator } }: Window
  ): ReadonlyMap<string, string> {
    const place = `${splitId}:${record.contractId}`;
    const known = this.offsets.get(place);
    if (known !== undefined) return known;
    const event = { entityType: record.entityType, data: this.data(record) };
    const { namedOnly } = this.events.of(record);
    const isPartitioned = partitionsSource(event.entityType, event.data);
    const offsets = outputOffsets(
      { numerator, denominator: isPartitioned ? numerator : denominator },
      event,
      '0',
      (securityId) => {
        const output = this.index.issuanceOf(securityId);
        if (output?.entityType !== 'stockIssuance' || namedOnly.has(securityId)) return null;
        const { id, quantity, stock_class_id: outputClass } = this.data<OcfStockIssuance>(output);
        // What went to another class left the lineage, and moves nothing in it
        return { id, quantity: outputClass === stockClassId ? quantity : '0' };
      }
    );
    this.offsets.set(place, offsets);
    return offsets;
  }

  /** Whether a valuation states its price in the units after the split, as far as its writer's word goes. */
  private isRestated(
    before: OcfValuation,
    after: OcfValuation,
    declared: ValuationUnits | undefined,
    { isOpenedHere, ratio }: Window
  ): boolean {
    if (declared === undefined) return false;
    const { mode, priceBefore } = declared;
    if (isOpenedHere && toUnits(before.price_per_share.amount) !== toUnits(priceBefore)) return false;
    const price = mode === 'stated' ? priceBefore : divRatioHalfEven(ratio, priceBefore);
    return toUnits(after.price_per_share.amount) === toUnits(price);
  }
}

/**
 * What each `unfreezeClass` of an update would leave unsettled, given the book as it stands before the update: the
 * four lists of the contract's completeness check. A class without an open split window has nothing to settle.
 *
 * @throws OcpValidationError when the index holds no record data (`retainPayloads: false`), or contracts of the book that
 * could not be read, for a class whose window closes
 */
export function findUnsettled(index: RegisterIndex, operations: readonly UpdateOperation[]): UnsettledItem[] {
  const windows = new SplitWindows(index);
  return operations.flatMap((operation) => windows.apply(operation));
}

const LISTED_ITEMS = 8;

/**
 * Refuse an update that unfreezes a class before everything its split reached is settled.
 *
 * @throws OcpValidationError with the classification `split_not_settled`, which names the first few items
 */
export function assertSettled(index: RegisterIndex, operations: readonly UpdateOperation[]): void {
  const items = findUnsettled(index, operations);
  const [first] = items;
  if (first === undefined) return;
  const named = items.slice(0, LISTED_ITEMS).map(describeUnsettled);
  const more = items.length > named.length ? `; and ${items.length - named.length} more` : '';
  throw new OcpValidationError(
    'operations',
    `Stock class ${first.stockClassId} stays frozen until split ${first.splitId} is settled: ${named.join('; ')}${more}`,
    {
      code: OcpErrorCodes.INVALID_FORMAT,
      classification: 'split_not_settled',
      receivedValue: named,
      context: { stockClassId: first.stockClassId, splitId: first.splitId, unsettled: items.length },
    }
  );
}
