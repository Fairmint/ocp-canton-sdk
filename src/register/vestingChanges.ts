/**
 * The lots whose vesting an update leaves other than their records give.
 *
 * The register applies accelerations as they are written, and does not replay a lot when one of its records is corrected,
 * nor compare the vesting of a restated lot with them. So each lot whose vesting an update touches is followed through
 * its operations as the register follows it, and compared with its records as the update leaves them.
 */

import type { OcfStockIssuance, OcfVestingAcceleration } from '../types/native';
import type { RecordedSplit, StockVesting, UpdateOperation } from '../types/register';
import { toUnits } from './numeric';
import { consumedSecurities, createdRecords } from './references';
import type { RegisterIndex } from './registerIndex';
import {
  accelerate,
  accelerationsOn,
  comesLate,
  inDateOrder,
  keyOfTranches,
  recordsAfter,
  replayAll,
  splitsAfter,
  vestingOfIssuance,
  type LotOperation,
  type RecordedLot,
} from './restate';
import { scaleTranches, splitsDatedIn, splitsOnOrBefore } from './splits';

/** A lot that an update leaves with other vesting than its records give. */
export interface VestingDifference {
  /** `late` when accelerations written out of date order alone cause it; `corrected` otherwise */
  cause: 'late' | 'corrected';
  securityId: string;
  /** The operation to look at, by place */
  operationIndex: number;
  /** Whether the lot is on vesting terms, where only the TA's snapshot tells what it should be */
  isOnTerms: boolean;
}

/** An operation on a lot. An event can write thousands of them, so each holds only what concerns its lot. */
interface PlacedOperation extends LotOperation {
  place: number;
  /** The date of the event, or of the record, that the operation writes */
  date: string | undefined;
  isConsumed: boolean;
}

/** A lot as the register holds it. */
interface FollowedLot {
  date: string;
  issueDate: string;
  quantity: string;
  stockClassId: string;
  vesting: StockVesting;
}

/** The operations that concern each security whose vesting the update touches, in order. */
function operationsByLot(
  index: RegisterIndex,
  operations: readonly UpdateOperation[]
): ReadonlyMap<string, PlacedOperation[]> {
  const touched = new Set<string>();
  const settled = new Set<string>();
  // The security of a record that is deleted by its ID
  const securityOf = (operation: UpdateOperation): string | undefined => {
    if (operation.kind === 'edit' || operation.kind === 'delete') {
      if (operation.type !== 'stockIssuance' && operation.type !== 'vestingAcceleration') return undefined;
      const id = operation.kind === 'edit' ? operation.data.id : operation.objectId;
      return index.record(operation.type, id)?.data?.security_id;
    }
    if (operation.kind === 'setState') return operation.state.security_id;
    if (operation.kind === 'endState' || operation.kind === 'vestingSnapshot') return operation.securityId;
    if (operation.kind === 'record' && operation.type === 'vestingAcceleration') return operation.data.security_id;
    return undefined;
  };
  for (const operation of operations) {
    if (operation.kind === 'splitUnitsState') settled.add(operation.securityId);
    if (operation.kind === 'endState' || operation.kind === 'vestingSnapshot') continue;
    const securityId = securityOf(operation);
    if (securityId !== undefined) touched.add(securityId);
  }
  const byLot = new Map<string, PlacedOperation[]>();
  if (touched.size === 0) return byLot;
  operations.forEach((operation, place) => {
    const written = createdRecords(operation);
    const { date } = (written[0]?.data ?? {}) as { date?: string };
    const onLot = (securityId: string | undefined): PlacedOperation | null => {
      if (securityId === undefined || !touched.has(securityId) || settled.has(securityId)) return null;
      const known = byLot.get(securityId) ?? [];
      byLot.set(securityId, known);
      const last = known[known.length - 1];
      if (last?.place === place) return last;
      const placed: PlacedOperation = { operation, place, date, created: [], isConsumed: false };
      known.push(placed);
      return placed;
    };
    onLot(securityOf(operation));
    for (const record of written) {
      if (record.entityType === 'stockIssuance' || record.entityType === 'vestingAcceleration') {
        onLot((record.data as { security_id: string }).security_id)?.created.push(record);
      }
      for (const securityId of consumedSecurities(record.entityType, record.data)) {
        const placed = onLot(securityId);
        if (placed !== null) placed.isConsumed = true;
      }
    }
  });
  return byLot;
}

function accelerated(
  lot: FollowedLot,
  acceleration: OcfVestingAcceleration,
  splits: readonly RecordedSplit[]
): FollowedLot {
  if (lot.vesting.kind !== 'tranches') return lot;
  const { date, quantity, tranches } = accelerate(
    { date: lot.date, quantity: lot.quantity, tranches: lot.vesting.tranches },
    splits,
    acceleration
  );
  return { ...lot, date, quantity, vesting: { kind: 'tranches', tranches: [...tranches] } };
}

/** The operations on one lot, as the register applies them; `null` for a lot that is not outstanding after them. */
function follow(
  loaded: FollowedLot | null,
  operations: readonly PlacedOperation[],
  splits: readonly RecordedSplit[]
): FollowedLot | null {
  let lot = loaded;
  for (const { operation, created, date, isConsumed } of operations) {
    if (operation.kind === 'setState') {
      const { state } = operation;
      lot = {
        date: state.last_event_date,
        issueDate: state.issue_date,
        quantity: state.quantity,
        stockClassId: state.stock_class_id,
        vesting: state.vesting,
      };
      continue;
    }
    if (operation.kind === 'endState' || isConsumed) lot = null;
    for (const { entityType, data } of created) {
      if (entityType === 'vestingAcceleration' && lot !== null) {
        lot = accelerated(lot, data as OcfVestingAcceleration, splits);
      }
      if (entityType !== 'stockIssuance') continue;
      const issuance = data as OcfStockIssuance;
      lot = {
        // The date of its event, or its own
        date: date ?? issuance.date,
        issueDate: issuance.date,
        quantity: issuance.quantity,
        stockClassId: issuance.stock_class_id,
        vesting: vestingOfIssuance(issuance),
      };
    }
  }
  return lot;
}

/** Whether two vestings of a quantity say the same on every day from today on. */
function isSameVesting(one: StockVesting, other: StockVesting, quantity: string, today: string): boolean {
  if (one.kind === 'on_terms' || other.kind === 'on_terms') {
    return one.kind === 'on_terms' && other.kind === 'on_terms' && one.vesting_terms_id === other.vesting_terms_id;
  }
  if (one.kind === 'tranches' && other.kind === 'tranches') {
    return keyOfTranches(one.tranches) === keyOfTranches(other.tranches);
  }
  // No vesting is all vested, as are tranches that all lie behind
  return [one, other].every(
    (vesting) =>
      vesting.kind !== 'tranches' ||
      vesting.tranches.reduce((sum, { date, amount }) => (date <= today ? sum + toUnits(amount) : sum), 0n) ===
        toUnits(quantity)
  );
}

/** The lot as loaded with the update's accelerations in date order, brought to a date; `null` for a date before it. */
function carried(
  loaded: FollowedLot,
  added: readonly OcfVestingAcceleration[],
  splits: readonly RecordedSplit[],
  date: string
): FollowedLot | null {
  const lot = inDateOrder(added).reduce((held, one) => accelerated(held, one, splits), loaded);
  if (splitsOnOrBefore(splits, date) < splitsOnOrBefore(splits, lot.date)) return null;
  let { vesting } = lot;
  if (vesting.kind === 'tranches') {
    let { tranches } = vesting;
    for (const { ratio } of splitsDatedIn(splits, lot.date, date)) tranches = scaleTranches(ratio, tranches);
    vesting = { kind: 'tranches', tranches };
  }
  return { ...lot, vesting };
}

function hasNewTerms(before: OcfStockIssuance | null, after: OcfStockIssuance): boolean {
  if (before === null) return false;
  const terms = ({
    date,
    quantity,
    stock_class_id: stockClassId,
    vestings,
    vesting_terms_id: termsId,
  }: OcfStockIssuance) =>
    JSON.stringify([date, toUnits(quantity).toString(), stockClassId, keyOfTranches(vestings ?? []), termsId ?? null]);
  return terms(before) !== terms(after);
}

function reviewLot(
  index: RegisterIndex,
  securityId: string,
  operations: readonly PlacedOperation[],
  splitsOf: (stockClassId: string) => readonly RecordedSplit[] | null,
  today: string
): VestingDifference | null {
  const records: RecordedLot = recordsAfter(index, securityId, operations);
  const { issuance } = records;
  const splits = issuance === null ? null : splitsOf(issuance.stock_class_id);
  if (issuance === null || splits === null) return null;
  const state = index.stateOf(securityId)?.state;
  const loaded: FollowedLot | null =
    state === undefined
      ? null
      : {
          date: state.last_event_date,
          issueDate: state.issue_date,
          quantity: state.quantity,
          stockClassId: state.stock_class_id,
          vesting: state.vesting,
        };
  // A split entered before the lot's date settles the lot first, which has checks of its own
  const known = index.epochOf(issuance.stock_class_id)?.epoch.splits.length ?? 0;
  if (loaded !== null && splits.length > known) {
    const before = index.epochOf(issuance.stock_class_id)?.epoch.splits ?? [];
    if (splitsOnOrBefore(before, loaded.date) !== splitsOnOrBefore(splits, loaded.date)) return null;
  }
  const lot = follow(loaded, operations, splits);
  if (lot === null) return null;

  const restated = operations.filter(({ operation }) => operation.kind === 'setState').pop();
  const corrections = operations.filter(({ operation: { kind } }) => kind === 'edit' || kind === 'delete');
  const before = index.issuanceOf(securityId);
  const wasIssued = before?.entityType === 'stockIssuance' ? before.data : null;
  const isCorrected = records.isCorrected || hasNewTerms(wasIssued, issuance);

  if (lot.vesting.kind === 'on_terms' && issuance.vesting_terms_id === lot.vesting.vesting_terms_id) {
    // The snapshot, or what was accelerated since, may count what is no longer on record
    const isStated = operations.some(({ operation: { kind } }) => kind === 'setState' || kind === 'vestingSnapshot');
    const counts = state !== undefined && (state.snapshot !== null || state.accelerated_since_snapshot !== null);
    const last = corrections[corrections.length - 1];
    if (!records.isCorrected || isStated || !counts || last === undefined) return null;
    return { cause: 'corrected', securityId, operationIndex: last.place, isOnTerms: true };
  }

  // A lot that disagrees with its issuance in more than its vesting is refused, or has a warning of its own
  if (lot.stockClassId !== issuance.stock_class_id || lot.issueDate !== issuance.date) return null;
  const expected = replayAll({ issuance, splits }, records.accelerations, lot.date);
  if (toUnits(expected.quantity) !== toUnits(lot.quantity)) return null;
  const stated = vestingOfIssuance(issuance);
  const should: StockVesting = stated.kind === 'tranches' ? { kind: 'tranches', tranches: expected.tranches } : stated;
  if (isSameVesting(lot.vesting, should, lot.quantity, today)) return null;

  // What was on the lot before the update, and stays, was stated by hand
  const added = operations.flatMap(({ operation, place }) =>
    operation.kind === 'record' && operation.type === 'vestingAcceleration' ? [{ data: operation.data, place }] : []
  );
  const later = (last: string | null, { date }: OcfVestingAcceleration): string =>
    last === null || date > last ? date : last;
  const written = accelerationsOn(index, securityId).reduce<string | null>(later, null);
  const heldOn = loaded?.date ?? lot.date;
  if (loaded !== null && !isCorrected && !added.some(({ data }) => comesLate(data, heldOn, written, splits))) {
    const inOrder = carried(
      loaded,
      added.map(({ data }) => data),
      splits,
      lot.date
    );
    if (inOrder !== null && isSameVesting(lot.vesting, inOrder.vesting, lot.quantity, today)) return null;
  }

  let latest = written;
  const late = added.find(({ data }) => {
    const isLate = comesLate(data, heldOn, latest, splits);
    latest = later(latest, data);
    return isLate;
  });
  if (restated === undefined && !isCorrected) {
    return late === undefined ? null : { cause: 'late', securityId, operationIndex: late.place, isOnTerms: false };
  }
  const { place } = restated ?? corrections[corrections.length - 1] ?? { place: 0 };
  return { cause: 'corrected', securityId, operationIndex: place, isOnTerms: false };
}

/** The outstanding lots whose vesting the update touches and leaves other than their records give. */
export function findVestingDifferences(
  index: RegisterIndex,
  operations: readonly UpdateOperation[],
  today: string
): VestingDifference[] {
  const splits = new Map<string, readonly RecordedSplit[] | null>();
  const splitsOf = (stockClassId: string): readonly RecordedSplit[] | null => {
    let known = splits.get(stockClassId);
    if (known === undefined) {
      known = splitsAfter(index, stockClassId, operations);
      splits.set(stockClassId, known);
    }
    return known;
  };
  return [...operationsByLot(index, operations)].flatMap(
    ([securityId, onLot]) => reviewLot(index, securityId, onLot, splitsOf, today) ?? []
  );
}
