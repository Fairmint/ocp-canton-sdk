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

const NUMERIC_PATTERN = /^([+-]?)(\d+)(?:\.(\d{1,10}))?$/;

/** Reads an OCF Numeric, or returns `undefined` when the value is none (its schema violation is reported elsewhere). */
export function parseUnits(value: unknown): Units | undefined {
  if (typeof value !== 'string') return undefined;
  const match = NUMERIC_PATTERN.exec(value);
  if (match === null) return undefined;
  const [, sign, whole = '0', fraction = ''] = match;
  const magnitude = BigInt(whole) * ONE + BigInt(fraction.padEnd(10, '0'));
  return sign === '-' ? -magnitude : magnitude;
}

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

export function sum(values: Iterable<Units>): Units {
  let total = 0n;
  for (const value of values) total += value;
  return total;
}
