/**
 * Corrections of a lot's state that a record entered late, or corrected, needs.
 *
 * The register applies events in the order they are written. Two kinds of late record need more than their own write: an
 * acceleration dated before another one, which would draw from tranches the later one already took, and an event that
 * ends a lot, dated before a split the lot has taken. For both the state is stated again as the lot stood on a date,
 * replayed from its issuance through the splits and accelerations on record. A corrected acceleration or schedule needs it
 * too, as the register does not replay a lot when its records change.
 */

import { OcpErrorCodes } from '../errors/codes';
import { OcpValidationError } from '../errors/OcpValidationError';
import type { OcfStockIssuance, OcfVestingAcceleration, Vesting } from '../types/native';
import type {
  RecordedSplit,
  StateRestatement,
  StockSecurityState,
  StockVesting,
  UpdateOperation,
  VestedSnapshot,
} from '../types/register';
import { maxDate, requireDate } from './dates';
import { fromUnits, toUnits } from './numeric';
import { consumedSecurities, createdRecords } from './references';
import type { RegisterIndex } from './registerIndex';
import { scaleQuantityAcross, scaleTranches, splitsDatedIn, splitsOnOrBefore } from './splits';
import { accelerateTranches, clampSchedule } from './vesting';

/** What a restatement on vesting terms states that the book's records do not show in the units of an earlier date. */
export interface RestateLotOptions {
  /** The TA's snapshot as of the date or before it, in the units of the date */
  snapshot?: VestedSnapshot | null;
  /** The shares accelerated since that snapshot, in the units of the date */
  acceleratedSinceSnapshot?: string | null;
}

function refusal(message: string, securityId: string, classification: string): OcpValidationError {
  return new OcpValidationError('securityId', message, {
    code: OcpErrorCodes.INVALID_FORMAT,
    classification,
    receivedValue: securityId,
  });
}

/** An issuance and the splits of its class. */
export interface IssuedLot {
  issuance: OcfStockIssuance;
  splits: readonly RecordedSplit[];
}

interface LoadedLot extends IssuedLot {
  state: StockSecurityState;
}

/** The figures of a lot on tranches, in the units of a date. */
export interface TrancheLot {
  date: string;
  quantity: string;
  tranches: readonly Vesting[];
}

function loadLot(index: RegisterIndex, securityId: string): LoadedLot {
  const state = index.stateOf(securityId)?.state;
  if (state === undefined) {
    throw refusal(`Security ${securityId} is not outstanding`, securityId, 'register_state_not_found');
  }
  const issuance = index.record('stockIssuance', state.origin_transaction_id)?.data;
  const splits = index.epochOf(state.stock_class_id)?.epoch.splits;
  if (issuance === undefined || issuance === null || splits === undefined) {
    throw refusal(
      `The index does not hold the issuance of security ${securityId} and its class: read the book without \`retainPayloads: false\``,
      securityId,
      'register_record_not_found'
    );
  }
  return { state, issuance, splits };
}

/** The accelerations of a book on a security. */
export function accelerationsOn(index: RegisterIndex, securityId: string): OcfVestingAcceleration[] {
  return index
    .recordsNaming(securityId)
    .flatMap((record) => (record.entityType === 'vestingAcceleration' && record.data !== null ? [record.data] : []));
}

/** What an issuance's lot starts with (`Events.vestingOfIssuance`). */
export function vestingOfIssuance(issuance: OcfStockIssuance): StockVesting {
  const { quantity, vestings = [], vesting_terms_id: termsId } = issuance;
  if (vestings.length > 0) return { kind: 'tranches', tranches: clampSchedule(quantity, vestings) };
  return termsId === undefined ? { kind: 'none' } : { kind: 'on_terms', vesting_terms_id: termsId };
}

/** A lot's quantity and tranches on a date, from its issuance through the splits and accelerations up to that date. */
export function replay(
  { issuance, splits }: IssuedLot,
  accelerations: readonly OcfVestingAcceleration[],
  until: string
): { quantity: string; tranches: Vesting[] } {
  let { quantity } = issuance;
  let tranches = clampSchedule(quantity, issuance.vestings ?? []);
  // An acceleration is in the units of its own date, which on the day of a split are those after it
  const steps = [
    ...splitsDatedIn(splits, issuance.date, maxDate(issuance.date, until)).map((split) => ({
      date: split.date,
      apply: (): void => {
        const { ratio, date } = split;
        quantity = scaleQuantityAcross(quantity, [split], '0001-01-01', date);
        tranches = scaleTranches(ratio, tranches);
      },
    })),
    ...accelerations
      .filter(({ date }) => date <= until)
      .sort((a, b) => (a.id < b.id ? -1 : 1))
      .map(({ date, quantity: accelerated }) => ({
        date,
        apply: (): void => {
          // One dated before the issuance is brought through the splits between them
          const since =
            toUnits(accelerated) > 0n && date < issuance.date
              ? scaleQuantityAcross(accelerated, splits, date, issuance.date)
              : accelerated;
          tranches = accelerateTranches(date, since, quantity, tranches);
        },
      })),
  ];
  // The sort is stable: on one day the splits come first
  steps.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  for (const { apply } of steps) apply();
  return { quantity, tranches };
}

function restatement(
  { state, issuance }: Pick<LoadedLot, 'state' | 'issuance'>,
  lastEventDate: string,
  quantity: string,
  vesting: StockVesting,
  onTerms: Pick<StateRestatement, 'snapshot' | 'accelerated_since_snapshot'>
): StateRestatement {
  return {
    security_id: state.security_id,
    issue_date: issuance.date,
    last_event_date: lastEventDate,
    origin_transaction_id: state.origin_transaction_id,
    quantity,
    stakeholder_id: state.stakeholder_id,
    stock_class_id: state.stock_class_id,
    vesting,
    ...onTerms,
    derived_ids: state.derived_ids,
  };
}

/**
 * The state of an outstanding lot as it stood on a date before splits it has taken since, for an event dated then that
 * was entered late: write it as `setState` ahead of the event, in the same update. The quantity is the issuance's in the
 * units of the date, and explicit tranches are replayed through the accelerations up to it.
 *
 * @throws OcpValidationError when the lot is not outstanding, carries an open hold or had a hold event after the date
 * (the ledger refuses both), was issued on or after a split it has taken since the date (correct one of the dates), or
 * is on vesting terms with a snapshot in other units that `options` does not state again, or with one as of a later date
 */
export function restateLotAt(
  index: RegisterIndex,
  securityId: string,
  date: string,
  options: RestateLotOptions = {}
): StateRestatement {
  requireDate(date, 'date');
  const lot = loadLot(index, securityId);
  const { state, issuance, splits } = lot;
  if (state.holds.length > 0) {
    throw refusal(`Security ${securityId} is on hold, so its state is not set back`, securityId, 'lot_on_hold');
  }
  if (state.hold_events_through !== null && date < state.hold_events_through) {
    throw refusal(
      `Security ${securityId} was put on hold or taken off it on ${state.hold_events_through}, after ${date}`,
      securityId,
      'lot_on_hold'
    );
  }
  // A lot is never dated before its issuance; without a split between the two they are in one unit
  const lastEventDate = maxDate(date, issuance.date);
  if (splitsOnOrBefore(splits, date) !== splitsOnOrBefore(splits, lastEventDate)) {
    throw refusal(
      `Security ${securityId} was issued on ${issuance.date}, and a split of its class lies between ${date} and then: correct one of the dates first`,
      securityId,
      'lot_issued_after_split'
    );
  }
  const { quantity, tranches } = replay(lot, accelerationsOn(index, securityId), lastEventDate);
  const isSameUnits = splitsOnOrBefore(splits, state.last_event_date) === splitsOnOrBefore(splits, lastEventDate);
  const { snapshot = isSameUnits ? state.snapshot : undefined } = options;
  const { acceleratedSinceSnapshot = isSameUnits ? state.accelerated_since_snapshot : undefined } = options;
  if (
    (snapshot === undefined && state.snapshot !== null) ||
    (acceleratedSinceSnapshot === undefined && state.accelerated_since_snapshot !== null)
  ) {
    throw refusal(
      `Security ${securityId} is on vesting terms, and its snapshot is in the units of ${state.last_event_date}: give the snapshot and the shares accelerated since it in the units of ${lastEventDate}`,
      securityId,
      'snapshot_units_unknown'
    );
  }
  // The ledger holds no snapshot on a lot that stands before it
  if (snapshot !== undefined && snapshot !== null && snapshot.as_of > lastEventDate) {
    const advice = isSameUnits
      ? `, or none (null). No split lies between ${lastEventDate} and ${state.last_event_date}, so an event of ${date} needs no restatement`
      : ', or none (null)';
    throw refusal(
      `The snapshot of security ${securityId} is as of ${snapshot.as_of}, after ${lastEventDate}: give options.snapshot as of that date or before it${advice}`,
      securityId,
      'snapshot_after_date'
    );
  }
  return restatement(
    lot,
    lastEventDate,
    quantity,
    state.vesting.kind === 'tranches' ? { kind: 'tranches', tranches } : state.vesting,
    { snapshot: snapshot ?? null, accelerated_since_snapshot: acceleratedSinceSnapshot ?? null }
  );
}

/**
 * What the register makes of a lot on tranches when an acceleration is written on it. It moves the lot to the
 * acceleration's date only across a split.
 */
export function accelerate(
  { date: heldOn, quantity: held, tranches: stated }: TrancheLot,
  splits: readonly RecordedSplit[],
  { date, quantity: asked }: Pick<OcfVestingAcceleration, 'date' | 'quantity'>
): TrancheLot {
  const isSameUnits = splitsOnOrBefore(splits, date) === splitsOnOrBefore(splits, heldOn);
  const until = isSameUnits ? heldOn : maxDate(date, heldOn);
  let tranches = stated;
  for (const { ratio } of splitsDatedIn(splits, heldOn, until)) tranches = scaleTranches(ratio, tranches);
  const quantity = scaleQuantityAcross(held, splits, heldOn, until);
  const since = toUnits(asked) > 0n ? scaleQuantityAcross(asked, splits, date, maxDate(date, until)) : '0';
  return { date: until, quantity, tranches: accelerateTranches(date, since, quantity, tranches) };
}

/**
 * The tranches a lot on record should have on a date, with every acceleration on it. Those dated ahead of the lot count
 * too: the register applied each when it was written.
 */
export function replayAll(
  lot: IssuedLot,
  accelerations: readonly OcfVestingAcceleration[],
  until: string
): { quantity: string; tranches: Vesting[] } {
  const units = splitsOnOrBefore(lot.splits, until);
  const reach = accelerations.reduce(
    (last, { date }) => (date > last && splitsOnOrBefore(lot.splits, date) === units ? date : last),
    until
  );
  return replay(lot, accelerations, reach);
}

/** Tranches to compare: the amounts of one day are one, and nothing says in which order they were stated. */
export function keyOfTranches(tranches: readonly Vesting[]): string {
  const byDate = new Map<string, bigint>();
  for (const { date, amount } of tranches) byDate.set(date, (byDate.get(date) ?? 0n) + toUnits(amount));
  const days = [...byDate].filter(([, amount]) => amount !== 0n).sort(([a], [b]) => (a < b ? -1 : 1));
  return JSON.stringify(days.map(([date, amount]) => [date, fromUnits(amount)]));
}

/** In the order the SDK applies accelerations: by date, and by ID within a day. */
export function inDateOrder(accelerations: readonly OcfVestingAcceleration[]): OcfVestingAcceleration[] {
  return [...accelerations].sort((a, b) => (a.date === b.date ? (a.id < b.id ? -1 : 1) : a.date < b.date ? -1 : 1));
}

/**
 * Whether an acceleration comes late on a lot: after a later one, or after a split that it is dated before and the lot
 * has taken.
 */
export function comesLate(
  { date }: OcfVestingAcceleration,
  heldOn: string,
  latestWritten: string | null,
  splits: readonly RecordedSplit[]
): boolean {
  if (latestWritten !== null && latestWritten > date) return true;
  return date <= heldOn && splitsOnOrBefore(splits, date) !== splitsOnOrBefore(splits, heldOn);
}

/** The state that accelerations written late should leave their lot in, or `null` where the ledger gets there itself. */
function correctedByReplay(
  index: RegisterIndex,
  securityId: string,
  accelerations: readonly OcfVestingAcceleration[]
): StateRestatement | null {
  if (index.stateOf(securityId)?.state.vesting.kind !== 'tranches') return null;
  const lot = loadLot(index, securityId);
  const { state, splits } = lot;
  const written = accelerationsOn(index, securityId);
  const latest = written.reduce<string | null>((last, { date }) => (last === null || date > last ? date : last), null);
  if (!accelerations.some((one) => comesLate(one, state.last_event_date, latest, splits))) return null;
  let held: TrancheLot = {
    date: state.last_event_date,
    quantity: state.quantity,
    tranches: state.vesting.kind === 'tranches' ? state.vesting.tranches : [],
  };
  for (const one of accelerations) held = accelerate(held, splits, one);
  const { quantity, tranches } = replayAll(lot, [...written, ...accelerations], held.date);
  if (keyOfTranches(tranches) === keyOfTranches(held.tranches)) return null;
  const { snapshot, accelerated_since_snapshot: acceleratedSinceSnapshot } = state;
  return restatement(
    lot,
    held.date,
    quantity,
    { kind: 'tranches', tranches },
    { snapshot, accelerated_since_snapshot: acceleratedSinceSnapshot }
  );
}

/**
 * The operations that write one or more accelerations, whenever they are entered. Accelerations are to be applied in
 * date order, as each draws from the earliest tranches after its date. One entered in order is written alone; where one
 * comes after a later one, or after a split it is dated before, the state it should have left follows (`setState`).
 *
 * Give all the accelerations of an update in one call: the state is worked out from the book as loaded, so the
 * operations of two calls for one lot do not go into one update.
 *
 * The state is replayed from the lot's issuance, so it replaces vesting that was stated by hand. On a lot that has ended,
 * a fully vested one, or one on vesting terms, where the TA's snapshot says what has vested, the record alone is all
 * there is to write.
 *
 * @throws OcpValidationError when the index holds no record data (`retainPayloads: false`) for a lot on tranches
 */
export function accelerationOperations(
  index: RegisterIndex,
  accelerations: OcfVestingAcceleration | readonly OcfVestingAcceleration[]
): UpdateOperation[] {
  const given = Array.isArray(accelerations)
    ? (accelerations as readonly OcfVestingAcceleration[])
    : [accelerations as OcfVestingAcceleration];
  for (const { date } of given) requireDate(date, 'acceleration.date');
  const ordered = inDateOrder(given);
  const byLot = new Map<string, OcfVestingAcceleration[]>();
  for (const one of ordered) {
    const onLot = byLot.get(one.security_id);
    if (onLot === undefined) byLot.set(one.security_id, [one]);
    else onLot.push(one);
  }
  return [
    ...ordered.map((data): UpdateOperation => ({ kind: 'record', type: 'vestingAcceleration', data })),
    ...[...byLot].flatMap(([securityId, onLot]): UpdateOperation[] => {
      const state = correctedByReplay(index, securityId, onLot);
      return state === null ? [] : [{ kind: 'setState', state }];
    }),
  ];
}

/** An operation, with those of the records it creates that are to be looked at for a lot. */
export interface LotOperation {
  operation: UpdateOperation;
  created: ReturnType<typeof createdRecords>;
}

/** What the operations of an update leave on record of a lot. */
export interface RecordedLot {
  /** `null` when its issuance is gone */
  issuance: OcfStockIssuance | null;
  /** In date order */
  accelerations: OcfVestingAcceleration[];
  /** Whether the update changes or deletes an acceleration that was on the lot, in more than its comments */
  isCorrected: boolean;
}

/** The records of a lot after operations on it: of the book as loaded, as edited, deleted and added to by them. */
export function recordsAfter(
  index: RegisterIndex,
  securityId: string,
  operations: readonly LotOperation[]
): RecordedLot {
  const loaded = index.issuanceOf(securityId);
  let issuance = loaded?.entityType === 'stockIssuance' ? loaded.data : null;
  const accelerations = new Map(accelerationsOn(index, securityId).map((one) => [one.id, one]));
  let isCorrected = false;
  for (const { operation, created } of operations) {
    if (operation.kind === 'delete') {
      if (operation.type === 'stockIssuance' && issuance?.id === operation.objectId) issuance = null;
      if (operation.type === 'vestingAcceleration') {
        isCorrected = accelerations.delete(operation.objectId) || isCorrected;
      }
    } else if (operation.kind === 'edit') {
      if (operation.type === 'stockIssuance' && operation.data.security_id === securityId) issuance = operation.data;
      if (operation.type !== 'vestingAcceleration') continue;
      const { data } = operation;
      const before = accelerations.get(data.id);
      if (before === undefined) continue;
      isCorrected ||= before.date !== data.date || toUnits(before.quantity) !== toUnits(data.quantity);
      accelerations.set(data.id, data);
    } else {
      for (const { entityType, data } of created) {
        if ((data as { security_id?: string }).security_id !== securityId) continue;
        if (entityType === 'stockIssuance') issuance = data as OcfStockIssuance;
        if (entityType === 'vestingAcceleration') {
          const added = data as OcfVestingAcceleration;
          accelerations.set(added.id, added);
        }
      }
    }
  }
  return { issuance, accelerations: inDateOrder([...accelerations.values()]), isCorrected };
}

/**
 * The state an outstanding lot should have after the operations of an update that corrects its records: write it as
 * `setState` after them. The quantity, holder, class and vesting are those of the issuance as edited, replayed through
 * the splits of its class and through the accelerations on it as the update leaves them. The register compares none of
 * the vesting with the records.
 *
 * It is replayed from the lot's issuance, so it replaces vesting that was stated by hand. A lot on vesting terms keeps
 * its snapshot, unless `options` states another.
 *
 * @throws OcpValidationError when the lot is not outstanding, or the operations end it, consume it or delete its
 * issuance; when it carries an open hold (the ledger refuses to restate it); or when it is on vesting terms and its
 * snapshot may count an acceleration that the operations correct, or is in other units, and `options` does not state
 * both of its figures
 */
export function restateLotAfter(
  index: RegisterIndex,
  securityId: string,
  operations: readonly UpdateOperation[],
  options: RestateLotOptions = {}
): StateRestatement {
  const state = index.stateOf(securityId)?.state;
  const steps = operations.map((operation) => ({ operation, created: createdRecords(operation) }));
  const { issuance, accelerations, isCorrected } = recordsAfter(index, securityId, steps);
  const isEnded = steps.some(
    ({ operation, created }) =>
      (operation.kind === 'endState' && operation.securityId === securityId) ||
      created.some(({ entityType, data }) => consumedSecurities(entityType, data).includes(securityId))
  );
  if (state === undefined || issuance === null || isEnded) {
    throw refusal(
      `Security ${securityId} is not outstanding, or not after these operations`,
      securityId,
      'register_state_not_found'
    );
  }
  if (state.holds.length > 0) {
    throw refusal(`Security ${securityId} is on hold, so its state is not stated again`, securityId, 'lot_on_hold');
  }
  const splits = splitsAfter(index, issuance.stock_class_id, operations);
  if (splits === null) {
    throw refusal(
      `The index does not hold the class of security ${securityId}`,
      securityId,
      'register_record_not_found'
    );
  }
  const start = maxDate(state.last_event_date, issuance.date);
  const until = accelerations.reduce(
    (last, { date }) =>
      date > last && splitsOnOrBefore(splits, date) !== splitsOnOrBefore(splits, last) ? date : last,
    start
  );
  const { quantity, tranches } = replayAll({ issuance, splits }, accelerations, until);
  const stated = vestingOfIssuance(issuance);
  const vesting: StockVesting = stated.kind === 'tranches' ? { kind: 'tranches', tranches } : stated;
  let onTerms: Pick<StateRestatement, 'snapshot' | 'accelerated_since_snapshot'> = {
    snapshot: null,
    accelerated_since_snapshot: null,
  };
  if (vesting.kind === 'on_terms') {
    const isKnown =
      !isCorrected &&
      state.vesting.kind === 'on_terms' &&
      state.vesting.vesting_terms_id === vesting.vesting_terms_id &&
      splitsOnOrBefore(splits, state.last_event_date) === splitsOnOrBefore(splits, until);
    const hasFigures = state.snapshot !== null || state.accelerated_since_snapshot !== null;
    const { snapshot = isKnown ? state.snapshot : undefined } = options;
    const { acceleratedSinceSnapshot = isKnown ? state.accelerated_since_snapshot : undefined } = options;
    if (hasFigures && (snapshot === undefined || acceleratedSinceSnapshot === undefined)) {
      throw refusal(
        `Security ${securityId} is on vesting terms, and the records do not show its snapshot after this correction: give the snapshot and the shares accelerated since it, as of ${until}, in the options`,
        securityId,
        'snapshot_units_unknown'
      );
    }
    onTerms = { snapshot: snapshot ?? null, accelerated_since_snapshot: acceleratedSinceSnapshot ?? null };
  }
  return {
    ...restatement({ state, issuance }, until, quantity, vesting, onTerms),
    origin_transaction_id: issuance.id,
    stakeholder_id: issuance.stakeholder_id,
    stock_class_id: issuance.stock_class_id,
  };
}

/** The splits of a class with those that the operations record, in date order; `null` for a class without an epoch. */
export function splitsAfter(
  index: RegisterIndex,
  stockClassId: string,
  operations: readonly UpdateOperation[]
): readonly RecordedSplit[] | null {
  const splits = index.epochOf(stockClassId)?.epoch.splits;
  const added = operations.flatMap((operation): RecordedSplit[] => {
    if (operation.kind !== 'record' || operation.type !== 'stockClassSplit') return [];
    const { id, date, stock_class_id: splitClass, split_ratio: ratio } = operation.data;
    return splitClass === stockClassId ? [{ split_id: id, date, ratio, recorded: 0 }] : [];
  });
  if (splits === undefined || added.length === 0) return splits ?? null;
  return [...splits, ...added].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}
