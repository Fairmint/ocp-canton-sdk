/**
 * The lots an update must state again (`UpdateCorrectLot`), and what to state of them.
 *
 * A lot follows its issuance, its class's splits and the accelerations on it, and the ledger applies each of these as it
 * is written. Three things leave a lot behind its records: a split recorded, corrected or deleted on or before the lot's
 * last event; an acceleration corrected, deleted, or written after a later one; and an issuance corrected after an
 * acceleration or a snapshot. The ledger cannot list records, so the writer states such a lot again, replayed from the
 * records as the update leaves them.
 */

import { OcpErrorCodes } from '../errors/codes';
import { OcpValidationError } from '../errors/OcpValidationError';
import type { OcfStockClassSplit, OcfStockIssuance, OcfVestingAcceleration, Vesting } from '../types/native';
import type {
  CorrectLotOperation,
  LotVesting,
  RecordedSplit,
  StockLotState,
  UpdateOperation,
  VestedSnapshot,
} from '../types/register';
import { ocfDeepEqual } from '../utils/ocfComparison';
import { maxDate, requireDate } from './dates';
import { toUnits } from './numeric';
import { consumedSecurities, createdRecords } from './references';
import type { RegisterIndex } from './registerIndex';
import { isCurrentLot, sameSplits, scaleQuantityAcross, scaleTranches, splitsDatedIn, splitsThrough } from './splits';
import { accelerateTranches, clampSchedule } from './vesting';

/** A lot that an update leaves behind its records. */
export interface LotToCorrect {
  securityId: string;
  /** `splits`: it lacks a split of its class, or has one that is gone; `vesting`: its tranches or snapshot */
  reason: 'splits' | 'vesting';
  /** Where a `correctLot` belongs: before the operation at this place, which ends the lot, or after the last one */
  operationIndex: number;
}

/** What the records do not say of a corrected lot. */
export interface CorrectLotOptions {
  /** The date to state the lot at (default: that of its last event). Set it back for an event dated before a split */
  date?: string;
  /** On vesting terms: the TA's snapshot in the units of that date, `null` for none (default: the lot's own) */
  snapshot?: VestedSnapshot | null;
}

/** An issuance's lot vesting, before any split or acceleration (`Splits.lotVestingOf`). */
export function lotVestingOf(issuance: OcfStockIssuance): LotVesting {
  const { quantity, vestings = [], vesting_terms_id: termsId } = issuance;
  if (vestings.length > 0) return { kind: 'tranches', tranches: clampSchedule(quantity, vestings) };
  return termsId === undefined ? { kind: 'none' } : { kind: 'on_terms', vesting_terms_id: termsId };
}

/** The records that decide a lot's figures, as an update leaves them. */
interface LotRecords {
  issuance: OcfStockIssuance;
  splits: readonly RecordedSplit[];
  accelerations: readonly OcfVestingAcceleration[];
}

const byDateThenId = (a: { date: string; id: string }, b: { date: string; id: string }): number =>
  a.date < b.date ? -1 : a.date > b.date ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/**
 * An issuance's tranches on a date, through its class's splits and the accelerations in date order. An acceleration
 * dated ahead counts too, as the ledger applies each when it is written, unless a split still to come lies before it.
 */
function replayTranches({ issuance, splits, accelerations }: LotRecords, date: string): Vesting[] {
  let { quantity } = issuance;
  let tranches = clampSchedule(quantity, issuance.vestings ?? []);
  const due = [...splitsDatedIn(splits, issuance.date, date)];
  const applyThrough = (until: string): void => {
    for (let [split] = due; split !== undefined && split.date <= until; [split] = due) {
      due.shift();
      quantity = scaleQuantityAcross(quantity, [split], '0001-01-01', split.date);
      tranches = scaleTranches(split.ratio, tranches);
    }
  };
  for (const { date: accelerated, quantity: asked } of [...accelerations].sort(byDateThenId)) {
    if (accelerated > date && splitsDatedIn(splits, date, accelerated).length > 0) break;
    // On the day of a split the shares are those after it
    applyThrough(accelerated);
    if (toUnits(asked) <= 0n) continue;
    // One dated before the issuance is brought through the splits between them
    const shares = accelerated < issuance.date ? scaleQuantityAcross(asked, splits, accelerated, issuance.date) : asked;
    tranches = accelerateTranches(accelerated, shares, quantity, tranches);
  }
  applyThrough(date);
  return tranches;
}

const LOT_TERMS = ['quantity', 'stock_class_id', 'date', 'vestings', 'vesting_terms_id'] as const;

/** Whether two issuances give a lot the same terms, its holder aside. */
function sameTerms(one: OcfStockIssuance, other: OcfStockIssuance): boolean {
  return LOT_TERMS.every((field) => ocfDeepEqual({ [field]: one[field] }, { [field]: other[field] }));
}

/** A lot as the operations before some place leave it: what the book holds of it, with their changes. */
interface FollowedLot {
  /** Its lot in the book; `null` for a security that the update issues */
  loaded: StockLotState | null;
  /** Its issuance in the book, if any */
  loadedIssuance: OcfStockIssuance | null;
  /** `null` when the operations delete it */
  issuance: OcfStockIssuance | null;
  /** The date of the event that writes the issuance in this update */
  writtenOn: string | null;
  accelerations: Map<string, OcfVestingAcceleration>;
  /** Whether an acceleration on it was corrected, deleted, or written after a later one or a split */
  isReordered: boolean;
  /** Whether a stock event, of the book or of the operations, has ended it */
  isEnded: boolean;
  /** Whether an acceleration was recorded on it after it ended, which left its tranches as they were */
  acceleratedSince: boolean;
}

/** Follows the stock lots of a book through operations, as far as what a `correctLot` states of them. */
class LotFollower {
  private readonly followed = new Map<string, FollowedLot | null>();
  private readonly changedSplits = new Map<string, RecordedSplit[]>();

  constructor(private readonly index: RegisterIndex) {}

  /** The lots that the operations so far touched. */
  touched(): IterableIterator<string> {
    return this.followed.keys();
  }

  changedClasses(): IterableIterator<string> {
    return this.changedSplits.keys();
  }

  splitsOf(stockClassId: string): readonly RecordedSplit[] {
    return this.changedSplits.get(stockClassId) ?? this.index.classSplitsOf(stockClassId)?.classSplits.splits ?? [];
  }

  /** A stock security of the book or of the operations so far; `null` for any other. */
  of(securityId: string): FollowedLot | null {
    const known = this.followed.get(securityId);
    if (known !== undefined) return known;
    const loaded = this.index.lotOf(securityId)?.lot ?? null;
    const issuance = this.index.issuanceOf(securityId);
    const loadedIssuance = issuance?.entityType === 'stockIssuance' ? issuance.data : null;
    const accelerations = this.index
      .recordsNaming(securityId)
      .flatMap((record) => (record.entityType === 'vestingAcceleration' && record.data !== null ? [record.data] : []));
    const lot: FollowedLot | null =
      loaded === null && accelerations.length === 0
        ? null
        : {
            loaded,
            loadedIssuance,
            issuance: loadedIssuance,
            writtenOn: null,
            accelerations: new Map(accelerations.map((one) => [one.id, one])),
            isReordered: false,
            isEnded: loaded !== null && loaded.ended !== null,
            acceleratedSince: loaded?.ended?.accelerated_since ?? false,
          };
    // A security without a lot yet may get one from a later operation, so it is not remembered as none.
    if (lot !== null) this.followed.set(securityId, lot);
    return lot;
  }

  apply(operation: UpdateOperation): void {
    if (operation.kind === 'edit') this.edit(operation);
    else if (operation.kind === 'delete') this.remove(operation.type, operation.objectId);
    else if (operation.kind === 'create') {
      const [event] = createdRecords(operation);
      const { date } = (event?.data ?? {}) as { date?: string };
      // A reissuance states no quantity, so its outputs are in the units of their own dates
      const eventDate = event?.entityType === 'stockReissuance' ? undefined : date;
      for (const { entityType, data } of createdRecords(operation)) {
        for (const securityId of consumedSecurities(entityType, data)) {
          const lot = this.of(securityId);
          if (lot !== null) lot.isEnded = true;
        }
        if (entityType === 'stockIssuance') this.issue(data as OcfStockIssuance, eventDate);
        if (entityType === 'vestingAcceleration') this.accelerate(data as OcfVestingAcceleration);
        if (entityType === 'stockClassSplit') this.split(data as OcfStockClassSplit);
      }
    }
  }

  private issue(issuance: OcfStockIssuance, eventDate: string | undefined): void {
    const before = this.of(issuance.security_id);
    this.followed.set(issuance.security_id, {
      loaded: null,
      loadedIssuance: null,
      issuance,
      writtenOn: eventDate ?? issuance.date,
      accelerations: before?.accelerations ?? new Map<string, OcfVestingAcceleration>(),
      // Written before the lot, they are on none of its tranches
      isReordered: (before?.accelerations.size ?? 0) > 0,
      isEnded: false,
      acceleratedSince: false,
    });
  }

  private accelerate(acceleration: OcfVestingAcceleration): void {
    const { id, date, security_id: securityId } = acceleration;
    const lot = this.of(securityId);
    if (lot === null) {
      this.followed.set(securityId, {
        loaded: null,
        loadedIssuance: null,
        issuance: null,
        writtenOn: null,
        accelerations: new Map([[id, acceleration]]),
        isReordered: true,
        isEnded: false,
        acceleratedSince: false,
      });
      return;
    }
    if (lot.isEnded) {
      lot.acceleratedSince = true;
      lot.accelerations.set(id, acceleration);
      return;
    }
    const isLate = [...lot.accelerations.values()].some((other) => other.date > date);
    const splits = lot.issuance === null ? [] : this.splitsOf(lot.issuance.stock_class_id);
    const lotDate = lot.loaded?.last_event_date ?? lot.writtenOn ?? date;
    const isBehindSplit = date < lotDate && splitsDatedIn(splits, date, lotDate).length > 0;
    lot.isReordered ||= isLate || isBehindSplit;
    lot.accelerations.set(id, acceleration);
  }

  private split(split: OcfStockClassSplit): void {
    const { id, date, split_ratio: ratio, stock_class_id: stockClassId } = split;
    const recorded: RecordedSplit = { split_id: id, date, ratio };
    const others = this.splitsOf(stockClassId).filter((known) => known.split_id !== id);
    // Splits of one date stay in the order they were recorded
    const place = others.findIndex((known) => known.date > date);
    this.changedSplits.set(
      stockClassId,
      place === -1 ? [...others, recorded] : [...others.slice(0, place), recorded, ...others.slice(place)]
    );
  }

  private edit(operation: Extract<UpdateOperation, { kind: 'edit' }>): void {
    if (operation.type === 'stockClassSplit') this.split(operation.data);
    if (operation.type === 'stockIssuance') {
      const lot = this.of(operation.data.security_id);
      if (lot !== null) lot.issuance = operation.data;
    }
    if (operation.type !== 'vestingAcceleration') return;
    const { data } = operation;
    const lot = this.of(data.security_id);
    const before = lot?.accelerations.get(data.id);
    if (lot === null || before === undefined) return;
    lot.isReordered ||= before.date !== data.date || toUnits(before.quantity) !== toUnits(data.quantity);
    lot.accelerations.set(data.id, data);
  }

  private remove(entityType: Extract<UpdateOperation, { kind: 'delete' }>['type'], objectId: string): void {
    const data: object | null | undefined = this.index.record(entityType, objectId)?.data;
    if (data === undefined || data === null) return;
    if (entityType === 'stockClassSplit') {
      const { stock_class_id: stockClassId } = data as OcfStockClassSplit;
      const left = this.splitsOf(stockClassId).filter(({ split_id: splitId }) => splitId !== objectId);
      this.changedSplits.set(stockClassId, left);
    }
    if (entityType === 'stockIssuance') {
      const lot = this.of((data as OcfStockIssuance).security_id);
      if (lot !== null) lot.issuance = null;
    }
    if (entityType === 'vestingAcceleration') {
      const lot = this.of((data as OcfVestingAcceleration).security_id);
      if (lot?.accelerations.delete(objectId) === true) lot.isReordered = true;
    }
    for (const securityId of consumedSecurities(entityType, data)) {
      const lot = this.of(securityId);
      if (lot !== null) lot.isEnded = false;
    }
  }
}

/** The date a lot is stated at when nothing else is asked: its last event's, as the ledger keeps it. */
function dateOf(lot: FollowedLot, issuance: OcfStockIssuance, splits: readonly RecordedSplit[]): string {
  const { loaded, loadedIssuance, writtenOn } = lot;
  let date = maxDate(issuance.date, writtenOn ?? issuance.date);
  if (loaded !== null) {
    // An edit of the issuance moves a lot that no later event dated (`Corrections.editIssuance`)
    const isMoved = loaded.last_event_date !== loadedIssuance?.date;
    const kept = isMoved || loaded.holds.length > 0 ? loaded.last_event_date : loaded.hold_events_through;
    if (kept !== null) date = maxDate(date, kept);
  }
  // An acceleration of tranches after a split that the lot has yet to take brings the lot through the split
  if (lotVestingOf(issuance).kind !== 'tranches') return date;
  for (const { date: accelerated } of lot.accelerations.values()) {
    if (accelerated > date && splitsDatedIn(splits, date, accelerated).length > 0) date = accelerated;
  }
  return date;
}

/** Whether a lot vests just as its issuance says, with no acceleration or other statement since. */
function vestsAsIssued(lot: StockLotState, issuance: OcfStockIssuance): boolean {
  const { vesting, splits_applied: splits, last_event_date: date } = lot;
  if (vesting.kind !== 'tranches') return vesting.kind === lotVestingOf(issuance).kind;
  const issued = replayTranches({ issuance, splits, accelerations: [] }, date);
  return ocfDeepEqual({ vestings: vesting.tranches }, { vestings: issued });
}

/** Why a lot, as the operations so far leave it, must be stated again; `null` when the ledger gets there by itself. */
function reasonToCorrect(follower: LotFollower, securityId: string): LotToCorrect['reason'] | null {
  const lot = follower.of(securityId);
  const issuance = lot?.issuance ?? null;
  if (lot === null || issuance === null) return null;
  const { loaded, loadedIssuance } = lot;
  const vesting = lotVestingOf(issuance);
  const isEdited = loadedIssuance !== null && !sameTerms(loadedIssuance, issuance);
  if (loaded === null) return lot.isReordered && vesting.kind === 'tranches' ? 'vesting' : null;
  // An issuance's edit brings its lot up to the splits, and an ended lot takes no event that would need them.
  if (!lot.isEnded && !isEdited && !isCurrentLot(follower.splitsOf(issuance.stock_class_id), loaded)) return 'splits';
  if (vesting.kind === 'tranches') {
    if (lot.isReordered || (!lot.isEnded && lot.acceleratedSince)) return 'vesting';
    return isEdited && !vestsAsIssued(loaded, loadedIssuance) ? 'vesting' : null;
  }
  return isEdited && loaded.snapshot !== null ? 'vesting' : null;
}

function requirePayloads(index: RegisterIndex): void {
  if (index.retainsPayloads) return;
  throw new OcpValidationError('index', 'Lots are corrected from their records: read the book with its payloads', {
    code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
    expectedType: 'an index read without `retainPayloads: false`',
  });
}

/** The lots an update leaves behind their records, those it already corrects aside. Compare {@link withLotCorrections}. */
export function findLotsToCorrect(index: RegisterIndex, operations: readonly UpdateOperation[]): LotToCorrect[] {
  requirePayloads(index);
  const settled = new Set(
    operations.flatMap((operation) => (operation.kind === 'correctLot' ? [operation.lot.security_id] : []))
  );
  const follower = new LotFollower(index);
  const found: LotToCorrect[] = [];
  const review = (securityId: string, operationIndex: number): void => {
    if (settled.has(securityId)) return;
    const reason = reasonToCorrect(follower, securityId);
    if (reason === null) return;
    settled.add(securityId);
    found.push({ securityId, reason, operationIndex });
  };
  operations.forEach((operation, place) => {
    // An event needs its lots up to date; once ended, they need no split.
    for (const { entityType, data } of createdRecords(operation)) {
      for (const securityId of consumedSecurities(entityType, data)) {
        review(securityId, place);
      }
    }
    follower.apply(operation);
  });
  for (const stockClassId of follower.changedClasses()) {
    for (const { lot } of index.lotsOfClass(stockClassId)) review(lot.security_id, operations.length);
  }
  for (const securityId of [...follower.touched()]) review(securityId, operations.length);
  return found;
}

function refusal(message: string, securityId: string, classification: string): OcpValidationError {
  return new OcpValidationError('securityId', message, {
    code: OcpErrorCodes.INVALID_FORMAT,
    classification,
    receivedValue: securityId,
  });
}

function correction(follower: LotFollower, securityId: string, options: CorrectLotOptions): CorrectLotOperation {
  const lot = follower.of(securityId);
  const issuance = lot?.issuance ?? null;
  if (lot === null || issuance === null) {
    throw refusal(`Security ${securityId} has no stock issuance on the book`, securityId, 'register_lot_not_found');
  }
  const { loaded } = lot;
  const splits = follower.splitsOf(issuance.stock_class_id);
  const date = options.date === undefined ? dateOf(lot, issuance, splits) : requireDate(options.date, 'options.date');
  if (date < issuance.date) {
    throw refusal(
      `Security ${securityId} was issued on ${issuance.date}, after ${date}: correct one of the dates first`,
      securityId,
      'lot_issued_later'
    );
  }
  if (loaded !== null && loaded.holds.length > 0 && date !== loaded.last_event_date) {
    throw refusal(
      `Security ${securityId} carries an open hold, so its last event stays on ${loaded.last_event_date}`,
      securityId,
      'lot_on_hold'
    );
  }
  const given = lotVestingOf(issuance);
  const vesting: LotVesting | null =
    given.kind === 'tranches' && lot.accelerations.size > 0
      ? {
          kind: 'tranches',
          tranches: replayTranches({ issuance, splits, accelerations: [...lot.accelerations.values()] }, date),
        }
      : null;
  let snapshot = options.snapshot ?? null;
  if (options.snapshot === undefined && given.kind === 'on_terms' && loaded !== null && loaded.snapshot !== null) {
    const isSameUnits = sameSplits(loaded.splits_applied, splitsThrough(splits, date));
    if (!isSameUnits || loaded.snapshot.as_of > date) {
      throw refusal(
        `Security ${securityId} is on vesting terms, and its snapshot is ${isSameUnits ? `as of ${loaded.snapshot.as_of}, after ${date}` : 'in the units of other splits'}: give the snapshot as of ${date} or before it, in the units of that date, or null`,
        securityId,
        'snapshot_unknown'
      );
    }
    ({ snapshot } = loaded);
  }
  return { kind: 'correctLot', lot: { security_id: securityId, last_event_date: date, vesting, snapshot } };
}

/**
 * The operation that states a stock lot again after some operations, replayed from its records: its issuance, the splits
 * of its class and the accelerations on it, in date order. It replaces vesting that was stated by hand.
 *
 * For an event entered late, dated before a split its lot has taken, state the lot at the event's date
 * (`options.date`), and write the event after it in the same update.
 *
 * @param operations - The operations of the update that come before it
 * @throws OcpValidationError when the security has no issuance after the operations, a lot on hold would move to
 *   another date, or the lot's snapshot does not fit the date's units and `options.snapshot` does not state one
 */
export function correctLotAfter(
  index: RegisterIndex,
  securityId: string,
  operations: readonly UpdateOperation[] = [],
  options: CorrectLotOptions = {}
): CorrectLotOperation {
  requirePayloads(index);
  const follower = new LotFollower(index);
  for (const operation of operations) follower.apply(operation);
  return correction(follower, securityId, options);
}

/**
 * An update's operations with a `correctLot` for each lot they would leave behind its records
 * ({@link findLotsToCorrect}): before the event that ends the lot, or else at the end.
 *
 * @param snapshots - The snapshots, by security ID, of lots on vesting terms whose own no longer fits
 * @throws OcpValidationError as {@link correctLotAfter}
 */
export function withLotCorrections(
  index: RegisterIndex,
  operations: readonly UpdateOperation[],
  snapshots: ReadonlyMap<string, VestedSnapshot | null> = new Map()
): UpdateOperation[] {
  const byPlace = new Map<number, string[]>();
  for (const { securityId, operationIndex } of findLotsToCorrect(index, operations)) {
    const known = byPlace.get(operationIndex);
    if (known === undefined) byPlace.set(operationIndex, [securityId]);
    else known.push(securityId);
  }
  if (byPlace.size === 0) return [...operations];
  const follower = new LotFollower(index);
  const correctionsAt = (place: number): UpdateOperation[] =>
    (byPlace.get(place) ?? []).map((securityId) => {
      const snapshot = snapshots.get(securityId);
      return correction(follower, securityId, snapshot === undefined ? {} : { snapshot });
    });
  const completed = operations.flatMap((operation, place): UpdateOperation[] => {
    const before = correctionsAt(place);
    follower.apply(operation);
    return [...before, operation];
  });
  return [...completed, ...correctionsAt(operations.length)];
}
