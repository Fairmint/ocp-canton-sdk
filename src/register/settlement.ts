/**
 * How a split's window is settled, decided before the first settlement commits.
 *
 * A split may be recorded after records dated on or after it. While its window is open the `splitUnits*` operations
 * bring those into its units, and until the first of them commits the split can be withdrawn. After that it stands: a
 * record that cannot be settled then keeps its class frozen for good. So the whole settlement is planned from the book
 * first, with everything that would stop it: this is steps 2 and 3 of the writer procedure in the contract's README.
 *
 * Source: https://github.com/Fairmint/open-captable-protocol-daml/blob/main/OpenCapTable-v36/daml/Fairmint/OpenCapTable/SplitUnits.daml
 */

import { OcpErrorCodes } from '../errors/codes';
import { OcpValidationError } from '../errors/OcpValidationError';
import { ENTITY_REGISTRY } from '../functions/OpenCapTable/capTable/batchTypes';
import type { OcfEntityType, OcfReadableObjectType } from '../functions/OpenCapTable/capTable/entityTypes';
import type { OcfStockClassSplit, OcfStockHold, OcfStockIssuance } from '../types/native';
import type {
  OcfObjectKey,
  RecordedSplit,
  RegisterRecord,
  SplitMode,
  SplitRatio,
  SplitUnitsEventOperation,
  SplitUnitsHoldOperation,
  SplitUnitsIssuanceOperation,
  SplitUnitsStateOperation,
  StockSecurityState,
} from '../types/register';
import { maxDate, requireDate, todayUtc } from './dates';
import { BookEvents, type EventSecurities } from './events';
import { deriveId, isDerivedForm } from './ids';
import { DEFAULT_MAX_REQUEST_SIZE } from './limits';
import { floorMulDivAt, fromUnits, sameWholeRatio, toUnits, wholeRatio } from './numeric';
import { namedBalance, namesAnyInstrument, resultingSecurities } from './references';
import type { RegisterIndex } from './registerIndex';
import { estimateSize } from './requestSize';
import { scaleBalanceTranches, scaleQuantityAcross, splitsOnOrBefore } from './splits';
import { outputOffsets, splitOffset } from './splitUnits';
import { requireReadable } from './unsettled';
import { clampSchedule } from './vesting';

/** An operation that settles something for a split. */
export type SettlementOperation =
  SplitUnitsIssuanceOperation | SplitUnitsEventOperation | SplitUnitsHoldOperation | SplitUnitsStateOperation;

/** Why a split cannot stand on the book as it is. */
export interface SettlementProblem {
  /**
   * - `share_numbers`: a scaled issuance lists share numbers
   * - `crosses_classes`: a transfer wrote a lot of another class
   * - `mixed_classes`: a consolidation has sources in several classes
   * - `mixed_units`: a consolidation has sources in different units
   * - `floors_apart`: pieces of one quantity would round apart, as the ratio is no whole number
   * - `dated_across`: an event and a lot it wrote lie on the two sides of the split, in units that do not fit
   * - `earlier_event`: a record dated before the split is on a lot issued after it
   * - `shared_lot_units`: events in different units result in one lot
   * - `floors_to_zero`: a quantity or a whole vesting schedule would round to nothing
   * - `too_large`: a schedule exceeds what the ledger holds once scaled
   * - `out_of_date_order`: a later split was recorded first, and the two do not commute
   * - `output_without_issuance`: a lot an event wrote has no issuance
   * - `unbalanced_event`: an event did not take exactly what its source held
   * - `hold_drawn_after`: a hold placed before the split was drawn after it
   * - `hold_would_void`: a hold placed before a future split is open on a lot dated after it
   * - `state_not_current`: a lot misses another split than this one
   * - `scaled_unused`: an ID in `scaled` is of nothing that it scales
   * - `event_too_wide`: an event names so many lots that settling it is likely above the synchronizer's request size
   */
  kind:
    | 'share_numbers'
    | 'crosses_classes'
    | 'mixed_classes'
    | 'mixed_units'
    | 'floors_apart'
    | 'dated_across'
    | 'earlier_event'
    | 'shared_lot_units'
    | 'floors_to_zero'
    | 'too_large'
    | 'out_of_date_order'
    | 'output_without_issuance'
    | 'unbalanced_event'
    | 'hold_drawn_after'
    | 'hold_would_void'
    | 'state_not_current'
    | 'scaled_unused'
    | 'event_too_wide';
  /** The type of the record it is about; `null` for a lot */
  objectType: OcfReadableObjectType | null;
  /** The object ID of the record; for a lot, its security ID; for `scaled_unused`, the ID as given */
  id: string;
  message: string;
}

/** What {@link planSettlement} plans for. */
export interface SettlementOptions {
  /**
   * The object IDs of the issuances dated on or after the split whose figures are for shares before it, because their
   * writer did not know of the split. Any other that starts a lineage is taken as OCF reads it: in shares after it. An
   * issuance that an event of the class wrote follows its source, so name the one its lineage starts with. An ID that
   * leaves its shares as stated is a problem (`scaled_unused`)
   */
  scaled?: Iterable<string>;
  /** Today's date, against which a split is in the future (default: the current UTC date) */
  today?: string;
  /** The synchronizer's `maxRequestSize` (default `DEFAULT_MAX_REQUEST_SIZE`) */
  maxRequestSize?: number;
}

/** The settlement of a split's window. */
export interface SettlementPlan {
  /** Everything to settle, in the order the ledger takes it. Meaningful only without problems */
  operations: SettlementOperation[];
  /**
   * What stops the settlement. With one of these, do not record the split; if it is recorded, withdraw it, correct the
   * book by hand and record it again
   */
  problems: SettlementProblem[];
}

/** A quantity-bearing event on stock lots. */
const EVENT_TYPES = [
  'stockTransfer',
  'stockCancellation',
  'stockRepurchase',
  'stockConversion',
  'stockReissuance',
  'stockConsolidation',
  'vestingAcceleration',
] as const satisfies readonly OcfEntityType[];

/** How far a derived issuance ID's `seq` is looked for. Every event on a lot raises it by one. */
const MAX_SEQ_SEARCHED = 10_000;

/** The issuances an event names from which on its size is worth an estimate: some 100 KB, which any limit allows. */
const WIDE_EVENT = 50;

/** Nothing divides an event over updates, so its settlement has to fit into one. */
function findWideEvents(
  index: RegisterIndex,
  operations: readonly SettlementOperation[],
  maxRequestSize: number
): SettlementProblem[] {
  const events = new BookEvents(index);
  return operations.flatMap((operation): SettlementProblem[] => {
    if (operation.kind !== 'splitUnitsEvent') return [];
    if (operation.originIssuanceIds.length + operation.outputIssuanceIds.length < WIDE_EVENT) return [];
    const size = estimateSize(index, [operation], events);
    if (size <= maxRequestSize) return [];
    const { objectType, objectId } = operation.event;
    return [
      {
        kind: 'event_too_wide',
        objectType: objectType as OcfReadableObjectType,
        id: objectId,
        message: `Settling ${objectType} ${objectId} takes an estimated ${size} bytes in one update, above the request size of ${maxRequestSize}`,
      },
    ];
  });
}

interface StockEvent {
  record: RegisterRecord;
  key: OcfObjectKey;
  data: object;
  date: string;
  sources: string[];
  securities: EventSecurities;
}

interface Units {
  mode: SplitMode;
  offset: string;
}

const BEFORE_SPLIT: Units = { mode: 'scaled', offset: '0' };

const isOneToOne = ({ numerator, denominator }: SplitRatio): boolean => toUnits(numerator) === toUnits(denominator);

class SettlementPlanner {
  readonly operations: SettlementOperation[] = [];
  readonly problems: SettlementProblem[] = [];
  private readonly bookEvents: BookEvents;
  /** The class's other splits, in date order */
  private readonly others: RecordedSplit[];
  private readonly isWhole: boolean;
  /** The units each issuance was settled in; `null` for one that a problem keeps from being settled */
  private readonly settled = new Map<string, Units | null>();
  private readonly writers = new Map<string, StockEvent | null>();
  private readonly events = new Map<string, StockEvent>();
  /** For each lot looked at, an issuance its lineage starts with */
  private readonly roots = new Map<string, OcfStockIssuance>();

  constructor(
    private readonly index: RegisterIndex,
    private readonly split: OcfStockClassSplit,
    private readonly scaled: ReadonlySet<string>,
    private readonly today: string
  ) {
    this.bookEvents = new BookEvents(index);
    this.isWhole = wholeRatio(split.split_ratio);
    this.others = (index.epochOf(split.stock_class_id)?.epoch.splits ?? []).filter(
      ({ split_id: id }) => id !== split.id
    );
  }

  private data<Data extends object>(record: RegisterRecord): Data {
    if (record.data === null) {
      throw new OcpValidationError(
        'index',
        'Only the records show what a split settles: read the book without `retainPayloads: false`',
        { code: OcpErrorCodes.REQUIRED_FIELD_MISSING, expectedType: 'an index read with record payloads' }
      );
    }
    return record.data as unknown as Data;
  }

  private problem(kind: SettlementProblem['kind'], record: OcfObjectKey | string, message: string): void {
    const [objectType, id] =
      typeof record === 'string' ? [null, record] : [record.objectType as OcfReadableObjectType, record.objectId];
    this.problems.push({ kind, objectType, id, message });
  }

  private issuance(securityId: string): OcfStockIssuance | null {
    const record = this.index.issuanceOf(securityId);
    return record?.entityType === 'stockIssuance' ? this.data<OcfStockIssuance>(record) : null;
  }

  private isInClass(securityId: string): boolean {
    return this.issuance(securityId)?.stock_class_id === this.split.stock_class_id;
  }

  private eventOf(record: RegisterRecord): StockEvent {
    const known = this.events.get(record.contractId);
    if (known !== undefined) return known;
    const data = this.data<{ date: string; security_id?: string }>(record);
    const securities = this.bookEvents.of(record);
    const consumed = [...securities.consumed];
    const sources = consumed.length === 0 && data.security_id !== undefined ? [data.security_id] : consumed;
    const key = { objectType: ENTITY_REGISTRY[record.entityType].objectType, objectId: record.objectId };
    const event = { record, key, data, date: data.date, sources, securities };
    this.events.set(record.contractId, event);
    return event;
  }

  /** The securities an event wrote: its results in order, then its balance. */
  private written({ record, data, securities: { wrote } }: StockEvent): string[] {
    const balance = namedBalance(record.entityType, data);
    if (balance === null || !wrote.has(balance)) return [...wrote];
    return [...[...wrote].filter((id) => id !== balance), balance];
  }

  /** The event that wrote a security, or `null` for a primary issuance's. */
  private writerOf(securityId: string): StockEvent | null {
    const known = this.writers.get(securityId);
    if (known !== undefined) return known;
    let writer: StockEvent | null = null;
    for (const record of this.index.recordsNaming(securityId)) {
      if (!this.bookEvents.of(record).wrote.has(securityId)) continue;
      writer = this.eventOf(record);
      break;
    }
    this.writers.set(securityId, writer);
    return writer;
  }

  private isAfter(date: string): boolean {
    return date >= this.split.date;
  }

  plan(): SettlementPlan {
    const events = this.eventsToSettle();
    this.settleRoots();
    for (const event of events) this.settleEvent(event);
    this.settleHolds();
    this.settleStates();
    this.checkSharedLots();
    this.checkScaledIds();
    return { operations: this.operations, problems: this.problems };
  }

  /** The events that carry a quantity of the class and were written on, or wrote, something dated after the split. */
  private eventsToSettle(): StockEvent[] {
    const events: StockEvent[] = [];
    for (const entityType of EVENT_TYPES) {
      for (const record of this.index.recordsOf(entityType)) {
        const event = this.eventOf(record);
        if (!event.sources.some((securityId) => this.isInClass(securityId))) continue;
        const isDue =
          this.isAfter(event.date) ||
          this.written(event).some((securityId) => {
            const issuance = this.issuance(securityId);
            return issuance?.stock_class_id === this.split.stock_class_id && this.isAfter(issuance.date);
          });
        if (isDue) events.push(event);
      }
    }
    return this.sourcesFirst(events);
  }

  /** The events in creation order, each after the ones that wrote its sources (a correction creates a record anew). */
  private sourcesFirst(events: readonly StockEvent[]): StockEvent[] {
    const due = new Map(events.map((event) => [event.record.contractId, event]));
    const created = [...events].sort((a, b) => a.record.createdOffset - b.record.createdOffset);
    const ordered: StockEvent[] = [];
    const visited = new Set<string>();
    for (const start of created) {
      const stack: Array<{ event: StockEvent; isReady: boolean }> = [{ event: start, isReady: false }];
      for (let step = stack.pop(); step !== undefined; step = stack.pop()) {
        const { event, isReady } = step;
        if (isReady) {
          ordered.push(event);
          continue;
        }
        if (visited.has(event.record.contractId)) continue;
        visited.add(event.record.contractId);
        stack.push({ event, isReady: true });
        for (const securityId of event.sources) {
          const writer = this.writerOf(securityId);
          const before = writer === null ? undefined : due.get(writer.record.contractId);
          if (before !== undefined) stack.push({ event: before, isReady: false });
        }
      }
    }
    return ordered;
  }

  private settleRoots(): void {
    const { stock_class_id: stockClassId, id: splitId } = this.split;
    for (const record of this.index.recordsOf('stockIssuance')) {
      const issuance = this.data<OcfStockIssuance>(record);
      if (issuance.stock_class_id !== stockClassId || !this.isAfter(issuance.date)) continue;
      const writer = this.writerOf(issuance.security_id);
      const classes = new Set((writer?.sources ?? []).map((source) => this.issuance(source)?.stock_class_id));
      if (writer !== null && classes.size > 1) {
        this.mixedClasses(writer);
        this.settled.set(issuance.id, null);
        continue;
      }
      if (writer !== null && classes.has(stockClassId)) continue;
      const mode: SplitMode = this.scaled.has(issuance.id) ? 'scaled' : 'stated';
      this.operations.push({
        kind: 'splitUnitsIssuance',
        splitId,
        issuanceId: issuance.id,
        mode,
        ...(writer === null ? {} : { writtenBy: { event: writer.key, sourceSeq: this.sourceSeq(writer, issuance) } }),
      });
      this.settleIssuance(issuance, { mode, offset: '0' });
    }
  }

  private mixedClasses({ key }: StockEvent): void {
    if (this.problems.some(({ kind, id }) => kind === 'mixed_classes' && id === key.objectId)) return;
    this.problem('mixed_classes', key, `${name(key)} has sources in several stock classes`);
  }

  /** The `seq` its first source had when an event wrote an issuance under a derived ID; 0 for any other. */
  private sourceSeq(event: StockEvent, issuance: OcfStockIssuance): number {
    const { cap_table_id: capTableId } = this.index.context;
    const [securityId] = event.sources;
    if (securityId === undefined || !isDerivedForm(capTableId, issuance.id)) return 0;
    const isBalance = namedBalance(event.record.entityType, event.data) === issuance.security_id;
    const place = resultingSecurities(event.record.entityType, event.data).indexOf(issuance.security_id);
    const role = isBalance ? 'balance_issuance' : 'resulting_issuance';
    for (let seq = 0; seq < MAX_SEQ_SEARCHED; seq += 1) {
      if (deriveId({ capTableId, securityId, seq, role, index: isBalance ? 0 : place }) === issuance.id) return seq;
    }
    return 0;
  }

  private settleIssuance(issuance: OcfStockIssuance, units: Units): void {
    this.settled.set(issuance.id, units);
    const key: OcfObjectKey = { objectType: 'TX_STOCK_ISSUANCE', objectId: issuance.id };
    this.checkEarlierEvents(issuance, units);
    if (units.mode === 'stated') return;
    if ((issuance.share_numbers_issued ?? []).length > 0) {
      this.problem('share_numbers', key, `${name(key)} lists share numbers, which a split cannot rescale`);
    }
    this.checkDateOrder(key, issuance.date, issuance.share_price.amount);
    this.checkFloor(key, issuance.quantity, units.offset);
    const { vestings = [] } = issuance;
    if (vestings.length === 0) return;
    try {
      const scaled = scaleBalanceTranches(this.split.split_ratio, units.offset, vestings);
      if (scaled.length === 0 && clampSchedule(issuance.quantity, vestings).length > 0) {
        this.problem('floors_to_zero', key, `Every vesting tranche of ${name(key)} would round to nothing`);
      }
    } catch (error) {
      if (!(error instanceof OcpValidationError)) throw error;
      this.problem('too_large', key, `The vesting tranches of ${name(key)} are too many shares once scaled`);
    }
  }

  /**
   * A record dated before the split is read on its own, in shares before it. On a lot issued after the split that
   * agrees only when the lot's figures were in those shares too, and round as the record's do.
   */
  private checkEarlierEvents(issuance: OcfStockIssuance, { mode, offset }: Units): void {
    if (mode === 'scaled' && (this.isWhole || splitOffset(this.split.split_ratio, offset) === '0')) return;
    for (const record of this.index.recordsNaming(issuance.security_id)) {
      const { entityType } = record;
      if (!(EVENT_TYPES as readonly OcfEntityType[]).includes(entityType)) continue;
      const event = this.eventOf(record);
      const { consumed } = event.securities;
      const isOnLot =
        consumed.size > 0 ? consumed.has(issuance.security_id) : event.sources.includes(issuance.security_id);
      if (this.isAfter(event.date) || !isOnLot) continue;
      if (entityType === 'vestingAcceleration') {
        const vests = (issuance.vestings ?? []).length > 0 || issuance.vesting_terms_id !== undefined;
        if (mode === 'scaled' || !vests) continue;
      }
      if (entityType === 'stockReissuance' || entityType === 'stockConsolidation') {
        // It carries no quantity itself, but what it became does, a lot it only named included
        const reads = resultingSecurities(entityType, event.data).some((securityId) => {
          const result = this.issuance(securityId);
          return result?.stock_class_id === issuance.stock_class_id && !this.isAfter(result.date);
        });
        if (!reads) continue;
      }
      this.problem(
        'earlier_event',
        event.key,
        `${name(event.key)} is dated before the split and on security ${issuance.security_id}, issued on or after it: the split would apply to one in other units than to the other`
      );
    }
  }

  /** Two splits taken out of date order give the same shares only as whole numbers, and prices rarely even then. */
  private checkDateOrder(record: OcfObjectKey | string, date: string, price: string | null): void {
    const { split_ratio: ratio } = this.split;
    for (const later of this.others) {
      if (later.date <= this.split.date || later.date > date) continue;
      const commutes =
        this.isWhole &&
        wholeRatio(later.ratio) &&
        (price === null ||
          toUnits(price) === 0n ||
          isOneToOne(ratio) ||
          isOneToOne(later.ratio) ||
          sameWholeRatio(ratio, later.ratio));
      if (commutes) continue;
      this.problem(
        'out_of_date_order',
        record,
        `${name(record)} already took split ${later.split_id} of ${later.date}, which is dated later and was recorded first: record this split on or after that date, or rebuild the book in date order`
      );
      return;
    }
  }

  private checkFloor(record: OcfObjectKey | string, quantity: string, offset: string): void {
    if (toUnits(quantity) <= 0n) return;
    const { numerator, denominator } = this.split.split_ratio;
    try {
      const base = splitOffset(this.split.split_ratio, offset);
      if (toUnits(floorMulDivAt(base, quantity, numerator, denominator)) > 0n) return;
      this.problem(
        'floors_to_zero',
        record,
        `${name(record)} holds ${quantity}, which the split would round to nothing`
      );
    } catch (error) {
      if (!(error instanceof OcpValidationError)) throw error;
      this.problem('too_large', record, `${name(record)} is too many shares once scaled`);
    }
  }

  /** The units of a source, from the issuance that started its lot. */
  private unitsOf({ id, date }: OcfStockIssuance): Units | null {
    return this.isAfter(date) ? (this.settled.get(id) ?? null) : BEFORE_SPLIT;
  }

  private settleEvent(event: StockEvent): void {
    const { stock_class_id: stockClassId, id: splitId, split_ratio: ratio } = this.split;
    const { key, sources, record } = event;
    const { entityType } = record;
    const origins = sources.map((securityId) => this.issuance(securityId));
    const outputs = this.written(event).map((securityId) => ({ securityId, issuance: this.issuance(securityId) }));
    const inClass = outputs.flatMap(({ issuance }) => (issuance?.stock_class_id === stockClassId ? [issuance] : []));
    // Whatever stops the event leaves the units of its outputs open, so that nothing after it is blamed too
    const stop = (): void => {
      for (const { id, date } of inClass) if (this.isAfter(date)) this.settled.set(id, null);
    };
    if (origins.some((origin) => origin?.stock_class_id !== stockClassId)) {
      this.mixedClasses(event);
      stop();
      return;
    }
    const units = origins.map((origin) => (origin === null ? null : this.unitsOf(origin)));
    const [first] = units;
    if (first === undefined || first === null || units.some((other) => other === null)) {
      stop();
      return;
    }
    const { mode } = first;
    if (units.some((other) => other?.mode !== mode)) {
      this.problem('mixed_units', key, `${name(key)} takes some sources in shares before the split and some after it`);
      stop();
      return;
    }
    for (const { securityId, issuance } of outputs) {
      if (issuance !== null) continue;
      this.problem('output_without_issuance', key, `${name(key)} wrote security ${securityId}, which has no issuance`);
    }
    if (
      entityType === 'stockTransfer' &&
      outputs.some(({ issuance }) => issuance !== null && issuance.stock_class_id !== stockClassId)
    ) {
      this.problem('crosses_classes', key, `${name(key)} moves shares to another stock class`);
    }
    this.checkEventDates(event, mode, inClass);
    this.checkBalance(event, origins as OcfStockIssuance[], inClass);
    if (this.isAfter(event.date) && mode === 'scaled') this.checkScaledEvent(event, first.offset);
    this.operations.push({
      kind: 'splitUnitsEvent',
      splitId,
      event: key,
      originIssuanceIds: (origins as OcfStockIssuance[]).map(({ id }) => id),
      originOffsets: units.map((unit) => unit?.offset ?? '0'),
      outputIssuanceIds: inClass.map(({ id }) => id),
    });
    const written = new Set(outputs.map(({ securityId }) => securityId));
    const offsets = outputOffsets(ratio, { entityType, data: event.data }, first.offset, (securityId) => {
      const issuance = written.has(securityId) ? this.issuance(securityId) : null;
      if (issuance === null) return null;
      const { id, quantity, stock_class_id: outputClass } = issuance;
      return { id, quantity: outputClass === stockClassId ? quantity : '0' };
    });
    for (const issuance of inClass) {
      if (!this.isAfter(issuance.date)) continue;
      this.settleIssuance(issuance, { mode, offset: mode === 'scaled' ? (offsets.get(issuance.id) ?? '0') : '0' });
    }
  }

  private checkEventDates(event: StockEvent, mode: SplitMode, inClass: readonly OcfStockIssuance[]): void {
    const { key, date, sources, record, data } = event;
    const isAfter = this.isAfter(date);
    const hasEarlierOutput = inClass.some((output) => !this.isAfter(output.date));
    if (mode === 'stated' && (!isAfter || hasEarlierOutput)) {
      this.problem(
        'dated_across',
        key,
        `${name(key)} and what it wrote are dated on both sides of the split, but its source is in shares after it`
      );
    }
    if (mode === 'stated' || this.isWhole) return;
    if (sources.length > 1 && inClass.length > 0) {
      this.problem('floors_apart', key, `${name(key)} joins several lots, whose sum would round apart from theirs`);
    }
    if (hasEarlierOutput) {
      this.problem(
        'floors_apart',
        key,
        `${name(key)} wrote a lot dated before the split, which would round apart from the rest`
      );
    }
    const balance = namedBalance(record.entityType, data);
    const isReduction = record.entityType !== 'stockTransfer' && balance !== null;
    if (
      !isAfter &&
      isReduction &&
      inClass.some((output) => output.security_id === balance && this.isAfter(output.date))
    ) {
      this.problem(
        'floors_apart',
        key,
        `${name(key)} is dated before the split and its balance after it: what it took would round apart from the balance`
      );
    }
  }

  /** What an event took must be what its source held, as the settlement scales a lineage as it stands. */
  private checkBalance(
    event: StockEvent,
    origins: readonly OcfStockIssuance[],
    outputs: readonly OcfStockIssuance[]
  ): void {
    const { record, data, date, key } = event;
    const { quantity, quantity_converted: converted } = data as { quantity?: string; quantity_converted?: string };
    const taken = record.entityType === 'vestingAcceleration' ? undefined : (converted ?? quantity);
    const [origin] = origins;
    if (taken === undefined || origin === undefined) return;
    const held = scaleQuantityAcross(origin.quantity, this.others, origin.date, maxDate(origin.date, date));
    const left = toUnits(held) - toUnits(taken);
    const balanceId = namedBalance(record.entityType, data);
    const balance = outputs.find(({ security_id: securityId }) => securityId === balanceId);
    const until = maxDate(date, balance?.date ?? date);
    // A balance dated after its event is in shares after the splits between them
    const due = left <= 0n ? left : toUnits(scaleQuantityAcross(fromUnits(left), this.others, date, until));
    const between = this.others.filter((split) => split.date > origin.date && split.date <= until).length;
    const slack = 2n * BigInt(between) * this.largestRatio();
    const gap = due - toUnits(balance?.quantity ?? '0');
    if (gap <= slack && gap >= -slack) return;
    this.problem(
      'unbalanced_event',
      key,
      `${name(key)} took ${taken} of the ${held} shares of security ${origin.security_id}, but ${
        balance === undefined ? 'wrote no balance' : `its balance holds ${balance.quantity}`
      }`
    );
  }

  /** How many units of the last place one unit may become over the class's splits. */
  private largestRatio(): bigint {
    return this.others.reduce((most, { ratio }) => {
      const times = toUnits(ratio.numerator) / toUnits(ratio.denominator);
      return times > 1n ? most * times : most;
    }, 1n);
  }

  private checkScaledEvent({ record, key, data, date }: StockEvent, offset: string): void {
    const {
      quantity,
      quantity_converted: converted,
      price,
    } = data as { quantity?: string; quantity_converted?: string; price?: { amount: string } };
    this.checkDateOrder(key, date, record.entityType === 'stockRepurchase' ? (price?.amount ?? null) : null);
    const taken = converted ?? quantity;
    if (taken !== undefined && record.entityType !== 'vestingAcceleration') this.checkFloor(key, taken, offset);
  }

  private settleHolds(): void {
    const canceled = new Set(
      this.index.recordsOf('stockHoldCancellation').map((record) => this.data<{ hold_id: string }>(record).hold_id)
    );
    for (const record of this.index.recordsOf('stockHold')) {
      const hold = this.data<OcfStockHold>(record);
      if (hold.hold_type !== 'REGISTER_SETTLEMENT') continue;
      const origin = this.issuance(hold.security_id);
      if (origin?.stock_class_id !== this.split.stock_class_id) continue;
      const isOpen =
        this.index.stateOf(hold.security_id)?.state.holds.some(({ hold_id: id }) => id === hold.id) ?? false;
      const key: OcfObjectKey = { objectType: 'TX_STOCK_HOLD', objectId: hold.id };
      if (!this.isAfter(hold.date)) {
        if (!isOpen && !canceled.has(hold.id)) this.checkDrawnHold(hold, key);
        continue;
      }
      const units = this.unitsOf(origin);
      if (units === null) continue;
      if (units.mode === 'scaled') {
        this.checkFloor(key, hold.quantity, units.offset);
        this.checkDateOrder(key, hold.date, null);
      }
      // An open one is settled with its lot's state
      if (isOpen) continue;
      this.operations.push({
        kind: 'splitUnitsHold',
        splitId: this.split.id,
        holdId: hold.id,
        originIssuanceId: origin.id,
        originOffset: units.offset,
      });
    }
  }

  private checkDrawnHold(hold: OcfStockHold, key: OcfObjectKey): void {
    const drawn = this.index
      .recordsNaming(hold.security_id)
      .find(
        (record) => record.entityType === 'stockTransfer' && this.bookEvents.of(record).consumed.has(hold.security_id)
      );
    if (drawn === undefined || !this.isAfter(this.data<{ date: string }>(drawn).date)) return;
    this.problem(
      'hold_drawn_after',
      key,
      `${name(key)} was placed before the split and drawn after it by ${drawn.objectId}, but a reader takes it as void from the split on: rebuild the book in date order`
    );
  }

  private settleStates(): void {
    for (const { state } of this.index.statesOfClass(this.split.stock_class_id)) {
      if (!this.isAfter(state.last_event_date)) continue;
      const { security_id: securityId, last_event_date: date } = state;
      if (state.split_epoch !== splitsOnOrBefore(this.others, date)) {
        this.problem(
          'state_not_current',
          securityId,
          `security ${securityId} misses another split of its class than this one: restate it first (setState)`
        );
        continue;
      }
      const origin = this.issuance(securityId);
      const units = origin === null ? null : this.unitsOf(origin);
      if (units === null) continue;
      if (units.mode === 'scaled') this.checkScaledState(state, units.offset);
      this.checkOpenHolds(state);
      this.operations.push({ kind: 'splitUnitsState', splitId: this.split.id, securityId, offset: units.offset });
    }
  }

  private checkScaledState(state: StockSecurityState, offset: string): void {
    const { security_id: securityId, vesting } = state;
    this.checkFloor(securityId, state.quantity, offset);
    this.checkDateOrder(securityId, state.last_event_date, null);
    if (vesting.kind !== 'tranches' || vesting.tranches.length === 0) return;
    try {
      if (scaleBalanceTranches(this.split.split_ratio, offset, vesting.tranches).length > 0) return;
      this.problem(
        'floors_to_zero',
        securityId,
        `Every vesting tranche of security ${securityId} would round to nothing`
      );
    } catch (error) {
      if (!(error instanceof OcpValidationError)) throw error;
      this.problem(
        'too_large',
        securityId,
        `The vesting tranches of security ${securityId} are too many shares once scaled`
      );
    }
  }

  private checkOpenHolds({ security_id: securityId, holds, split_epoch: splitEpoch }: StockSecurityState): void {
    for (const hold of holds) {
      const isAtRisk =
        hold.hold_type === 'REGISTER_SETTLEMENT' && !this.isAfter(hold.date) && hold.split_epoch === splitEpoch;
      if (!isAtRisk) continue;
      const voids = [this.split.date, ...this.others.map(({ date }) => date)];
      if (voids.some((date) => date > hold.date && date <= this.today)) continue;
      this.problem(
        'hold_would_void',
        securityId,
        `The hold ${hold.hold_id} on security ${securityId} would be void before the split's date: settle on that date or later, or cancel the hold`
      );
    }
  }

  /**
   * Several conversions or reissuances may result in one lot, which one of them wrote. The register settles that lot
   * with its writer and does not see the others, so nothing on the ledger refuses one whose shares are in other units.
   */
  private checkSharedLots(): void {
    for (const entityType of EVENT_TYPES) {
      if (!namesAnyInstrument(entityType)) continue;
      for (const record of this.index.recordsOf(entityType)) {
        const event = this.eventOf(record);
        const [sourceId] = event.sources;
        const source = sourceId === undefined ? null : this.issuance(sourceId);
        if (source?.stock_class_id !== this.split.stock_class_id) continue;
        const units = this.unitsOf(source);
        for (const securityId of resultingSecurities(entityType, event.data)) {
          const lot = this.issuance(securityId);
          if (lot?.stock_class_id !== source.stock_class_id || securityId === sourceId) continue;
          if (!event.securities.namedOnly.has(securityId)) continue;
          const lotUnits = this.unitsOf(lot);
          if (units === null || lotUnits === null || units.mode === lotUnits.mode) continue;
          this.problem(
            'shared_lot_units',
            event.key,
            `${name(event.key)} results in security ${securityId}, which another record wrote: one of them is in shares before the split and the other after it`
          );
        }
      }
    }
  }

  /** What `scaled` names and the plan does not scale would stay in shares before the split, unnoticed and for good. */
  private checkScaledIds(): void {
    for (const id of this.scaled) {
      const record = this.index.record('stockIssuance', id);
      if (record !== null) {
        const issuance = this.data<OcfStockIssuance>(record);
        const units = issuance.stock_class_id === this.split.stock_class_id ? this.unitsOf(issuance) : undefined;
        // One that is not settled has its own problem
        if (units === null || units?.mode === 'scaled') continue;
        const reason =
          units === undefined
            ? `is of stock class ${issuance.stock_class_id}, not ${this.split.stock_class_id}`
            : `follows its source: name each issuance its lineage starts with, such as ${this.rootOf(issuance).id}`;
        this.problem(
          'scaled_unused',
          { objectType: 'TX_STOCK_ISSUANCE', objectId: id },
          `TX_STOCK_ISSUANCE ${id} ${reason}`
        );
        continue;
      }
      const bySecurity = this.issuance(id);
      const reason = bySecurity === null ? '' : `; ${id} is a security ID, and its issuance is ${bySecurity.id}`;
      this.problem(
        'scaled_unused',
        { objectType: 'TX_STOCK_ISSUANCE', objectId: id },
        `The book holds no stock issuance ${id}, which is named as one to scale${reason}`
      );
    }
  }

  /** An issuance that the lineage of a settled lot starts with in its class; it has no cycle, as it was settled. */
  private rootOf(issuance: OcfStockIssuance): OcfStockIssuance {
    const path: string[] = [];
    let root = this.roots.get(issuance.id) ?? issuance;
    for (;;) {
      path.push(root.id);
      const [source] = (this.writerOf(root.security_id)?.sources ?? [])
        .flatMap((id) => this.issuance(id) ?? [])
        .filter(({ stock_class_id: stockClassId }) => stockClassId === this.split.stock_class_id);
      if (source === undefined) break;
      root = this.roots.get(source.id) ?? source;
    }
    for (const id of path) this.roots.set(id, root);
    return root;
  }
}

function name(record: OcfObjectKey | string): string {
  return typeof record === 'string' ? `security ${record}` : `${record.objectType} ${record.objectId}`;
}

/**
 * Plan the settlement of a split on a class that has records or lots dated on or after it, from the book before the
 * split is recorded, or with its window open and nothing settled in it. Write the operations between the split and the
 * unfreeze, in one update or in several in order, and only when there is no problem.
 *
 * @throws OcpValidationError when the class is unknown, when the split's window is closed or has settled something
 * already (what is left then is `findUnsettled`'s), or when the index holds no record data or contracts of the book that
 * could not be read
 */
export function planSettlement(
  index: RegisterIndex,
  split: OcfStockClassSplit,
  options: SettlementOptions = {}
): SettlementPlan {
  const { id, date, stock_class_id: stockClassId } = split;
  requireDate(date, 'split.date');
  const refuse = (message: string): OcpValidationError =>
    new OcpValidationError('split', message, {
      code: OcpErrorCodes.INVALID_FORMAT,
      classification: 'split_not_plannable',
      receivedValue: id,
    });
  const epoch = index.epochOf(stockClassId)?.epoch;
  if (epoch === undefined) throw refuse(`The book holds no stock class ${stockClassId}`);
  const window = epoch.split_window;
  if (window !== null && window.split_id !== id) throw refuse(`The window of split ${window.split_id} is open`);
  if (window === null && epoch.splits.some(({ split_id: recorded }) => recorded === id)) {
    throw refuse(`The window of split ${id} is closed`);
  }
  if (window?.converted === true) throw refuse(`Something is settled for split ${id} already`);
  requireReadable(index);
  const plan = new SettlementPlanner(index, split, new Set(options.scaled ?? []), options.today ?? todayUtc()).plan();
  const wide = findWideEvents(index, plan.operations, options.maxRequestSize ?? DEFAULT_MAX_REQUEST_SIZE);
  return { operations: plan.operations, problems: [...plan.problems, ...wide] };
}
