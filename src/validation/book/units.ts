/**
 * Exact decimal arithmetic for the book validator.
 *
 * An OCF Numeric has at most 10 fractional digits, so a quantity is held as a `bigint` count of units of 10^-10. Unlike
 * a Daml `Decimal` there is no upper bound: a contract's digit limit is not a property of the book.
 */

/** A quantity or amount in units of 10^-10. */
export type Units = bigint;

/** One whole share, in units. */
export const ONE: Units = 10n ** 10n;

/** Reads an OCF Numeric, or returns `undefined` when the value is none (its schema violation is reported elsewhere). */
export { ocfNumericUnits as parseUnits } from '../../utils/numeric10';

/** The shortest decimal text for a number of units. */
export function formatUnits(units: Units): string {
  const magnitude = units < 0n ? -units : units;
  const fraction = (magnitude % ONE).toString().padStart(10, '0').replace(/0+$/, '');
  return `${units < 0n ? '-' : ''}${(magnitude / ONE).toString()}${fraction === '' ? '' : `.${fraction}`}`;
}

/** ⌊units · numerator / denominator⌋ for non-negative units and a positive ratio: scaling never overstates a quantity. */
export function scaleUnits(units: Units, numerator: Units, denominator: Units): Units {
  return (units * numerator) / denominator;
}

export function absolute(units: Units): Units {
  return units < 0n ? -units : units;
}

/** Whether a quantity is above a limit by more than rounding, which is always less than the tolerance. */
export function exceeds(units: Units, limit: Units, tolerance: Units): boolean {
  return units > limit && units - limit >= tolerance;
}

export function sum(values: Iterable<Units>): Units {
  let total = 0n;
  for (const value of values) total += value;
  return total;
}

/** The smallest of some quantities, or zero when there are none. */
export function smallest(units: readonly Units[]): Units {
  return units.length === 0 ? 0n : units.reduce((a, b) => (a < b ? a : b));
}

/** The largest of some quantities, or zero when there are none. */
export function largest(units: readonly Units[]): Units {
  return units.length === 0 ? 0n : units.reduce((a, b) => (a > b ? a : b));
}
