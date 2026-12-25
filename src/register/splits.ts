/**
 * A class's recorded splits and their lazy application to one lot at its next event, reader-side scaling, and the
 * queries on a lot's holds (a port of `Fairmint.OpenCapTable.Splits`, `StockClassSplits` and the hold queries of
 * `StockLot`).
 *
 * A split touches no lot when it is recorded. Each lot applies it at its next event; until then, and for equity
 * compensation, a reader scales with {@link applySplits} or {@link scaleQuantityAcross}.
 *
 * Source: https://github.com/Fairmint/open-captable-protocol-daml/blob/main/OpenCapTable-v36/daml/Fairmint/OpenCapTable/Splits.daml
 */

import type { Vesting } from '../types/native';
import type { OpenHold, RecordedSplit, RegisterResult, SplitRatio, StockLotState } from '../types/register';
import { maxDate, requireDate } from './dates';
import { floorMulDivUnits, fromUnits, MAX_NUMERIC, scaleByRatio, toUnits } from './numeric';

/** The class's splits dated on or before a date, which a record of that date states its quantity in the units of. */
export function splitsThrough(splits: readonly RecordedSplit[], date: string): RecordedSplit[] {
  requireDate(date, 'date');
  return splits.filter((split) => split.date <= date);
}

/** The splits dated after `fromExclusive` and on or before `toInclusive`, in date order. */
export function splitsDatedIn(
  splits: readonly RecordedSplit[],
  fromExclusive: string,
  toInclusive: string
): RecordedSplit[] {
  requireDate(fromExclusive, 'fromExclusive');
  requireDate(toInclusive, 'toInclusive');
  return splits.filter((split) => split.date > fromExclusive && split.date <= toInclusive);
}

/**
 * Scales tranches cumulatively by a split ratio: the running totals are scaled and floored, then differenced, and
 * tranches that floor to zero are dropped. So the scaled schedule never vests more by any date than the floor of the
 * scaled original.
 */
export function scaleTranches(ratio: SplitRatio, tranches: readonly Vesting[]): Vesting[] {
  const numerator = toUnits(ratio.numerator, 'ratio.numerator');
  const denominator = toUnits(ratio.denominator, 'ratio.denominator');
  const scaled: Vesting[] = [];
  let total = 0n;
  let scaledBefore = 0n;
  for (const [index, tranche] of tranches.entries()) {
    total += toUnits(tranche.amount, `tranches[${index}].amount`);
    const scaledTotal = floorMulDivUnits(total, numerator, denominator, 'scaleTranches');
    const amount = scaledTotal - scaledBefore;
    scaledBefore = scaledTotal;
    if (amount > 0n) scaled.push({ date: tranche.date, amount: fromUnits(amount) });
  }
  return scaled;
}

/** A quantity through splits in order, floored at each and held at the largest `Decimal`, for a bound on one. */
export function scaleThrough(splits: readonly RecordedSplit[], quantity: string): string {
  let units = toUnits(quantity, 'quantity');
  for (const { ratio } of splits) {
    const scaled = (units * toUnits(ratio.numerator)) / toUnits(ratio.denominator);
    units = scaled > MAX_NUMERIC ? MAX_NUMERIC : scaled;
  }
  return fromUnits(units);
}

/** Whether two lists hold the same splits: IDs, dates and ratios, in order. */
export function sameSplits(first: readonly RecordedSplit[], second: readonly RecordedSplit[]): boolean {
  return (
    first.length === second.length &&
    first.every((split, index) => {
      const other = second[index];
      return (
        other?.split_id === split.split_id &&
        other.date === split.date &&
        toUnits(other.ratio.numerator) === toUnits(split.ratio.numerator) &&
        toUnits(other.ratio.denominator) === toUnits(split.ratio.denominator)
      );
    })
  );
}

/** Whether a lot reflects its class's splits as they stand; a stale one takes no event until a `correctLot`. */
export function isCurrentLot(splits: readonly RecordedSplit[], lot: StockLotState): boolean {
  return sameSplits(lot.splits_applied, splitsThrough(splits, lot.last_event_date));
}

function applyOne(split: RecordedSplit, lot: StockLotState): RegisterResult<StockLotState> {
  const quantity = scaleByRatio(split.ratio, lot.quantity);
  if (toUnits(quantity) <= 0n && toUnits(lot.quantity) > 0n) {
    return {
      ok: false,
      message: `split ${split.split_id} floors security ${lot.security_id} to zero; retire the fraction with a record dated before the split`,
    };
  }
  return {
    ok: true,
    value: {
      ...lot,
      quantity,
      // Tranches that all floor to zero leave a schedule that vests nothing.
      vesting:
        lot.vesting.kind === 'tranches'
          ? { kind: 'tranches', tranches: scaleTranches(split.ratio, lot.vesting.tranches) }
          : lot.vesting,
      snapshot:
        lot.snapshot === null ? null : { ...lot.snapshot, vested: scaleByRatio(split.ratio, lot.snapshot.vested) },
    },
  };
}

/**
 * Brings a lot to an event dated `date`, exactly as the ledger does before every event on it: every split dated after
 * its last event and on or before `date`, in the class's order, scales the quantity, the tranches (cumulatively) and
 * the snapshot with the shared floor function, and voids an open settlement hold, whose number is never scaled. The
 * result is dated max(`date`, `last_event_date`).
 *
 * @returns the lot brought to the date, or the ledger's refusal: a stale lot ({@link isCurrentLot}), or a split that
 *   floors the quantity to zero
 */
export function applySplits(
  splits: readonly RecordedSplit[],
  date: string,
  lot: StockLotState
): RegisterResult<StockLotState> {
  requireDate(date, 'date');
  if (!isCurrentLot(splits, lot)) {
    const idsOf = (list: readonly RecordedSplit[]): string =>
      list.length === 0 ? 'none' : list.map((split) => split.split_id).join(', ');
    return {
      ok: false,
      message:
        `security ${lot.security_id} is stale: its quantities reflect splits ${idsOf(lot.splits_applied)} and its ` +
        `class now has ${idsOf(splitsThrough(splits, lot.last_event_date))} dated on or before ` +
        `${lot.last_event_date}; correct the lot with UpdateCorrectLot`,
    };
  }
  const lastEventDate = maxDate(date, lot.last_event_date);
  const due = splitsDatedIn(splits, lot.last_event_date, lastEventDate);
  let scaled = lot;
  for (const split of due) {
    const step = applyOne(split, scaled);
    if (!step.ok) return step;
    scaled = step.value;
  }
  return {
    ok: true,
    value: {
      ...scaled,
      last_event_date: lastEventDate,
      splits_applied: splitsThrough(splits, lastEventDate),
      holds:
        due.length === 0
          ? lot.holds
          : lot.holds.map((hold) => (hold.hold_type === 'REGISTER_SETTLEMENT' ? { ...hold, void: true } : hold)),
    },
  };
}

/**
 * Reader-side scaling: a quantity in the units of `fromExclusive` brought to the units of `toInclusive`, applying
 * each split dated in between in date order with the shared floor function, step by step as the ledger applies them
 * (never a product of the ratios). For a lot no event has touched since a split, read at its `last_event_date`, and
 * for equity compensation, read through its class. A result of 0 is one the ledger refuses at the lot's next event.
 */
export function scaleQuantityAcross(
  quantity: string,
  splits: readonly RecordedSplit[],
  fromExclusive: string,
  toInclusive: string
): string {
  let units = toUnits(quantity, 'quantity');
  for (const split of splitsDatedIn(splits, fromExclusive, toInclusive)) {
    units = floorMulDivUnits(
      units,
      toUnits(split.ratio.numerator, 'ratio.numerator'),
      toUnits(split.ratio.denominator, 'ratio.denominator'),
      'scaleQuantityAcross'
    );
  }
  return fromUnits(units);
}

/** A lot's settlement holds, current or void. */
export function settlementHolds(lot: StockLotState): OpenHold[] {
  return lot.holds.filter((hold) => hold.hold_type === 'REGISTER_SETTLEMENT');
}

/** A lot's stops. */
export function stopHolds(lot: StockLotState): OpenHold[] {
  return lot.holds.filter((hold) => hold.hold_type === 'STOP_TRANSFER');
}

/** A lot is stopped while it carries an open `STOP_TRANSFER` hold. */
export function isStopped(lot: StockLotState): boolean {
  return lot.holds.some((hold) => hold.hold_type === 'STOP_TRANSFER');
}

/** The hold open on a lot under a hold ID, or `null`. */
export function findHold(holdId: string, lot: StockLotState): OpenHold | null {
  const found = lot.holds.filter((hold) => hold.hold_id === holdId);
  return found.length === 1 && found[0] !== undefined ? found[0] : null;
}
