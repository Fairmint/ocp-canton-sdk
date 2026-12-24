/**
 * The updates that write a whole OCF book to an empty cap table.
 *
 * The ledger takes stock records in date order: a split applies to what is dated before it, and a lot's records follow
 * the record that created the lot. Other instruments have no such order, so their issuances go first, where a stock
 * event may name them, and their events last, where they may name stock. An event and the stock issuances it results in
 * are one operation; a conversion or a reissuance that shares a lot with an earlier one only names it. As a split comes
 * first on its day, every lot reflects its class's splits when it is written and at each of its events. An event parted
 * from an issuance it writes, or from a later one it is on, by a split of the class is left out of the plan: their
 * quantities are in different units.
 *
 * The plan does not judge the book: check it with `validateOcfBook` first.
 */

import { OcpErrorCodes, OcpValidationError } from '../errors';
import { mapOcfObjectTypeToEntityType, type OcfEntityType } from '../functions/OpenCapTable/capTable/entityTypes';
import type { OcfIssuer, OcfStockClassSplit, OcfStockIssuance, OcfStockTransfer } from '../types/native';
import type { CreateOperation, UpdateOperation } from '../types/register';
import { txWeight } from '../utils/cantonOcfExtractor';
import { parseOcfEntityInput } from '../utils/ocfZodSchemas';
import { normalizeObjectType } from '../utils/planSecurityAliases';
import { isRecord } from '../utils/typeConversions';
import { toUnits } from './numeric';
import {
  consumedSecurities,
  ISSUANCE_TYPES,
  namedBalance,
  namesAnyInstrument,
  outputSecurities,
  referencesOf,
  resultingSecurities,
  usesOf,
} from './references';

/**
 * The default size of an update's records as JSON. On Canton 3.4, with the default request size of 10 MiB, an update of
 * 1.1 million bytes went through on an empty book and one of 1.5 million did not. Half of that leaves room for the ID
 * shards, which each update writes again and which grow with the book.
 */
const DEFAULT_MAX_UPDATE_BYTES = 500_000;

/** A source object that no update of the plan writes. */
export interface UnplannedObject {
  /** Its place in the source */
  position: number;
  objectType: string | null;
  objectId: string | null;
  reason: string;
}

/** How to write a book. */
export interface BookPlan {
  /** The issuer, which the setup of the cap table writes; `null` when the source has none */
  issuer: OcfIssuer | null;
  /** The operations of each `CapTable_Update`, in order. Write them in one batch */
  updates: UpdateOperation[][];
  unplanned: UnplannedObject[];
}

/** Options of {@link planBook}. */
export interface PlanBookOptions {
  /** The most bytes of records, as JSON, in one update (default 500,000). One larger operation has its own update */
  maxUpdateBytes?: number;
}

interface SourceRecord {
  position: number;
  entityType: OcfEntityType;
  id: string;
  data: object;
}

/** What one operation writes: a record, with the stock issuances it results in; or why none can write them. */
interface Unit {
  record: SourceRecord;
  resulting: SourceRecord[];
  balance: SourceRecord | null;
  refusal?: string;
}

const DEFINITIONS: readonly OcfEntityType[] = [
  'stakeholder',
  'vestingTerms',
  'stockLegendTemplate',
  'stockClass',
  'stockPlan',
];

/** The records that only name the security they are on, and take their place from its instrument. */
const VESTING_RECORDS: ReadonlySet<OcfEntityType> = new Set<OcfEntityType>([
  'vestingStart',
  'vestingEvent',
  'vestingAcceleration',
]);

/** The stock records with a place in the date order. Vesting records are among them when they are on stock. */
const STOCK_RECORDS: ReadonlySet<OcfEntityType> = new Set<OcfEntityType>([
  'stockIssuance',
  'stockAcceptance',
  'stockRetraction',
  'stockClassSplit',
  'stockTransfer',
  'stockCancellation',
  'stockRepurchase',
  'stockConversion',
  'stockReissuance',
  'stockConsolidation',
]);

function field(data: object, name: string): string | null {
  const value = (data as Record<string, unknown>)[name];
  return typeof value === 'string' ? value : null;
}

function keyOf(entityType: OcfEntityType, id: string): string {
  return `${entityType}:${id}`;
}

/** Numbers taken out smallest first. */
class MinHeap {
  private readonly items: number[] = [];

  push(item: number): void {
    const { items } = this;
    let place = items.length;
    while (place > 0) {
      const parent = (place - 1) >> 1;
      const above = items[parent];
      if (above === undefined || above <= item) break;
      items[place] = above;
      place = parent;
    }
    items[place] = item;
  }

  pop(): number | undefined {
    const { items } = this;
    const smallest = items[0];
    const last = items.pop();
    if (last === undefined || items.length === 0) return smallest;
    let place = 0;
    for (;;) {
      let child = 2 * place + 1;
      if ((items[child + 1] ?? Infinity) < (items[child] ?? Infinity)) child += 1;
      const below = items[child];
      if (below === undefined || below >= last) break;
      items[place] = below;
      place = child;
    }
    items[place] = last;
    return smallest;
  }
}

function readSource(source: Iterable<unknown>, unplanned: UnplannedObject[]): SourceRecord[] {
  const records: SourceRecord[] = [];
  let position = -1;
  for (const entry of source) {
    position += 1;
    const objectType = isRecord(entry) ? field(entry, 'object_type') : null;
    const objectId = isRecord(entry) ? field(entry, 'id') : null;
    const refuse = (reason: string): void => {
      unplanned.push({ position, objectType, objectId, reason });
    };
    const entityType = objectType === null ? null : mapOcfObjectTypeToEntityType(normalizeObjectType(objectType));
    if (entityType === null) {
      refuse('It is no OCF object of a known type');
    } else if (entityType === 'stockHold' || entityType === 'stockHoldCancellation') {
      refuse('Only the hold choices write holds: CapTable_PlaceHolds, CapTable_CancelHolds and CapTable_Settle');
    } else {
      try {
        const data: object = parseOcfEntityInput(entityType, entry);
        records.push({ position, entityType, id: objectId ?? '', data });
      } catch (error) {
        refuse(error instanceof Error ? error.message : String(error));
      }
    }
  }
  return records;
}

/** Sort key: the phase, then the date and the order within a day, then what keeps the order the same between runs. */
type UnitKey = readonly [number, string, number, string, string, number];

function compareKeys(a: UnitKey, b: UnitKey): number {
  for (const [place, left] of a.entries()) {
    const right = b[place];
    if (right !== undefined && left !== right) return left < right ? -1 : 1;
  }
  return 0;
}

function unitKey({ record }: Unit, stockSecurities: ReadonlySet<string>): UnitKey {
  const { entityType, data, id, position } = record;
  const definition = DEFINITIONS.indexOf(entityType);
  const securityId = field(data, 'security_id') ?? '';
  if (definition !== -1) return [0, '', definition, '', '', position];
  const weight = txWeight(data as Record<string, unknown>);
  const isStock = STOCK_RECORDS.has(entityType) || (VESTING_RECORDS.has(entityType) && stockSecurities.has(securityId));
  const phase = isStock ? 2 : ISSUANCE_TYPES.has(entityType) ? 1 : 3;
  return [phase, field(data, 'date') ?? '', weight, securityId, id, position];
}

function buildUnits(records: readonly SourceRecord[]): Unit[] {
  const issuances = new Map<string, SourceRecord>();
  for (const record of records) {
    const securityId = record.entityType === 'stockIssuance' ? field(record.data, 'security_id') : null;
    if (securityId !== null && !issuances.has(securityId)) issuances.set(securityId, record);
  }
  const events = records
    .filter(({ entityType, data }) => outputSecurities(entityType, data).length > 0)
    .sort((a, b) =>
      compareKeys(
        [0, field(a.data, 'date') ?? '', 0, '', '', a.position],
        [0, field(b.data, 'date') ?? '', 0, '', '', b.position]
      )
    );
  const splitDates = splitDatesByClass(records);
  const claims = findWriters(events, issuances, splitDates);
  const { writers } = claims;
  const outputsOf = (event: SourceRecord): Omit<Unit, 'record'> => {
    const written = (securityId: string | null): SourceRecord[] => {
      const issuance = securityId === null ? undefined : issuances.get(securityId);
      return issuance !== undefined && writers.get(issuance) === event ? [issuance] : [];
    };
    const balanceId = namedBalance(event.entityType, event.data);
    const balance = written(balanceId).find((issuance) => !isEmpty(issuance)) ?? null;
    // A security that is the balance and a result is one lot, the balance
    const results = resultingSecurities(event.entityType, event.data).filter(
      (id) => balance === null || id !== balanceId
    );
    return { balance, resulting: results.flatMap(written) };
  };
  return records
    .filter((record) => !writers.has(record))
    .map((record) => {
      const unit = { record, ...outputsOf(record) };
      const refusal =
        disputeOver(unit, issuances, claims) ??
        missingResult(unit) ??
        unitsRefusal(unit, lotsAhead(record, issuances), splitDates);
      return refusal === undefined ? unit : { ...unit, refusal };
    });
}

/** Which event writes each issuance that events result in. */
interface Writers {
  writers: ReadonlyMap<SourceRecord, SourceRecord>;
  /** The issuances that several events would have to write */
  disputed: ReadonlySet<SourceRecord>;
  /** The conversions and reissuances that result in an issuance: they need not write it */
  sharing: ReadonlyMap<SourceRecord, readonly SourceRecord[]>;
}

/**
 * The event that writes each issuance. Several conversions and reissuances may result in one lot: one of them writes
 * it whole and the others name it. A transfer, a consolidation and an event with a balance write what they name
 * themselves, so a lot that two of these claim is disputed.
 */
function findWriters(
  events: readonly SourceRecord[],
  issuances: ReadonlyMap<string, SourceRecord>,
  splitDates: SplitDates
): Writers {
  const writers = new Map<SourceRecord, SourceRecord>();
  const disputed = new Set<SourceRecord>();
  const sharing = new Map<SourceRecord, SourceRecord[]>();
  for (const event of events) {
    const { entityType, data } = event;
    const balanceId = namedBalance(entityType, data);
    const sources = new Set(consumedSecurities(entityType, data));
    for (const securityId of outputSecurities(entityType, data)) {
      const issuance = issuances.get(securityId);
      // No event writes its own source, though a conversion or a reissuance may name it
      if (issuance === undefined || sources.has(securityId)) continue;
      // An event takes all of a lot when its balance is of no shares, and the ledger takes no balance for it
      const isBalance = securityId === balanceId && !isEmpty(issuance);
      if (securityId === balanceId && !isBalance && !resultingSecurities(entityType, data).includes(securityId)) {
        continue;
      }
      if (namesAnyInstrument(entityType) && !isBalance) {
        const others = sharing.get(issuance);
        if (others === undefined) sharing.set(issuance, [event]);
        else others.push(event);
      } else if (!writers.has(issuance)) {
        writers.set(issuance, event);
      } else if (!isBalance) {
        // An event that takes all of its source may name the balance of another one, but only names it
        disputed.add(issuance);
      }
    }
  }
  for (const [issuance, claimants] of sharing) {
    if (writers.has(issuance)) continue;
    // The earliest whose shares are the same shares as the lot's, with no split between them
    const writer = claimants.find((event) => splitBetween(event, issuance, splitDates) === undefined) ?? claimants[0];
    if (writer !== undefined) writers.set(issuance, writer);
  }
  return { writers, disputed, sharing };
}

/** Why an event cannot be written as it shares a lot; `undefined` when it can. */
function disputeOver(
  { record, resulting }: Unit,
  issuances: ReadonlyMap<string, SourceRecord>,
  { disputed, sharing }: Pick<Writers, 'disputed' | 'sharing'>
): string | undefined {
  const { entityType, data } = record;
  const names = outputSecurities(entityType, data);
  const disputedId = names.find((securityId) => {
    const issuance = issuances.get(securityId);
    return issuance !== undefined && disputed.has(issuance);
  });
  if (disputedId !== undefined) {
    return `Several events result in security ${disputedId}, but the ledger lets one event write its issuance`;
  }
  if (entityType !== 'stockTransfer') return undefined;
  const { id, quantity } = data as OcfStockTransfer;
  const received = resulting.reduce((sum, lot) => sum + toUnits((lot.data as OcfStockIssuance).quantity), 0n);
  const shared = resulting.find((lot) => sharing.has(lot));
  return shared === undefined || received === toUnits(quantity)
    ? undefined
    : `Several events result in the lot of ${shared.id}, but the ledger lets a transfer write only lots that hold exactly its quantity: ${id} moves ${quantity}`;
}

/** Why an event that must write its results cannot be written; a conversion or a reissuance may only name them. */
function missingResult({ record: { entityType, data }, resulting, balance }: Unit): string | undefined {
  if (entityType !== 'stockTransfer' && entityType !== 'stockConsolidation') return undefined;
  const written = new Set([...resulting, balance].map((output) => output && field(output.data, 'security_id')));
  const missing = resultingSecurities(entityType, data).find((securityId) => !written.has(securityId));
  return missing === undefined ? undefined : `The source has no stock issuance of its resulting security ${missing}`;
}

type SplitDates = ReadonlyMap<string, readonly string[]>;

/** The date of a split that lies between an event and an issuance of the split's class, if one does. */
function splitBetween(event: SourceRecord, { data }: SourceRecord, splitDates: SplitDates): string | undefined {
  const date = field(event.data, 'date') ?? '';
  const { date: issued, stock_class_id: stockClassId } = data as OcfStockIssuance;
  const [first, last] = date < issued ? [date, issued] : [issued, date];
  return splitDates.get(stockClassId)?.find((split) => split > first && split <= last);
}

function splitDatesByClass(records: readonly SourceRecord[]): Map<string, string[]> {
  const dates = new Map<string, string[]>();
  for (const { entityType, data } of records) {
    if (entityType !== 'stockClassSplit') continue;
    const { stock_class_id: stockClassId, date } = data as OcfStockClassSplit;
    const known = dates.get(stockClassId);
    if (known === undefined) dates.set(stockClassId, [date]);
    else known.push(date);
  }
  return dates;
}

/** The lots issued after the date of an event that takes shares of them, by their issuances. */
function lotsAhead({ entityType, data }: SourceRecord, issuances: ReadonlyMap<string, SourceRecord>): SourceRecord[] {
  // A retraction and a reissuance state no quantity
  if (entityType === 'stockRetraction' || entityType === 'stockReissuance') return [];
  return consumedSecurities(entityType, data).flatMap((securityId) => {
    const lot = issuances.get(securityId);
    return lot !== undefined && (field(data, 'date') ?? '') < (field(lot.data, 'date') ?? '') ? [lot] : [];
  });
}

/** Why an event cannot be written with issuances on the other side of a split, whose shares are other shares. */
function unitsRefusal(
  { record, resulting, balance }: Unit,
  lots: readonly SourceRecord[],
  splitDates: SplitDates
): string | undefined {
  const outputs = record.entityType === 'stockReissuance' ? [] : [...resulting, ...(balance === null ? [] : [balance])];
  for (const lot of [...lots, ...outputs]) {
    const between = splitBetween(record, lot, splitDates);
    if (between !== undefined) {
      const [date, issued] = [record, lot].map(({ data }) => field(data, 'date') ?? '');
      return `The split of ${between} lies between the event ${record.id} of ${date} and the issuance ${lot.id} of ${issued}, so their quantities are in different units: correct the dates`;
    }
  }
  return undefined;
}

/** Whether an issuance is of no shares. An event takes all of a lot then, and the ledger takes no balance for it. */
function isEmpty({ data }: SourceRecord): boolean {
  return toUnits((data as OcfStockIssuance).quantity) === 0n;
}

function membersOf({ record, resulting, balance }: Unit): SourceRecord[] {
  return [record, ...resulting, ...(balance === null ? [] : [balance])];
}

/**
 * The units by key, each after those that write what it needs; and the units that wait for each other. A unit that
 * needs one with a refusal gets a refusal too.
 */
function orderUnits(units: readonly Unit[]): { ordered: Unit[]; stuck: Unit[] } {
  const creators = new Map<string, number>();
  const writers = new Map<string, number>();
  const stockSecurities = new Set<string>();
  for (const unit of units) {
    for (const { entityType, data } of membersOf(unit)) {
      const securityId = entityType === 'stockIssuance' ? field(data, 'security_id') : null;
      if (securityId !== null) stockSecurities.add(securityId);
    }
  }
  const sorted = units
    .map((unit) => ({ unit, key: unitKey(unit, stockSecurities) }))
    .sort((a, b) => compareKeys(a.key, b.key))
    .map(({ unit }) => unit);
  sorted.forEach((unit, place) => {
    for (const { entityType, id, data } of membersOf(unit)) {
      if (!writers.has(keyOf(entityType, id))) writers.set(keyOf(entityType, id), place);
      const securityId = ISSUANCE_TYPES.has(entityType) ? field(data, 'security_id') : null;
      if (securityId !== null && !creators.has(securityId)) creators.set(securityId, place);
    }
  });

  const waiting = sorted.map(() => 0);
  const dependents = sorted.map((): number[] => []);
  const splitsOf = new Map<string, Array<{ date: string; place: number }>>();
  sorted.forEach(({ record: { entityType, data } }, place) => {
    if (entityType !== 'stockClassSplit') return;
    const { stock_class_id: stockClassId, date } = data as OcfStockClassSplit;
    const known = splitsOf.get(stockClassId);
    if (known === undefined) splitsOf.set(stockClassId, [{ date, place }]);
    else known.push({ date, place });
  });
  const ready = new MinHeap();
  sorted.forEach((unit, place) => {
    const needed = new Set<number | undefined>();
    for (const { entityType, data } of membersOf(unit)) {
      const { records, triggerOf } = referencesOf(entityType, data);
      for (const { entityType: type, objectId } of records) needed.add(writers.get(keyOf(type, objectId)));
      // What an event names and does not write exists before it
      const named = [
        ...usesOf(entityType, data).map(({ securityId }) => securityId),
        ...consumedSecurities(entityType, data),
        ...outputSecurities(entityType, data),
        ...(triggerOf === null ? [] : [triggerOf]),
      ];
      for (const securityId of named) needed.add(creators.get(securityId));
      // A lot dated after its event reflects the splits up to its own date
      if (entityType !== 'stockIssuance') continue;
      const { stock_class_id: stockClassId, date } = data as OcfStockIssuance;
      for (const split of splitsOf.get(stockClassId) ?? []) if (split.date <= date) needed.add(split.place);
    }
    needed.delete(undefined);
    needed.delete(place);
    for (const other of needed) if (other !== undefined) dependents[other]?.push(place);
    waiting[place] = needed.size;
    if (needed.size === 0) ready.push(place);
  });

  const ordered: Unit[] = [];
  const refusals = sorted.map(({ refusal }) => refusal);
  for (let place = ready.pop(); place !== undefined; place = ready.pop()) {
    const unit = sorted[place];
    const refusal = refusals[place];
    if (unit !== undefined) ordered.push(refusal === undefined ? unit : { ...unit, refusal });
    for (const dependent of dependents[place] ?? []) {
      if (refusal !== undefined) refusals[dependent] ??= `It needs ${unit?.record.id}, which is left out`;
      const left = (waiting[dependent] ?? 0) - 1;
      waiting[dependent] = left;
      if (left === 0) ready.push(dependent);
    }
  }
  return { ordered, stuck: sorted.filter((_unit, place) => (waiting[place] ?? 0) > 0) };
}

/** A unit's operation. */
function operationOf({ record: { entityType, data }, resulting, balance }: Unit): CreateOperation {
  const outputs = [...resulting, ...(balance === null ? [] : [balance])].map((output) => output.data);
  // The entity kind and the data come from one record, which the union of operations cannot be correlated by
  return { kind: 'create', type: entityType, data, ...(outputs.length > 0 ? { outputs } : {}) } as CreateOperation;
}

/**
 * Plan the updates that write a book to an empty cap table.
 *
 * @param source - The book's OCF objects, in any order
 * @throws OcpValidationError when `maxUpdateBytes` is not positive
 *
 * @example
 * ```typescript
 * const plan = planBook(ocfObjects);
 * // Set the cap table up with plan.issuer, read it back, then
 * await writer.session(async (session) => {
 *   await session.beginBatch('initial-load');
 *   for (const operations of plan.updates) {
 *     await session.update(operations, { batchId: 'initial-load', checks: false });
 *   }
 *   await session.endBatch('initial-load');
 * });
 * ```
 */
export function planBook(source: Iterable<unknown>, options: PlanBookOptions = {}): BookPlan {
  const maxUpdateBytes = options.maxUpdateBytes ?? DEFAULT_MAX_UPDATE_BYTES;
  if (!(maxUpdateBytes > 0)) {
    throw new OcpValidationError('maxUpdateBytes', 'Must be positive', {
      code: OcpErrorCodes.INVALID_TYPE,
      receivedValue: maxUpdateBytes,
    });
  }
  const unplanned: UnplannedObject[] = [];
  const leaveOut = (record: SourceRecord, reason: string): void => {
    const { position, id } = record;
    unplanned.push({ position, objectType: field(record.data, 'object_type'), objectId: id, reason });
  };
  const records = readSource(source, unplanned);
  const [issuer, ...otherIssuers] = records.filter(({ entityType }) => entityType === 'issuer');
  for (const other of otherIssuers) leaveOut(other, 'A cap table has one issuer');

  const { ordered, stuck } = orderUnits(buildUnits(records.filter(({ entityType }) => entityType !== 'issuer')));
  for (const unit of stuck) {
    for (const member of membersOf(unit)) leaveOut(member, unit.refusal ?? 'It needs a record that needs it in turn');
  }

  const updates: UpdateOperation[][] = [];
  let current: UpdateOperation[] = [];
  let bytes = 0;
  const flush = (): void => {
    if (current.length > 0) updates.push(current);
    current = [];
    bytes = 0;
  };
  for (const unit of ordered) {
    const { refusal } = unit;
    if (refusal !== undefined) {
      for (const member of membersOf(unit)) leaveOut(member, refusal);
      continue;
    }
    const operation = operationOf(unit);
    const size = Buffer.byteLength(JSON.stringify(operation));
    if (bytes + size > maxUpdateBytes) flush();
    current.push(operation);
    bytes += size;
  }
  flush();
  unplanned.sort((a, b) => a.position - b.position);
  return { issuer: issuer === undefined ? null : (issuer.data as OcfIssuer), updates, unplanned };
}
