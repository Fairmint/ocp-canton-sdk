/**
 * What a stock state has vested, and draws from its earliest vested tranches (a port of
 * `Fairmint.OpenCapTable.VestingState` and the vesting queries of `Fairmint.OpenCapTable.State`).
 *
 * Quantities are computed exactly in units of 10^-10.
 *
 * Source: https://github.com/Fairmint/open-captable-protocol-daml/blob/main/OpenCapTable-v36/daml/Fairmint/OpenCapTable/VestingState.daml
 */

import type { Vesting } from '../types/native';
import type { StockSecurityState } from '../types/register';
import { requireDate } from './dates';
import { fromUnits, toUnits } from './numeric';

interface UnitTranche {
  date: string;
  amount: bigint;
}

function toUnitTranches(tranches: readonly Vesting[], fieldPath: string): UnitTranche[] {
  return tranches.map((tranche, index) => ({
    date: requireDate(tranche.date, `${fieldPath}[${index}].date`),
    amount: toUnits(tranche.amount, `${fieldPath}[${index}].amount`),
  }));
}

function fromUnitTranches(tranches: readonly UnitTranche[]): Vesting[] {
  return tranches.map((tranche) => ({ date: tranche.date, amount: fromUnits(tranche.amount) }));
}

function totalOf(tranches: readonly UnitTranche[]): bigint {
  return tranches.reduce((total, tranche) => total + tranche.amount, 0n);
}

function vestedByUnits(date: string, tranches: readonly UnitTranche[]): bigint {
  return totalOf(tranches.filter((tranche) => tranche.date <= date));
}

function sortUnitTranches(tranches: readonly UnitTranche[]): UnitTranche[] {
  return [...tranches].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

function vestedAtUnits(state: StockSecurityState, date: string): bigint {
  switch (state.vesting.kind) {
    case 'none':
      return toUnits(state.quantity, 'state.quantity');
    case 'tranches':
      return vestedByUnits(date, toUnitTranches(state.vesting.tranches, 'state.vesting.tranches'));
    case 'on_terms':
      return state.snapshot === null ? 0n : toUnits(state.snapshot.vested, 'state.snapshot.vested');
  }
}

/** The total amount of explicit tranches. */
export function trancheTotal(tranches: readonly Vesting[]): string {
  return fromUnits(totalOf(toUnitTranches(tranches, 'tranches')));
}

/** The amount of explicit tranches dated on or before a date. */
export function vestedBy(date: string, tranches: readonly Vesting[]): string {
  return fromUnits(vestedByUnits(requireDate(date, 'date'), toUnitTranches(tranches, 'tranches')));
}

/**
 * Vested shares at a date: all of them with no vesting, the tranches dated on or before it, or the snapshot's vested
 * quantity on vesting terms (none without a snapshot).
 */
export function vestedAt(state: StockSecurityState, date: string): string {
  return fromUnits(vestedAtUnits(state, requireDate(date, 'date')));
}

/**
 * Whether explicit tranches, if any, cover the whole quantity. A security whose tranches cover less takes no
 * settlement hold, draw or partial terminal event.
 */
export function fullyCovered(state: StockSecurityState): boolean {
  if (state.vesting.kind !== 'tranches') return true;
  return (
    totalOf(toUnitTranches(state.vesting.tranches, 'state.vesting.tranches')) ===
    toUnits(state.quantity, 'state.quantity')
  );
}

/** Tranches in date order; tranches of one date keep their order. */
export function sortTranches(tranches: readonly Vesting[]): Vesting[] {
  return fromUnitTranches(sortUnitTranches(toUnitTranches(tranches, 'tranches')));
}

function drawSorted(quantity: bigint, tranches: readonly UnitTranche[]): UnitTranche[] {
  let remaining = quantity;
  for (const [index, tranche] of tranches.entries()) {
    if (remaining <= 0n) return tranches.slice(index);
    if (tranche.amount > remaining) {
      return [{ date: tranche.date, amount: tranche.amount - remaining }, ...tranches.slice(index + 1)];
    }
    remaining -= tranche.amount;
  }
  return [];
}

/**
 * Takes `quantity` from the earliest tranches, in date order, dropping emptied tranches. A partial settlement draw
 * takes vested shares this way, so the balance keeps the later tranches.
 */
export function drawTranches(quantity: string, tranches: readonly Vesting[]): Vesting[] {
  return fromUnitTranches(
    drawSorted(toUnits(quantity, 'quantity'), sortUnitTranches(toUnitTranches(tranches, 'tranches')))
  );
}

/**
 * The schedule a lot vests by, from an issuance's tranches as OCF states them: its running totals held between zero and
 * the quantity, never more than a later one, so that a negative tranche or one beyond the quantity never vests shares
 * that a later date takes back.
 */
export function clampSchedule(quantity: string, tranches: readonly Vesting[]): Vesting[] {
  const held = toUnits(quantity, 'quantity');
  const sorted = sortUnitTranches(toUnitTranches(tranches, 'tranches'));
  let running = 0n;
  let totals = sorted.map(({ date, amount }) => {
    running += amount;
    return { date, total: running };
  });
  // Where a tranche is negative the order within a day means nothing: only the day's last total counts
  if (sorted.some(({ amount }) => amount < 0n)) {
    totals = totals.filter(({ date }, place) => totals[place + 1]?.date !== date);
  }
  let ceiling = held;
  const kept = [...totals].reverse().map(({ date, total }) => {
    const within = total < 0n ? 0n : total;
    ceiling = within < ceiling ? within : ceiling;
    return { date, total: ceiling };
  });
  const schedule: UnitTranche[] = [];
  let before = 0n;
  for (const { date, total } of kept.reverse()) {
    if (total > before) schedule.push({ date, amount: total - before });
    before = total;
  }
  return fromUnitTranches(schedule);
}

/**
 * The tranches of a lot of `held` shares after `quantity` of them are accelerated on `date`: from the earliest tranches
 * after it, then from shares no tranche covers. As the register applies an acceleration, it takes at most what is
 * unvested on the date, and nothing for a quantity of zero or less.
 */
export function accelerateTranches(
  date: string,
  quantity: string,
  held: string,
  tranches: readonly Vesting[]
): Vesting[] {
  requireDate(date, 'date');
  const sorted = sortUnitTranches(toUnitTranches(tranches, 'tranches'));
  const unvested = toUnits(held, 'held') - vestedByUnits(date, sorted);
  const asked = toUnits(quantity, 'quantity');
  const taken = asked < unvested ? asked : unvested;
  if (taken <= 0n) return fromUnitTranches(sorted);
  const onDate = totalOf(sorted.filter((tranche) => tranche.date === date));
  return fromUnitTranches([
    ...sorted.filter((tranche) => tranche.date < date),
    { date, amount: onDate + taken },
    ...drawSorted(
      taken,
      sorted.filter((tranche) => tranche.date > date)
    ),
  ]);
}
