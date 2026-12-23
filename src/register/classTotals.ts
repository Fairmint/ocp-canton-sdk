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
import { ENTITY_REGISTRY } from '../functions/OpenCapTable/capTable/batchTypes';
import { OCF_OBJECT_TYPE_TO_ENTITY_TYPE, type OcfEntityType } from '../functions/OpenCapTable/capTable/entityTypes';
import type { OcfStockClassSplit, OcfStockIssuance } from '../types/native';
import type { RegisterRecord, SplitRatio, UpdateOperation } from '../types/register';
import { Claims } from './claims';
import { isNamedOnly } from './inputs';
import { fromUnits, toUnits } from './numeric';
import { consumedSecurities, createdRecords, outputSecurities } from './references';
import type { RegisterIndex } from './registerIndex';

/** A class whose outstanding shares after an update are not what the records give, in the units after its last split. */
export interface ClassTotalDifference {
  stockClassId: string;
  /** What the records give */
  expected: string;
  /** What the class's lots hold */
  actual: string;
}

type DatedSplit = { readonly date: string; readonly ratio: SplitRatio };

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

/** What the corrections of one update do to the shares outstanding, and what the records they change account for. */
class CorrectedTotals {
  readonly actual: Totals;
  readonly explained: Totals;
  /** Classes in which a shared lot's part of a deleted event is unknown */
  readonly unknown = new Set<string>();
  private readonly claims: Claims;
  private readonly lots = new Map<string, Lot | null>();
  private readonly deleted = new Map<string, RegisterRecord>();
  private readonly edited = new Map<string, OcfStockIssuance>();
  /** The securities that the update's deleted events wrote */
  private readonly unwritten = new Set<string>();
  readonly deletesEvent: boolean;

  constructor(
    private readonly index: RegisterIndex,
    private readonly operations: readonly UpdateOperation[],
    splitsOf: (stockClassId: string) => readonly DatedSplit[]
  ) {
    this.claims = new Claims(index);
    this.actual = new Totals(splitsOf);
    this.explained = new Totals(splitsOf);
    for (const operation of operations) {
      if (operation.kind === 'edit' && operation.type === 'stockIssuance') {
        this.edited.set(operation.data.security_id, operation.data);
      }
      if (operation.kind !== 'delete') continue;
      const record = index.record(operation.type, operation.objectId) as RegisterRecord | null;
      if (record !== null) this.deleted.set(record.contractId, record);
    }
    const events = [...this.deleted.values()].filter((record) => this.sourcesOf(record).length > 0);
    this.deletesEvent = events.length > 0;
    if (!this.deletesEvent) return;
    for (const event of events) for (const securityId of this.writtenBy(event)) this.unwritten.add(securityId);
    this.follow();
  }

  private data(record: RegisterRecord): object {
    return record.data ?? {};
  }

  private sourcesOf(record: RegisterRecord): string[] {
    return consumedSecurities(record.entityType, this.data(record));
  }

  private writtenBy(record: RegisterRecord): string[] {
    const { entityType, objectId } = record;
    const key = { objectType: ENTITY_REGISTRY[entityType].objectType, objectId };
    const event = { entityType, data: this.data(record) };
    const sources = new Set(this.sourcesOf(record));
    return outputSecurities(entityType, event.data).filter(
      (id) => !sources.has(id) && !isNamedOnly(this.claims, key, event, id)
    );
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

  /** The events of the book that result in a security, written or only named. */
  private eventsInto(securityId: string): RegisterRecord[] {
    return this.index
      .recordsNaming(securityId)
      .filter(
        (record) =>
          outputSecurities(record.entityType, this.data(record)).includes(securityId) &&
          !this.sourcesOf(record).includes(securityId)
      );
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
      switch (operation.kind) {
        case 'setState': {
          const {
            security_id: securityId,
            stock_class_id: stockClassId,
            quantity,
            last_event_date: date,
          } = operation.state;
          this.move(securityId, { stockClassId, quantity, date });
          break;
        }
        case 'endState':
          this.move(operation.securityId, null);
          break;
        case 'delete': {
          const record = this.index.record(operation.type, operation.objectId) as RegisterRecord | null;
          if (record !== null) this.undo(record);
          break;
        }
        case 'edit':
          this.edit(operation.type, operation.data);
          break;
        default:
          this.create(operation);
      }
    }
  }

  /** What a new event does to its lots is what its records account for. */
  private create(operation: UpdateOperation): void {
    for (const { entityType, data } of createdRecords(operation)) {
      for (const securityId of consumedSecurities(entityType, data)) {
        const lot = this.lots.get(securityId);
        const state = this.index.stateOf(securityId)?.state;
        if (lot !== undefined && lot !== null) this.count(this.explained, lot, -1n);
        else if (lot === undefined && state !== undefined) {
          const { stock_class_id: stockClassId, quantity, last_event_date: date } = state;
          this.count(this.explained, { stockClassId, quantity, date }, -1n);
        }
        this.move(securityId, null);
      }
      if (entityType !== 'stockIssuance') continue;
      const issuance = data as OcfStockIssuance;
      this.count(this.explained, lotOf(issuance), 1n);
      this.lots.set(issuance.security_id, null);
      this.move(issuance.security_id, lotOf(issuance));
    }
  }

  private undo(record: RegisterRecord): void {
    if (record.entityType === 'stockIssuance') {
      const issuance = this.data(record) as OcfStockIssuance;
      // One that a deleted event wrote goes with it, which the event's own shares account for
      if (!this.unwritten.has(issuance.security_id)) this.count(this.explained, lotOf(issuance), -1n);
      return;
    }
    const sources = this.sourcesOf(record);
    if (sources.length === 0) return;
    const { date } = this.data(record) as { date: string };
    const issued = sources.flatMap((securityId) => this.issuance(securityId) ?? []);
    const [source] = issued;
    const written = this.writtenBy(record);
    const outputs = written.flatMap((securityId) => this.issuance(securityId) ?? []);
    const reduced = reducedBy(record.entityType, this.data(record));
    if (reduced !== null && source !== undefined) {
      this.count(this.explained, { stockClassId: source.stock_class_id, quantity: reduced, date }, 1n);
    }
    if (record.entityType === 'stockRetraction') {
      for (const lot of issued) this.count(this.explained, lotOf(lot), 1n);
    } else if (outputs.some(({ stock_class_id: stockClassId }) => stockClassId !== source?.stock_class_id)) {
      // Shares that went from one class to another
      const { balance_security_id: balanceId } = this.data(record) as { balance_security_id?: string };
      if (reduced === null) for (const lot of issued) this.count(this.explained, lotOf(lot), 1n);
      for (const lot of outputs) {
        if (lot.security_id === balanceId) continue;
        this.count(this.explained, lotOf(lot), -1n);
        if (this.eventsInto(lot.security_id).length > 1) this.unknown.add(lot.stock_class_id);
      }
    }
    for (const securityId of outputSecurities(record.entityType, this.data(record))) {
      const lot = this.issuance(securityId);
      if (lot === null || lot.stock_class_id === source?.stock_class_id || written.includes(securityId)) continue;
      // It only named a lot of another class, and nothing says how much of it is this event's
      this.unknown.add(lot.stock_class_id);
    }
    // An output that stays when all its sources go is a lot of its own from now on
    if (!sources.every((securityId) => this.isDeleted(securityId))) return;
    for (const lot of outputs) {
      if (this.isDeleted(lot.security_id) || this.eventsInto(lot.security_id).length > 1) continue;
      this.count(this.explained, lotOf(this.edited.get(lot.security_id) ?? lot), 1n);
    }
  }

  private edit(entityType: OcfEntityType, data: object): void {
    const record = this.index.record(entityType, (data as { id: string }).id) as RegisterRecord | null;
    if (record === null) return;
    const before = this.data(record);
    if (entityType === 'stockIssuance') {
      const { security_id: securityId } = data as OcfStockIssuance;
      if (this.unwritten.has(securityId)) return;
      const [writer] = this.eventsInto(securityId);
      // What an event wrote only moves with the event's own quantities, unless they are shares of another class
      if (writer !== undefined && writer.entityType !== 'stockConversion') return;
      if (
        writer !== undefined &&
        (this.data(writer) as { balance_security_id?: string }).balance_security_id === securityId
      )
        return;
      this.count(this.explained, lotOf(before as OcfStockIssuance), -1n);
      this.count(this.explained, lotOf(data as OcfStockIssuance), 1n);
      return;
    }
    const [was, is] = [reducedBy(entityType, before), reducedBy(entityType, data)];
    const [sourceId] = this.sourcesOf(record);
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

/**
 * The classes that a correction leaves with more or fewer shares outstanding than the records it changes account for.
 * It looks at updates that delete a stock event; for any other it finds nothing, and reads next to nothing.
 *
 * @throws OcpValidationError when the index holds no record data (`retainPayloads: false`)
 */
export function findClassTotalChanges(
  index: RegisterIndex,
  operations: readonly UpdateOperation[]
): ClassTotalDifference[] {
  if (!operations.some(({ kind }) => kind === 'delete')) return [];
  requirePayloads(index);
  const splitsOf = (stockClassId: string): readonly DatedSplit[] => epochSplits(index, stockClassId);
  const { actual, explained, unknown, deletesEvent } = new CorrectedTotals(index, operations, splitsOf);
  if (!deletesEvent) return [];
  const changed = [...new Set([...actual.byClass.keys(), ...explained.byClass.keys()])].flatMap((stockClassId) => {
    const [is, should] = [actual, explained].map(({ byClass }) => byClass.get(stockClassId) ?? NOTHING);
    if (is === undefined || should === undefined || unknown.has(stockClassId)) return [];
    return difference(stockClassId, should, is, is.slack + should.slack).length > 0
      ? [{ stockClassId, is, should }]
      : [];
  });
  if (changed.length === 0) return [];
  const before = outstanding(index, splitsOf).byClass;
  return changed.flatMap(({ stockClassId, is, should }) => {
    const { units } = before.get(stockClassId) ?? NOTHING;
    return [{ stockClassId, expected: fromUnits(units + should.units), actual: fromUnits(units + is.units) }];
  });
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
