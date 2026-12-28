/**
 * The updates that write a whole OCF book to an empty cap table.
 *
 * The ledger takes stock records in date order: a split applies to what is dated before it, and a lot's records follow
 * the record that created the lot. Other instruments have no such order, so their issuances go first, where a stock
 * event may name them, and their events last, where they may name stock. An event and the stock issuances it results in
 * are one operation, and one that shares a lot with another only names it. Transfers that share a lot go into one
 * update with everything that results in it, however large that makes it, as the ledger adds them up together. As a
 * split comes first on its day, every lot reflects its class's splits when it is written and at each of its events. An
 * event parted from an issuance it writes, from one a transfer results in, or from a later one it is on, by a split of
 * the class is left out of the plan: their quantities are in different units. So is one that takes part of a lot when
 * no balance holds exactly the rest, as the ledger would refuse the update that has it.
 *
 * The plan does not judge the book otherwise: check it with `validateOcfBook` first.
 */

import { OcpErrorCodes, OcpValidationError } from '../errors';
import { mapOcfObjectTypeToEntityType, type OcfEntityType } from '../functions/OpenCapTable/capTable/entityTypes';
import type { OcfIssuer, OcfStockClassSplit, OcfStockIssuance } from '../types/native';
import type { CreateOperation, RecordedSplit, UpdateOperation } from '../types/register';
import { txWeight } from '../utils/cantonOcfExtractor';
import { stronglyConnectedGroups } from '../utils/graph';
import { parseOcfEntityInput } from '../utils/ocfZodSchemas';
import { normalizeObjectType } from '../utils/planSecurityAliases';
import { isRecord } from '../utils/typeConversions';
import { maxDate } from './dates';
import { fromUnits, toUnits } from './numeric';
import {
  consumedSecurities,
  ISSUANCE_TYPES,
  namedBalance,
  outputSecurities,
  referencesOf,
  resultingSecurities,
  sharesResults,
  usesOf,
} from './references';
import { scaleQuantityAcross, splitsDatedIn } from './splits';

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
  /**
   * The most bytes of records, as JSON, in one update (default 500,000). One larger operation, or several that the
   * ledger takes only together, have their own update
   */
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

/** The units of a book, and the records that the ledger takes only in one update. */
function buildUnits(
  records: readonly SourceRecord[],
  known: ReadonlySet<string>
): { units: Unit[]; together: SourceRecord[][] } {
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
  const splits = splitsByClass(records);
  const securities = new Set(
    records.flatMap(({ entityType, data }) => (ISSUANCE_TYPES.has(entityType) ? [field(data, 'security_id')] : []))
  );
  const splitDates = new Map([...splits].map(([classId, recorded]) => [classId, recorded.map(({ date }) => date)]));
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
  const units = records
    .filter((record) => !writers.has(record))
    .map((record) => {
      const unit = { record, ...outputsOf(record) };
      const refusal =
        missingReference(unit, known) ??
        disputeOver(record, issuances, claims.disputed) ??
        missingResult(unit, issuances) ??
        unitsRefusal(unit, issuances, splitDates) ??
        quantityRefusal(unit, { issuances, securities, splits });
      return refusal === undefined ? unit : { ...unit, refusal };
    });
  return { units, together: sharedByTransfers(records, issuances, claims.sharing) };
}

/** The events that result in each lot that a transfer shares: the ledger adds the transfer up with all of them. */
function sharedByTransfers(
  records: readonly SourceRecord[],
  issuances: ReadonlyMap<string, SourceRecord>,
  sharing: Writers['sharing']
): SourceRecord[][] {
  const shared = new Map<SourceRecord, SourceRecord[]>();
  for (const [issuance, events] of sharing) {
    if (events.some(({ entityType }) => entityType === 'stockTransfer')) shared.set(issuance, [...events]);
  }
  for (const record of records) {
    for (const { securityId, kind } of usesOf(record.entityType, record.data)) {
      const issuance = kind === 'results' ? issuances.get(securityId) : undefined;
      if (issuance !== undefined) shared.get(issuance)?.push(record);
    }
  }
  return [...shared.values()].filter((events) => events.length > 1);
}

/** Which event writes each issuance that events result in. */
interface Writers {
  writers: ReadonlyMap<SourceRecord, SourceRecord>;
  /** The issuances that several events would have to write */
  disputed: ReadonlySet<SourceRecord>;
  /** The transfers, conversions and reissuances that result in an issuance: they need not write it */
  sharing: ReadonlyMap<SourceRecord, readonly SourceRecord[]>;
}

/**
 * The event that writes each issuance. Several transfers, conversions and reissuances may result in one lot: one of
 * them writes it whole and the others name it. A consolidation writes its result and an event its balance, each of
 * which holds what that event alone left, so a lot that two of these or one of these and a transfer claim is disputed.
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
      // No event writes its own source
      if (issuance === undefined || sources.has(securityId)) continue;
      // An event takes all of a lot when its balance is of no shares, and the ledger takes no balance for it
      const isBalance = securityId === balanceId && !isEmpty(issuance);
      if (securityId === balanceId && !isBalance && !resultingSecurities(entityType, data).includes(securityId)) {
        continue;
      }
      if (sharesResults(entityType) && !isBalance) {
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
    if (writers.has(issuance)) {
      if (claimants.some(({ entityType }) => entityType === 'stockTransfer')) disputed.add(issuance);
      continue;
    }
    // The earliest whose shares are the same shares as the lot's, with no split between them
    const writer = claimants.find((event) => splitBetween(event, issuance, splitDates) === undefined) ?? claimants[0];
    if (writer !== undefined) writers.set(issuance, writer);
  }
  return { writers, disputed, sharing };
}

/** Why an event cannot be written with another one that claims its lot; `undefined` when it can. */
function disputeOver(
  { entityType, data }: SourceRecord,
  issuances: ReadonlyMap<string, SourceRecord>,
  disputed: Writers['disputed']
): string | undefined {
  const disputedId = outputSecurities(entityType, data).find((securityId) => {
    const issuance = issuances.get(securityId);
    return issuance !== undefined && disputed.has(issuance);
  });
  return disputedId === undefined
    ? undefined
    : `Several events result in security ${disputedId}, but the balance of an event, or the result of a consolidation, holds what that one event left`;
}

/** Why the ledger refuses a unit for what its records name; `undefined` when the source has all of it. */
function missingReference(unit: Unit, known: ReadonlySet<string>): string | undefined {
  for (const { entityType, data } of membersOf(unit)) {
    const { records, issuanceIds } = referencesOf(entityType, data);
    const missing = records.find((name) => !known.has(keyOf(name.entityType, name.objectId)));
    if (missing !== undefined) return `The source has no ${missing.entityType} ${missing.objectId}, which it names`;
    const missingId = issuanceIds.find((id) => ![...ISSUANCE_TYPES].some((type) => known.has(keyOf(type, id))));
    if (missingId !== undefined) return `The source has no issuance ${missingId}, which it names`;
  }
  return undefined;
}

/** Why an event cannot be written without a stock issuance; a conversion or a reissuance may name other instruments. */
function missingResult(
  { record: { entityType, data }, resulting, balance }: Unit,
  issuances: ReadonlyMap<string, SourceRecord>
): string | undefined {
  if (entityType !== 'stockTransfer' && entityType !== 'stockConsolidation') return undefined;
  const written = new Set([...resulting, balance].map((output) => output && field(output.data, 'security_id')));
  const sources = new Set(consumedSecurities(entityType, data));
  const missing = resultingSecurities(entityType, data).find(
    (id) => !written.has(id) && (entityType !== 'stockTransfer' || !issuances.has(id) || sources.has(id))
  );
  if (missing === undefined) return undefined;
  return sources.has(missing)
    ? `It ends security ${missing}, so it cannot result in it`
    : `The source has no stock issuance of its resulting security ${missing}`;
}

type SplitDates = ReadonlyMap<string, readonly string[]>;

/** The date of a split that lies between an event and an issuance of the split's class, if one does. */
function splitBetween(event: SourceRecord, { data }: SourceRecord, splitDates: SplitDates): string | undefined {
  const date = field(event.data, 'date') ?? '';
  const { date: issued, stock_class_id: stockClassId } = data as OcfStockIssuance;
  const [first, last] = date < issued ? [date, issued] : [issued, date];
  return splitDates.get(stockClassId)?.find((split) => split > first && split <= last);
}

/** The splits of each class in the order that the plan writes them. */
function splitsByClass(records: readonly SourceRecord[]): Map<string, RecordedSplit[]> {
  const splits = new Map<string, RecordedSplit[]>();
  const recorded = records.flatMap((record) =>
    record.entityType === 'stockClassSplit' ? [{ record, split: record.data as OcfStockClassSplit }] : []
  );
  const keyOfSplit = ({ record, split }: (typeof recorded)[number]): UnitKey => [
    0,
    split.date,
    0,
    '',
    record.id,
    record.position,
  ];
  for (const { split } of recorded.sort((a, b) => compareKeys(keyOfSplit(a), keyOfSplit(b)))) {
    const { id, date, split_ratio: ratio, stock_class_id: stockClassId } = split;
    const known = splits.get(stockClassId);
    if (known === undefined) splits.set(stockClassId, [{ split_id: id, date, ratio }]);
    else known.push({ split_id: id, date, ratio });
  }
  return splits;
}

/** What the figures of an event are compared with. */
interface Holdings {
  issuances: ReadonlyMap<string, SourceRecord>;
  /** The securities of every instrument that the source issues */
  securities: ReadonlySet<string | null>;
  splits: ReadonlyMap<string, readonly RecordedSplit[]>;
}

/**
 * Why the ledger refuses an event for what it leaves of its lot (`StockEvents.checkBalance`): the lot's quantity goes
 * through its class's splits exactly, a split comes first on its day, and what the event does not take is its balance.
 */
function quantityRefusal(
  { record, resulting, balance }: Unit,
  { issuances, securities, splits }: Holdings
): string | undefined {
  const { entityType, data } = record;
  const balanceId = namedBalance(entityType, data);
  if (balanceId !== null && !securities.has(balanceId)) {
    return `The source has no stock issuance of its balance security ${balanceId}`;
  }
  if (entityType === 'stockConsolidation') return consolidationRefusal(data, resulting, issuances, splits);
  const taken = field(data, entityType === 'stockConversion' ? 'quantity_converted' : 'quantity');
  const [sourceId] = consumedSecurities(entityType, data);
  const lot = sourceId === undefined ? undefined : issuances.get(sourceId);
  if (sourceId === undefined || lot === undefined || taken === null) return undefined;
  const { quantity, date: issued, stock_class_id: stockClassId } = lot.data as OcfStockIssuance;
  const through = maxDate(issued, field(data, 'date') ?? issued);
  const ofClass = splits.get(stockClassId) ?? [];
  const isReadable = ofClass.every(({ ratio }) => toUnits(ratio.numerator) > 0n && toUnits(ratio.denominator) > 0n);
  if (toUnits(quantity) < 0n || !isReadable) return undefined;
  const held = scaleQuantityAcross(quantity, ofClass, issued, through);
  const left = toUnits(held) - toUnits(taken);
  const kept = balance === null ? 0n : toUnits((balance.data as OcfStockIssuance).quantity);
  if (left === kept) return undefined;
  const isListed = balanceId !== null && resultingSecurities(entityType, data).includes(balanceId);
  if (left === 0n && isListed) return undefined;
  const splitNote =
    splitsDatedIn(ofClass, issued, through).length === 0
      ? ''
      : ', and a split counts exactly and before the other records of its day: a stock reissuance can state the shares it was rounded to';
  const said =
    balance === null ? 'no balance issuance holds the rest' : `its balance ${balanceId} holds ${fromUnits(kept)}`;
  return left < 0n
    ? `It takes ${taken} shares of security ${sourceId}, which holds ${held} on ${through}${splitNote}`
    : `It takes ${taken} of the ${held} shares that security ${sourceId} holds on ${through}, but ${said}${splitNote}`;
}

/** Why the ledger refuses a consolidation: within one class its result holds exactly the sum of its lots on its date. */
function consolidationRefusal(
  data: SourceRecord['data'],
  resulting: readonly SourceRecord[],
  issuances: ReadonlyMap<string, SourceRecord>,
  splits: Holdings['splits']
): string | undefined {
  const date = field(data, 'date') ?? '';
  const [written] = resulting;
  const lots = consumedSecurities('stockConsolidation', data).map(
    (id) => issuances.get(id)?.data as OcfStockIssuance | undefined
  );
  if (written === undefined || lots.includes(undefined)) return undefined;
  const result = written.data as OcfStockIssuance;
  if (lots.some((lot) => lot?.stock_class_id !== result.stock_class_id)) return undefined;
  const ofClass = splits.get(result.stock_class_id) ?? [];
  let held = 0n;
  for (const lot of lots) {
    if (lot === undefined || toUnits(lot.quantity) < 0n) return undefined;
    held += toUnits(scaleQuantityAcross(lot.quantity, ofClass, lot.date, maxDate(lot.date, date)));
  }
  return held === toUnits(result.quantity)
    ? undefined
    : `Its lots hold ${fromUnits(held)} shares on ${date}, but its result ${result.security_id} holds ${result.quantity}`;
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
  issuances: ReadonlyMap<string, SourceRecord>,
  splitDates: SplitDates
): string | undefined {
  const { entityType, data } = record;
  // A reissuance states no quantity, a conversion's is compared with its balance's alone, and a transfer's is compared
  // with every result's, also one it only names
  const named =
    entityType === 'stockTransfer'
      ? resultingSecurities(entityType, data).flatMap((securityId) => issuances.get(securityId) ?? [])
      : entityType === 'stockConversion'
        ? resulting.filter((lot) => field(lot.data, 'security_id') === namedBalance(entityType, data))
        : resulting;
  const outputs = entityType === 'stockReissuance' ? [] : [...named, ...(balance === null ? [] : [balance])];
  for (const lot of [...lotsAhead(record, issuances), ...outputs]) {
    const between = splitBetween(record, lot, splitDates);
    if (between !== undefined) {
      const [date, issued] = [data, lot.data].map((from) => field(from, 'date') ?? '');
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

/** The numbers below `count`, smallest first, each after those it needs. One on a circle, or after it, is left out. */
function inOrder(count: number, needs: ReadonlyArray<ReadonlySet<number>>): number[] {
  const waiting = needs.map((needed) => needed.size);
  const dependents = needs.map((): number[] => []);
  needs.forEach((needed, item) => needed.forEach((other) => dependents[other]?.push(item)));
  const ready = new MinHeap();
  for (let item = 0; item < count; item += 1) if (waiting[item] === 0) ready.push(item);
  const ordered: number[] = [];
  for (let item = ready.pop(); item !== undefined; item = ready.pop()) {
    ordered.push(item);
    for (const dependent of dependents[item] ?? []) {
      const left = (waiting[dependent] ?? 0) - 1;
      waiting[dependent] = left;
      if (left === 0) ready.push(dependent);
    }
  }
  return ordered;
}

/** What a unit needs, by place. */
interface Needs {
  /** The units that write what its operation reads, or names but for its results */
  before: Set<number>;
  /** Those that write a result it names, or a class that a class converts into. In one update they may follow it */
  results: Set<number>;
}

function needsOf(sorted: readonly Unit[]): Needs[] {
  const creators = new Map<string, number>();
  const writers = new Map<string, number>();
  const splitsOf = new Map<string, Array<{ date: string; place: number }>>();
  sorted.forEach((unit, place) => {
    for (const { entityType, id, data } of membersOf(unit)) {
      if (!writers.has(keyOf(entityType, id))) writers.set(keyOf(entityType, id), place);
      const securityId = ISSUANCE_TYPES.has(entityType) ? field(data, 'security_id') : null;
      if (securityId !== null && !creators.has(securityId)) creators.set(securityId, place);
    }
    if (unit.record.entityType !== 'stockClassSplit') return;
    const { stock_class_id: stockClassId, date } = unit.record.data as OcfStockClassSplit;
    const known = splitsOf.get(stockClassId);
    if (known === undefined) splitsOf.set(stockClassId, [{ date, place }]);
    else known.push({ date, place });
  });
  return sorted.map((unit, place) => {
    const [before, results] = [new Set<number>(), new Set<number>()];
    const need = (needed: Set<number>, other: number | undefined): void => {
      if (other !== undefined && other !== place) needed.add(other);
    };
    for (const { entityType, data } of membersOf(unit)) {
      const { records, issuanceIds, triggerOf } = referencesOf(entityType, data);
      for (const { entityType: type, objectId } of records) {
        // Classes may convert into each other, and documents may relate to each other
        need(
          entityType === 'stockClass' || entityType === 'document' ? results : before,
          writers.get(keyOf(type, objectId))
        );
      }
      for (const id of issuanceIds) {
        for (const type of ISSUANCE_TYPES) need(before, writers.get(keyOf(type, id)));
      }
      // What an event names and does not write exists before it
      for (const { securityId, kind } of usesOf(entityType, data)) {
        need(kind === 'results' ? results : before, creators.get(securityId));
      }
      for (const securityId of consumedSecurities(entityType, data)) need(before, creators.get(securityId));
      for (const securityId of outputSecurities(entityType, data)) need(results, creators.get(securityId));
      if (triggerOf !== null) need(before, creators.get(triggerOf));
      // A lot dated after its event reflects the splits up to its own date
      if (entityType !== 'stockIssuance') continue;
      const { stock_class_id: stockClassId, date } = data as OcfStockIssuance;
      for (const split of splitsOf.get(stockClassId) ?? []) if (split.date <= date) need(before, split.place);
    }
    return { before, results };
  });
}

/**
 * The units by key, each after those that write what it needs, in groups that go into one update. A group holds one
 * unit, unless several share a transfer's result (`together`), with what lies between them, or name each other's
 * results. A unit that needs one with a refusal, or shares a group with it, gets one too.
 */
function orderUnits(units: readonly Unit[], together: ReadonlyArray<readonly SourceRecord[]>): Unit[][] {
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
  const needs = needsOf(sorted);

  // Each group is a circle of units, so those that share a lot are put on one
  const links = new Map(needs.map(({ before, results }, place) => [place, [...before, ...results]]));
  const placeOf = new Map(sorted.map(({ record }, place) => [record, place]));
  for (const events of together) {
    const places = events.flatMap((event) => placeOf.get(event) ?? []);
    places.forEach((place, i) => links.get(place)?.push(places[(i + 1) % places.length] ?? place));
  }
  const groups = stronglyConnectedGroups(links)
    .map((group) => group.sort((a, b) => a - b))
    .sort(([a = 0], [b = 0]) => a - b);
  const groupOf = new Map(groups.flatMap((group, at) => group.map((place): [number, number] => [place, at])));
  const groupNeeds = groups.map((group, at) => {
    const needed = new Set<number>();
    for (const place of group) {
      for (const other of links.get(place) ?? []) needed.add(groupOf.get(other) ?? at);
    }
    needed.delete(at);
    return needed;
  });

  // The record that a group is left out for, by its ID
  const leftOut = new Map<number, string>();
  return inOrder(groups.length, groupNeeds).map((at) => {
    const group = groups[at] ?? [];
    const members = group.flatMap((place) => sorted[place] ?? []);
    const within = new Map(group.map((place, i) => [place, i]));
    const order = inOrder(
      group.length,
      group.map((place) => new Set([...(needs[place]?.before ?? [])].flatMap((other) => within.get(other) ?? [])))
    );
    const own = members.find(({ refusal }) => refusal !== undefined)?.record.id;
    const cause = own ?? [...(groupNeeds[at] ?? [])].flatMap((other) => leftOut.get(other) ?? [])[0];
    if (cause === undefined && order.length === group.length) return order.flatMap((i) => members[i] ?? []);
    leftOut.set(at, own ?? members[0]?.record.id ?? '');
    const reason =
      cause === undefined ? 'It needs a record that needs it in turn' : `It needs ${cause}, which is left out`;
    return members.map((unit) => ({ ...unit, refusal: unit.refusal ?? reason }));
  });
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

  const { units, together } = buildUnits(
    records.filter(({ entityType }) => entityType !== 'issuer'),
    new Set(records.map(({ entityType, id }) => keyOf(entityType, id)))
  );

  const updates: UpdateOperation[][] = [];
  let current: UpdateOperation[] = [];
  let bytes = 0;
  const flush = (): void => {
    if (current.length > 0) updates.push(current);
    current = [];
    bytes = 0;
  };
  for (const group of orderUnits(units, together)) {
    const operations: UpdateOperation[] = [];
    for (const unit of group) {
      if (unit.refusal === undefined) operations.push(operationOf(unit));
      else for (const member of membersOf(unit)) leaveOut(member, unit.refusal);
    }
    const size = operations.reduce((sum, operation) => sum + Buffer.byteLength(JSON.stringify(operation)), 0);
    if (bytes + size > maxUpdateBytes) flush();
    current.push(...operations);
    bytes += size;
  }
  flush();
  unplanned.sort((a, b) => a.position - b.position);
  return { issuer: issuer === undefined ? null : (issuer.data as OcfIssuer), updates, unplanned };
}
