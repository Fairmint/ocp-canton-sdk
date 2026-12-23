/**
 * Corrections of a lot's state that a record entered late needs.
 *
 * The register applies events in the order they are written. Two kinds of late record need more than their own write: an
 * acceleration dated before another one, which would draw from tranches the later one already took, and an event that
 * ends a lot, dated before a split the lot has taken. For both the state is stated again as the lot stood on a date,
 * replayed from its issuance through the splits and accelerations on record.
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

interface LoadedLot {
  state: StockSecurityState;
  issuance: OcfStockIssuance;
  splits: readonly RecordedSplit[];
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

function accelerationsOn(index: RegisterIndex, securityId: string): OcfVestingAcceleration[] {
  return index
    .recordsNaming(securityId)
    .flatMap((record) => (record.entityType === 'vestingAcceleration' && record.data !== null ? [record.data] : []));
}

/** A lot's quantity and tranches on a date, from its issuance through the splits and accelerations up to that date. */
function replay(
  { issuance, splits }: LoadedLot,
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
  { state, issuance }: LoadedLot,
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
 * is on vesting terms with a snapshot in other units that `options` does not state again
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
  return restatement(
    lot,
    lastEventDate,
    quantity,
    state.vesting.kind === 'tranches' ? { kind: 'tranches', tranches } : state.vesting,
    { snapshot: snapshot ?? null, accelerated_since_snapshot: acceleratedSinceSnapshot ?? null }
  );
}

/** What the register makes of a lot's tranches when an acceleration is written on them now. */
function applied({ state, splits }: LoadedLot, acceleration: OcfVestingAcceleration, until: string): Vesting[] {
  let tranches = state.vesting.kind === 'tranches' ? state.vesting.tranches : [];
  for (const { ratio } of splitsDatedIn(splits, state.last_event_date, until))
    tranches = scaleTranches(ratio, tranches);
  const quantity = scaleQuantityAcross(state.quantity, splits, state.last_event_date, until);
  const { date } = acceleration;
  const since =
    toUnits(acceleration.quantity) > 0n
      ? scaleQuantityAcross(acceleration.quantity, splits, date, maxDate(date, until))
      : '0';
  return accelerateTranches(date, since, quantity, tranches);
}

const keyOfTranches = (tranches: readonly Vesting[]): string =>
  JSON.stringify(tranches.map(({ date, amount }) => [date, fromUnits(toUnits(amount))]));

/**
 * The operations that write an acceleration, whenever it is entered. Accelerations are to be applied in date order, as
 * each draws from the earliest tranches after its date. One entered in order is written alone; one that comes after a
 * later one, or after a split it is dated before, is followed by the state it should have left (`setState`).
 *
 * The state is replayed from the lot's issuance, so it replaces vesting that was stated by hand. On a lot that has ended, a fully vested one, or one on vesting terms, where the TA's snapshot says what has vested,
 * the record alone is all there is to write.
 *
 * @throws OcpValidationError when the index holds no record data (`retainPayloads: false`) for a lot on tranches
 */
export function accelerationOperations(index: RegisterIndex, acceleration: OcfVestingAcceleration): UpdateOperation[] {
  const record: UpdateOperation = { kind: 'record', type: 'vestingAcceleration', data: acceleration };
  const { security_id: securityId, date } = acceleration;
  requireDate(date, 'acceleration.date');
  if (index.stateOf(securityId)?.state.vesting.kind !== 'tranches') return [record];
  const lot = loadLot(index, securityId);
  const { state, splits } = lot;
  const written = accelerationsOn(index, securityId);
  const isSameUnits = splitsOnOrBefore(splits, date) === splitsOnOrBefore(splits, state.last_event_date);
  if (!written.some((other) => other.date > date) && (isSameUnits || date > state.last_event_date)) return [record];
  // The register moves a lot on tranches to the acceleration only across a split
  const until = isSameUnits ? state.last_event_date : maxDate(date, state.last_event_date);
  // Those dated ahead of the lot count too: the register applied each when it was written
  const accelerations = [...written, acceleration];
  const latest = accelerations.reduce((last, { date: other }) => maxDate(last, other), until);
  const untilUnits = splitsOnOrBefore(splits, until);
  const reach = splitsOnOrBefore(splits, latest) === untilUnits ? latest : until;
  const { quantity, tranches } = replay(lot, accelerations, reach);
  if (keyOfTranches(tranches) === keyOfTranches(applied(lot, acceleration, until))) return [record];
  return [
    record,
    {
      kind: 'setState',
      state: restatement(
        lot,
        until,
        quantity,
        { kind: 'tranches', tranches },
        {
          snapshot: state.snapshot,
          accelerated_since_snapshot: state.accelerated_since_snapshot,
        }
      ),
    },
  ];
}
