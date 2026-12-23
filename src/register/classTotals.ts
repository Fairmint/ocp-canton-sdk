/**
 * Whether a correction leaves a stock class with the shares its records give.
 *
 * The register sees one write at a time. An event's output may stay when the event and its source are deleted, as its
 * shares are nowhere else then; if a later correction brings the source back, both are outstanding and the ledger finds
 * nothing wrong. Nor does it check the quantity of a lot that several events result in when one of them is deleted. The
 * contract leaves it to its writer to compare the class's total with the corrected records.
 */

import { OcpErrorCodes } from '../errors/codes';
import { OcpValidationError } from '../errors/OcpValidationError';
import { OCF_OBJECT_TYPE_TO_ENTITY_TYPE, type OcfEntityType } from '../functions/OpenCapTable/capTable/entityTypes';
import type { OcfStockClassSplit, OcfStockIssuance } from '../types/native';
import type { RegisterRecord, SplitRatio, UpdateOperation } from '../types/register';
import { BookEvents } from './events';
import { fromUnits, toUnits } from './numeric';
import {
  consumedSecurities,
  createdRecords,
  namedBalance,
  namesAnyInstrument,
  resultingSecurities,
} from './references';
import type { RegisterIndex } from './registerIndex';

/** A class whose outstanding shares after an update are not what the records give, in the units after its last split. */
export interface ClassTotalDifference {
  stockClassId: string;
  /** What the records give */
  expected: string;
  /** What the class's lots hold */
  actual: string;
}

/** A lot that a deleted event resulted in as others do, and that keeps the quantity it had with the event's part. */
export interface UncorrectedSharedLot {
  securityId: string;
  stockClassId: string;
  quantity: string;
  /** The operation that deletes the event, by place */
  operationIndex: number;
}

interface DatedSplit {
  readonly date: string;
  readonly ratio: SplitRatio;
}

/** Shares in the units after a class's last split, and how far rounding at each split may have moved them. */
interface Total {
  units: bigint;
  slack: bigint;
}

/** Sums quantities by class, each brought through the splits of its class dated after it. */
class Totals {
  readonly byClass = new Map<string, Total>();

  constructor(private readonly splitsOf: (stockClassId: string) => readonly DatedSplit[]) {}

  add(stockClassId: string, quantity: string, date: string, sign: 1n | -1n): void {
    let units = toUnits(quantity, 'quantity');
    let slack = 0n;
    for (const { date: splitDate, ratio } of this.splitsOf(stockClassId)) {
      if (splitDate <= date) continue;
      const [numerator, denominator] = [toUnits(ratio.numerator), toUnits(ratio.denominator)];
      if (numerator <= 0n || denominator <= 0n) continue;
      const scaled = units * numerator;
      units = scaled / denominator;
      slack = (slack * numerator) / denominator + (scaled % denominator === 0n && slack === 0n ? 0n : 2n);
    }
    const total = this.byClass.get(stockClassId) ?? { units: 0n, slack: 0n };
    this.byClass.set(stockClassId, { units: total.units + sign * units, slack: total.slack + slack });
  }
}

interface Lot {
  stockClassId: string;
  quantity: string;
  date: string;
}

const lotOf = ({ stock_class_id: stockClassId, quantity, date }: OcfStockIssuance): Lot => ({
  stockClassId,
  quantity,
  date,
});

/** The shares that an event retired of its source, or converted. */
function reducedBy(entityType: OcfEntityType, event: object): string | null {
  const { quantity, quantity_converted: converted } = event as { quantity?: string; quantity_converted?: string };
  if (entityType === 'stockCancellation' || entityType === 'stockRepurchase') return quantity ?? null;
  return entityType === 'stockConversion' ? (converted ?? null) : null;
}

/** An event that the update deletes. */
interface DeletedEvent {
  record: RegisterRecord;
  operationIndex: number;
  /** Whether what its results hold does not follow from what its sources held: it converts, or crosses classes */
  isConverting: boolean;
}

/** The events of one update into a lot of the book. */
interface ResultLot {
  issuance: OcfStockIssuance;
  deleted: DeletedEvent[];
  /** The sources of the events that the update writes and that name the lot */
  namedFrom: string[][];
  /** Whether such an event converts */
  converting: boolean[];
}

/** What the corrections of one update do to the shares outstanding, and what the records they change account for. */
class CorrectedTotals {
  readonly actual: Totals;
  readonly explained: Totals;
  /** Classes in which a shared lot's part of a deleted event is unknown */
  readonly unknown = new Set<string>();
  readonly uncorrected: UncorrectedSharedLot[] = [];
  private readonly events: BookEvents;
  private readonly lots = new Map<string, Lot | null>();
  private readonly deleted = new Set<string>();
  private readonly undone: DeletedEvent[] = [];
  private readonly edited = new Map<string, OcfStockIssuance>();
  /** The securities that the update's deleted events wrote */
  private readonly unwritten = new Set<string>();
  /** The lots of the book that the update's deleted events, or its new ones, result in */
  private readonly results = new Map<string, ResultLot>();

  constructor(
    private readonly index: RegisterIndex,
    private readonly operations: readonly UpdateOperation[],
    splitsOf: (stockClassId: string) => readonly DatedSplit[]
  ) {
    this.events = new BookEvents(index);
    this.actual = new Totals(splitsOf);
    this.explained = new Totals(splitsOf);
    operations.forEach((operation, operationIndex) => {
      if (operation.kind === 'edit' && operation.type === 'stockIssuance') {
        this.edited.set(operation.data.security_id, operation.data);
      }
      if (operation.kind !== 'delete') return;
      const record = index.record(operation.type, operation.objectId) as RegisterRecord | null;
      if (record === null) return;
      this.deleted.add(record.contractId);
      if (this.events.of(record).consumed.size === 0) return;
      this.undone.push({ record, operationIndex, isConverting: this.isConverting(record) });
    });
    if (this.undone.length === 0) return;
    for (const event of this.undone) {
      const { consumed, outputs, wrote } = this.events.of(event.record);
      for (const securityId of wrote) this.unwritten.add(securityId);
      for (const securityId of outputs) {
        if (!consumed.has(securityId)) this.resultLot(securityId)?.deleted.push(event);
      }
    }
    this.follow();
    for (const lot of this.results.values()) this.settle(lot);
  }

  /** The lots whose quantities the correction of an event decides, `null` for a security without a stock issuance. */
  private resultLot(securityId: string): ResultLot | null {
    const known = this.results.get(securityId);
    if (known !== undefined) return known;
    const issuance = this.issuance(securityId);
    if (issuance === null) return null;
    const lot: ResultLot = { issuance, deleted: [], namedFrom: [], converting: [] };
    this.results.set(securityId, lot);
    return lot;
  }

  private data(record: RegisterRecord): object {
    return record.data ?? {};
  }

  /** The stock issuance of a security in the book as loaded. */
  private issuance(securityId: string): OcfStockIssuance | null {
    const record = this.index.issuanceOf(securityId);
    return record?.entityType === 'stockIssuance' ? (this.data(record) as OcfStockIssuance) : null;
  }

  private isDeleted(securityId: string): boolean {
    const record = this.index.issuanceOf(securityId);
    return record === null || this.deleted.has(record.contractId);
  }

  private isConverting(record: RegisterRecord): boolean {
    if (record.entityType === 'stockConversion') return true;
    const { consumed, outputs } = this.events.of(record);
    const classes = [...consumed, ...outputs].flatMap((id) => this.issuance(id)?.stock_class_id ?? []);
    return new Set(classes).size > 1;
  }

  /** The events of the book that result in a security, written or only named. */
  private eventsInto(securityId: string): RegisterRecord[] {
    return this.index.recordsNaming(securityId).filter((record) => {
      const { consumed, outputs } = this.events.of(record);
      return outputs.has(securityId) && !consumed.has(securityId);
    });
  }

  private move(securityId: string, next: Lot | null): void {
    const state = this.index.stateOf(securityId)?.state;
    const loaded =
      state === undefined
        ? null
        : { stockClassId: state.stock_class_id, quantity: state.quantity, date: state.last_event_date };
    const changed = this.lots.get(securityId);
    const previous = changed === undefined ? loaded : changed;
    if (previous !== null) this.count(this.actual, previous, -1n);
    if (next !== null) this.count(this.actual, next, 1n);
    this.lots.set(securityId, next);
  }

  private count(totals: Totals, { stockClassId, quantity, date }: Lot, sign: 1n | -1n): void {
    totals.add(stockClassId, quantity, date, sign);
  }

  private follow(): void {
    for (const operation of this.operations) {
      if (operation.kind === 'setState') {
        const {
          security_id: securityId,
          stock_class_id: stockClassId,
          quantity,
          last_event_date: date,
        } = operation.state;
        this.move(securityId, { stockClassId, quantity, date });
      } else if (operation.kind === 'endState') {
        this.move(operation.securityId, null);
      } else if (operation.kind === 'delete') {
        if (operation.type !== 'stockIssuance') continue;
        const issuance = this.index.record('stockIssuance', operation.objectId)?.data;
        // One that a deleted event wrote goes with it, which the event's own shares account for
        if (issuance === undefined || issuance === null || this.unwritten.has(issuance.security_id)) continue;
        this.count(this.explained, lotOf(issuance), -1n);
      } else if (operation.kind !== 'edit') {
        this.create(operation);
      }
    }
    for (const event of this.undone) this.undo(event);
    // Last, as an event later in the update can make a lot one whose quantity its events decide
    for (const operation of this.operations) if (operation.kind === 'edit') this.edit(operation.type, operation.data);
  }

  /** What a new event does to its lots is what its records account for. */
  private create(operation: UpdateOperation): void {
    const [event, ...outputs] = createdRecords(operation);
    if (event === undefined) return;
    const sources = consumedSecurities(event.entityType, event.data);
    const written = event.entityType === 'stockIssuance' ? [event] : outputs;
    const named = this.namedLots(event.entityType, event.data, new Set(sources), written);
    // Shares that go to a lot of the book in the same class are still there: its new quantity has them
    const isKept = named.length > 0 && named.every(({ isConverting }) => !isConverting);
    for (const securityId of sources) {
      const lot = this.lots.get(securityId);
      const state = this.index.stateOf(securityId)?.state;
      if (!isKept && lot !== undefined && lot !== null) this.count(this.explained, lot, -1n);
      else if (!isKept && lot === undefined && state !== undefined) {
        const { stock_class_id: stockClassId, quantity, last_event_date: date } = state;
        this.count(this.explained, { stockClassId, quantity, date }, -1n);
      }
      this.move(securityId, null);
    }
    for (const { data } of written) {
      const issuance = data as OcfStockIssuance;
      if (!isKept) this.count(this.explained, lotOf(issuance), 1n);
      this.lots.set(issuance.security_id, null);
      this.move(issuance.security_id, lotOf(issuance));
    }
  }

  /** The lots of the book that a new conversion or reissuance names without writing them. */
  private namedLots(
    entityType: OcfEntityType,
    data: object,
    sources: ReadonlySet<string>,
    written: ReadonlyArray<{ data: object }>
  ): Array<{ isConverting: boolean }> {
    if (!namesAnyInstrument(entityType)) return [];
    const own = new Set(written.map((output) => (output.data as OcfStockIssuance).security_id));
    const [source] = [...sources].map((id) => this.lots.get(id)?.stockClassId ?? this.issuance(id)?.stock_class_id);
    return resultingSecurities(entityType, data).flatMap((securityId) => {
      const lot = own.has(securityId) || sources.has(securityId) ? null : this.resultLot(securityId);
      if (lot === null) return [];
      lot.namedFrom.push([...sources]);
      const isConverting = entityType === 'stockConversion' || lot.issuance.stock_class_id !== source;
      lot.converting.push(isConverting);
      return [{ isConverting }];
    });
  }

  /** What the deletion of an event gives back to the class of its sources. What it takes back is {@link settle}'s. */
  private undo({ record, isConverting }: DeletedEvent): void {
    const { date } = this.data(record) as { date: string };
    const issued = [...this.events.of(record).consumed].flatMap((securityId) => this.issuance(securityId) ?? []);
    const [source] = issued;
    const reduced = reducedBy(record.entityType, this.data(record));
    if (reduced !== null) {
      if (source === undefined) return;
      this.count(this.explained, { stockClassId: source.stock_class_id, quantity: reduced, date }, 1n);
    } else if (record.entityType === 'stockRetraction' || isConverting) {
      for (const lot of issued) this.count(this.explained, lotOf(lot), 1n);
    }
  }

  /** What becomes of a lot that a deleted event resulted in. */
  private settle({ issuance, deleted, namedFrom, converting }: ResultLot): void {
    const { security_id: securityId, stock_class_id: stockClassId } = issuance;
    // A balance is what an event left of its source, so with the quantity it took it gives the source
    const isPriced = ({ record, isConverting }: DeletedEvent): boolean =>
      isConverting &&
      (namedBalance(record.entityType, this.data(record)) !== securityId ||
        reducedBy(record.entityType, this.data(record)) === null);
    const ways = new Set([...deleted.map(isPriced), ...converting]);
    const edited = this.edited.get(securityId);
    const next = this.isDeleted(securityId) ? null : (edited ?? issuance);
    if (ways.size > 1) {
      // Some of its shares follow from the sources of its events and some do not, and nothing tells them apart
      for (const lot of [issuance, next]) if (lot !== null) this.unknown.add(lot.stock_class_id);
      return;
    }
    const standing = this.eventsInto(securityId).filter(({ contractId }) => !this.deleted.has(contractId));
    const isHeld = standing.length > 0 || namedFrom.length > 0;
    // An output that stays when all its sources go is a lot of its own from now on
    const isAlone =
      !isHeld &&
      next !== null &&
      deleted.every(({ record }) => [...this.events.of(record).consumed].every((id) => this.isDeleted(id)));
    if (!ways.has(true)) {
      if (isAlone) this.count(this.explained, lotOf(next), 1n);
      return;
    }
    this.count(this.explained, lotOf(issuance), -1n);
    if (next === null || !(isHeld || isAlone)) return;
    this.count(this.explained, lotOf(next), 1n);
    if (isAlone || (edited !== undefined && toUnits(edited.quantity) !== toUnits(issuance.quantity))) return;
    // An event written again on the same source takes the place of the deleted one
    const replacing = new Set(namedFrom.flat());
    const left = deleted.find(({ record }) => ![...this.events.of(record).consumed].some((id) => replacing.has(id)));
    if (left === undefined) return;
    this.unknown.add(stockClassId);
    const { operationIndex } = left;
    this.uncorrected.push({ securityId, stockClassId, quantity: issuance.quantity, operationIndex });
  }

  private edit(entityType: OcfEntityType, data: object): void {
    const record = this.index.record(entityType, (data as { id: string }).id) as RegisterRecord | null;
    if (record === null) return;
    const before = this.data(record);
    if (entityType === 'stockIssuance') {
      const { security_id: securityId } = data as OcfStockIssuance;
      if (this.results.has(securityId)) return;
      const [writer] = this.eventsInto(securityId);
      // What an event wrote only moves with the event's own quantities, unless they are shares of another class
      if (writer !== undefined && writer.entityType !== 'stockConversion') return;
      if (writer !== undefined && namedBalance(writer.entityType, this.data(writer)) === securityId) return;
      this.count(this.explained, lotOf(before as OcfStockIssuance), -1n);
      this.count(this.explained, lotOf(data as OcfStockIssuance), 1n);
      return;
    }
    const [was, is] = [reducedBy(entityType, before), reducedBy(entityType, data)];
    const [sourceId] = this.events.of(record).consumed;
    const source = sourceId === undefined ? null : this.issuance(sourceId);
    if (was === null || is === null || source === null) return;
    const { date } = data as { date: string };
    this.count(this.explained, { stockClassId: source.stock_class_id, quantity: was, date }, 1n);
    this.count(this.explained, { stockClassId: source.stock_class_id, quantity: is, date }, -1n);
  }
}

function epochSplits(index: RegisterIndex, stockClassId: string): readonly DatedSplit[] {
  return index.epochOf(stockClassId)?.epoch.splits ?? [];
}

/** The shares outstanding in every class before the update. */
function outstanding(index: RegisterIndex, splitsOf: (stockClassId: string) => readonly DatedSplit[]): Totals {
  const totals = new Totals(splitsOf);
  for (const { state } of index.states()) {
    totals.add(state.stock_class_id, state.quantity, state.last_event_date, 1n);
  }
  return totals;
}

const NOTHING: Total = { units: 0n, slack: 0n };

function difference(stockClassId: string, expected: Total, actual: Total, slack: bigint): ClassTotalDifference[] {
  const gap = expected.units - actual.units;
  if ((gap < 0n ? -gap : gap) <= slack) return [];
  return [{ stockClassId, expected: fromUnits(expected.units), actual: fromUnits(actual.units) }];
}

/** What an update that deletes a stock event leaves to compare. */
export interface CorrectionTotals {
  changes: ClassTotalDifference[];
  /** The shared lots of another class than a deleted event's source that the update leaves as they were */
  uncorrected: UncorrectedSharedLot[];
}

/** {@link findClassTotalChanges}, with the lots that keep it from judging their classes. */
export function reviewClassTotals(index: RegisterIndex, operations: readonly UpdateOperation[]): CorrectionTotals {
  if (!operations.some(({ kind }) => kind === 'delete')) return { changes: [], uncorrected: [] };
  requirePayloads(index);
  const splitsOf = (stockClassId: string): readonly DatedSplit[] => epochSplits(index, stockClassId);
  const { actual, explained, unknown, uncorrected } = new CorrectedTotals(index, operations, splitsOf);
  const changed = [...new Set([...actual.byClass.keys(), ...explained.byClass.keys()])].flatMap((stockClassId) => {
    const [is, should] = [actual, explained].map(({ byClass }) => byClass.get(stockClassId) ?? NOTHING);
    if (is === undefined || should === undefined || unknown.has(stockClassId)) return [];
    return difference(stockClassId, should, is, is.slack + should.slack).length > 0
      ? [{ stockClassId, is, should }]
      : [];
  });
  if (changed.length === 0) return { changes: [], uncorrected };
  const before = outstanding(index, splitsOf).byClass;
  const changes = changed.map(({ stockClassId, is, should }) => {
    const { units } = before.get(stockClassId) ?? NOTHING;
    return { stockClassId, expected: fromUnits(units + should.units), actual: fromUnits(units + is.units) };
  });
  return { changes, uncorrected };
}

/**
 * The classes that a correction leaves with more or fewer shares outstanding than the records it changes account for.
 * It looks at updates that delete a stock event; for any other it finds nothing, and reads next to nothing. A class in
 * which a deleted conversion shared a lot that the update leaves as it was is not among them, as no record says how much
 * of the lot was the conversion's: `findUpdateWarnings` names the lot (`shared_lot`).
 *
 * @throws OcpValidationError when the index holds no record data (`retainPayloads: false`)
 */
export function findClassTotalChanges(
  index: RegisterIndex,
  operations: readonly UpdateOperation[]
): ClassTotalDifference[] {
  return reviewClassTotals(index, operations).changes;
}

/**
 * Compare the shares outstanding in each class of a book with those of an OCF source, such as the corrected records of
 * the company: a source's lots are the stock issuances that no event of it ends. Use it on the book a correction left.
 *
 * @throws OcpValidationError when a quantity or ratio of the source is no decimal
 */
export function compareClassTotals(index: RegisterIndex, source: readonly unknown[]): ClassTotalDifference[] {
  const ended = new Set<string>();
  const issuances: OcfStockIssuance[] = [];
  const splits = new Map<string, Array<DatedSplit & { id: string }>>();
  for (const object of source) {
    if (typeof object !== 'object' || object === null) continue;
    const { object_type: objectType } = object as { object_type?: string };
    const entityType = (OCF_OBJECT_TYPE_TO_ENTITY_TYPE as Readonly<Record<string, OcfEntityType | undefined>>)[
      objectType ?? ''
    ];
    if (entityType === undefined) continue;
    if (entityType === 'stockIssuance') issuances.push(object as OcfStockIssuance);
    if (entityType === 'stockClassSplit') {
      const { id, date, stock_class_id: stockClassId, split_ratio: ratio } = object as OcfStockClassSplit;
      splits.set(stockClassId, [...(splits.get(stockClassId) ?? []), { id, date, ratio }]);
    }
    for (const securityId of consumedSecurities(entityType, object)) ended.add(securityId);
  }
  for (const ofClass of splits.values()) {
    ofClass.sort((a, b) => (a.date === b.date ? (a.id < b.id ? -1 : 1) : a.date < b.date ? -1 : 1));
  }
  const expected = new Totals((stockClassId) => splits.get(stockClassId) ?? []);
  for (const issuance of issuances) {
    if (ended.has(issuance.security_id)) continue;
    expected.add(issuance.stock_class_id, issuance.quantity, issuance.date, 1n);
  }
  const actual = outstanding(index, (stockClassId) => epochSplits(index, stockClassId));
  return [...new Set([...expected.byClass.keys(), ...actual.byClass.keys()])].flatMap((stockClassId) => {
    const [should, is] = [expected, actual].map(({ byClass }) => byClass.get(stockClassId) ?? NOTHING);
    return should === undefined || is === undefined
      ? []
      : difference(stockClassId, should, is, should.slack + is.slack);
  });
}

function requirePayloads(index: RegisterIndex): void {
  if (index.retainsPayloads) return;
  throw new OcpValidationError(
    'index',
    'Class totals after a correction need the records: read the book without `retainPayloads: false`',
    { code: OcpErrorCodes.REQUIRED_FIELD_MISSING, expectedType: 'an index read with record payloads' }
  );
}
