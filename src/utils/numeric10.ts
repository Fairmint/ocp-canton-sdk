const NUMERIC_10_SCALE = 10n;
const NUMERIC_10_INTEGER_DIGITS = 28n;
const MAX_INPUT_LENGTH = 256;
const NUMERIC_PATTERN = /^([+-]?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/;
const OCF_NUMERIC_PATTERN = /^[+-]?\d+(?:\.\d{1,10})?$/;

export type Numeric10Result =
  { readonly ok: true; readonly value: string } | { readonly ok: false; readonly message: string };

export interface Numeric10Options {
  readonly allowExponent?: boolean;
  readonly nonNegative?: boolean;
}

/**
 * Drop redundant leading integer zeroes, keeping the sign and at least one integer digit. OCF Numeric has no length
 * limit, so `'0'.repeat(300) + '1'` is the value `1`; the length bound below guards what remains.
 */
export function stripLeadingIntegerZeros(value: string): string {
  return value.replace(/^([+-]?)0+(?=\d)/, '$1');
}

/** Compare two fixed-point decimal strings exactly: negative, zero or positive as `a` is below, equal to or above `b`. */
export function compareDecimalStrings(a: string, b: string): number {
  return compareDecimalSum([a], b);
}

/** Compare the exact sum of fixed-point decimal strings with another, as {@link compareDecimalStrings} does. */
export function compareDecimalSum(values: readonly string[], b: string): number {
  const scale = Math.max(fractionLength(b), ...values.map(fractionLength));
  const difference = values.reduce((total, value) => total + scaledDecimal(value, scale), 0n) - scaledDecimal(b, scale);
  return difference < 0n ? -1 : difference > 0n ? 1 : 0;
}

function fractionLength(value: string): number {
  const point = value.indexOf('.');
  return point < 0 ? 0 : value.length - point - 1;
}

/** A fixed-point decimal string as a whole number of units of 10^-scale. */
function scaledDecimal(value: string, scale: number): bigint {
  const negative = value.startsWith('-');
  const digits = value.replace(/^[+-]/, '').replace('.', '') + '0'.repeat(scale - fractionLength(value));
  return negative ? -BigInt(digits) : BigInt(digits);
}

/**
 * An OCF Numeric as a whole number of units of 10^-10, or `undefined` when the value is none. Unlike
 * {@link canonicalizeOcfNumeric10} it has no upper bound: 28 integer digits are a limit of DAML, not of OCF.
 */
export function ocfNumericUnits(value: unknown): bigint | undefined {
  return typeof value === 'string' && OCF_NUMERIC_PATTERN.test(value) ? scaledDecimal(value, 10) : undefined;
}

function failure(message: string): Numeric10Result {
  return { ok: false, message };
}

/** Whether a fixed-point decimal string has more integer digits than a DAML Numeric(10) holds. */
export function exceedsNumeric10(value: string): boolean {
  const integerDigits = stripLeadingIntegerZeros(value).replace(/^[+-]/, '').split('.', 1)[0] ?? '';
  return BigInt(integerDigits.length) > NUMERIC_10_INTEGER_DIGITS;
}

/** Canonicalize a Numeric(10) string using exact digit arithmetic. */
export function canonicalizeNumeric10(input: string, options: Numeric10Options = {}): Numeric10Result {
  const value = stripLeadingIntegerZeros(input);
  if (value.length > MAX_INPUT_LENGTH) return failure('Numeric representation is unreasonably long');

  const match = NUMERIC_PATTERN.exec(value);
  if (!match) return failure('Must be a valid fixed-point Numeric string');
  const captures: ReadonlyArray<string | undefined> = match;
  const sign = captures[1] ?? '';
  const integerDigits = captures[2];
  const fractionalDigits = captures[3] ?? '';
  const exponentText = captures[4];
  if (integerDigits === undefined) return failure('Must be a valid fixed-point Numeric string');
  if (exponentText !== undefined && !options.allowExponent) {
    return failure('Scientific notation is not supported');
  }

  const allDigits = `${integerDigits}${fractionalDigits}`.replace(/^0+/, '');
  if (allDigits === '') return { ok: true, value: '0' };

  const significantDigits = allDigits.replace(/0+$/, '');
  const trailingZeros = BigInt(allDigits.length - significantDigits.length);
  const exponent = BigInt(exponentText ?? '0');
  const decimalPower = exponent - BigInt(fractionalDigits.length) + trailingZeros;
  const decimalIndex = BigInt(significantDigits.length) + decimalPower;
  const scale = decimalPower < 0n ? -decimalPower : 0n;

  if (scale > NUMERIC_10_SCALE) return failure('Must not exceed DAML Numeric 10 scale');
  if (decimalIndex > NUMERIC_10_INTEGER_DIGITS) {
    return failure('Must not exceed DAML Numeric 10 28-digit integer range');
  }

  let magnitude: string;
  if (decimalPower >= 0n) {
    magnitude = `${significantDigits}${'0'.repeat(Number(decimalPower))}`;
  } else if (decimalIndex > 0n) {
    const splitIndex = Number(decimalIndex);
    magnitude = `${significantDigits.slice(0, splitIndex)}.${significantDigits.slice(splitIndex)}`;
  } else {
    magnitude = `0.${'0'.repeat(Number(-decimalIndex))}${significantDigits}`;
  }

  if (options.nonNegative && sign === '-') return failure('Numeric value must be non-negative');
  return { ok: true, value: sign === '-' ? `-${magnitude}` : magnitude };
}

/** Canonicalize a schema-valid OCF Numeric at the DAML Numeric(10) boundary. */
export function canonicalizeOcfNumeric10(
  input: string,
  options: Omit<Numeric10Options, 'allowExponent'> = {}
): Numeric10Result {
  const value = stripLeadingIntegerZeros(input);
  if (value.length > MAX_INPUT_LENGTH) return failure('Numeric representation is unreasonably long');
  if (!OCF_NUMERIC_PATTERN.test(value)) {
    return failure('Must be a fixed-point OCF Numeric string with at most 10 decimal places');
  }
  return canonicalizeNumeric10(value, { ...options, allowExponent: false });
}
