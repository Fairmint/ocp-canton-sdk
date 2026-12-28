/**
 * Utility functions to convert between DAML types and TypeScript-native types
 *
 * This file contains ONLY shared helper functions used by multiple entity conversion files. Entity-specific conversions
 * have been moved to their respective function files.
 */

import { OcpErrorCodes, OcpParseError, OcpValidationError } from '../errors';
import type { Address, AddressType, ConversionTriggerType, Monetary } from '../types/native';
import { damlEnumConstructor, ocfEnumValue, type DamlEnumConstructor } from './damlEnums';
import { canonicalizeOcfNumeric10, exceedsNumeric10, stripLeadingIntegerZeros } from './numeric10';

// Public conversion helpers use stable structural wire shapes. Generated DAML
// package declarations stay private to the ledger implementation boundary.
interface DamlMonetary {
  amount: string;
  currency: string;
}
type DamlAddressType = DamlEnumConstructor<'OcfAddressType'>;
interface DamlAddress {
  address_type: DamlAddressType;
  country: string;
  city: string | null;
  country_subdivision: string | null;
  postal_code: string | null;
  street_suite: string | null;
}

// ===== Type Guards =====

/**
 * Type guard to check if a value is a plain object (not null and not an array).
 * Used for validating DAML contract response data before accessing properties.
 *
 * @param value - The value to check
 * @returns True if value is a non-null, non-array object
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// ===== Date Conversion Helpers =====

const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const RFC3339_DATE_TIME_PATTERN =
  /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

const DATE_EXPECTED_TYPE = 'YYYY-MM-DD or RFC 3339 date-time string with Z or numeric offset';

function isValidCalendarDate(value: string): boolean {
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));

  if (year < 1 || month < 1 || month > 12 || day < 1) return false;

  const isLeapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = month === 2 ? (isLeapYear ? 29 : 28) : [4, 6, 9, 11].includes(month) ? 30 : 31;
  return day <= daysInMonth;
}

/**
 * Return the lexical date prefix for a valid OCF date or RFC 3339 date-time.
 *
 * This deliberately does not convert through `Date`: an offset timestamp such as
 * `2024-01-15T23:30:00-05:00` represents the OCF date `2024-01-15`, even though
 * its UTC representation falls on the following day.
 */
export function tryIsoDateToDateString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  if (!DATE_ONLY_PATTERN.test(value) && !RFC3339_DATE_TIME_PATTERN.test(value)) return null;
  if (!isValidCalendarDate(value)) return null;
  return value.slice(0, 10);
}

function requireIsoDate(value: unknown, fieldPath: string): string {
  if (typeof value !== 'string') {
    throw new OcpValidationError(fieldPath, 'Expected a date string', {
      expectedType: DATE_EXPECTED_TYPE,
      receivedValue: value,
      code: OcpErrorCodes.INVALID_TYPE,
    });
  }

  const date = tryIsoDateToDateString(value);
  if (date !== null) return date;

  // OCF's calendar has a year 0000, a leap year, and Daml's starts at 0001.
  if (value.startsWith('0000') && tryIsoDateToDateString(`2000${value.slice(4)}`) !== null) {
    throw new OcpValidationError(fieldPath, 'The contract cannot store a date before the year 0001', {
      code: OcpErrorCodes.OUT_OF_RANGE,
      classification: 'contract_limit',
      receivedValue: value,
    });
  }

  throw new OcpValidationError(fieldPath, `Expected a valid ${DATE_EXPECTED_TYPE}`, {
    expectedType: DATE_EXPECTED_TYPE,
    receivedValue: value,
    code: OcpErrorCodes.INVALID_FORMAT,
  });
}

/**
 * Convert a valid OCF date to a Daml `Date` string (`YYYY-MM-DD`).
 *
 * OCF dates are lexical calendar dates, even when callers provide an RFC 3339
 * date-time with an offset. The validated first ten characters are returned as
 * they are: no `Date` is constructed and nothing is converted to UTC, so
 * `2024-01-15T23:30:00-05:00` stays `2024-01-15`.
 */
export function dateStringToDAMLDate(value: unknown, fieldPath: string): string {
  return requireIsoDate(value, fieldPath);
}

/**
 * Convert an optional OCF date to a Daml `Date`. Only null and undefined mean
 * "absent"; every present runtime value is validated by the required
 * converter so malformed values cannot be silently discarded.
 */
export function optionalDateStringToDAMLDate(value: unknown, fieldPath: string): string | null {
  return value === null || value === undefined ? null : dateStringToDAMLDate(value, fieldPath);
}

/**
 * Convert a required-but-nullable OCF date to a Daml `Date`. Explicit null is the
 * only absent representation; undefined and every other runtime value must
 * satisfy the required date validator.
 */
export function nullableDateStringToDAMLDate(value: unknown, fieldPath: string): string | null {
  return value === null ? null : dateStringToDAMLDate(value, fieldPath);
}

/**
 * Convert a Daml RelTime value (as microseconds string) to DAML RelTime format DAML RelTime is serialized as an object
 * with a microseconds field
 */
export function relTimeToDAML(microseconds: string): { microseconds: string } {
  return { microseconds };
}

/**
 * Convert a Daml `Date` read from the ledger to an OCF date. The ledger encodes a Daml `Date` only as an exact valid
 * `YYYY-MM-DD` (the JSON API rejects every timestamp form), so anything else is a schema mismatch.
 *
 * @throws OcpParseError with code SCHEMA_MISMATCH when the value is not an exact valid `YYYY-MM-DD`
 */
export function damlDateToDateString(value: unknown, fieldPath: string): string {
  if (typeof value === 'string' && DATE_ONLY_PATTERN.test(value) && isValidCalendarDate(value)) return value;
  throw new OcpParseError(`Expected a Daml Date (YYYY-MM-DD) at ${fieldPath}`, {
    source: fieldPath,
    code: OcpErrorCodes.SCHEMA_MISMATCH,
    context: { expectedType: 'Daml Date (YYYY-MM-DD)', receivedValue: value },
  });
}

/**
 * Convert an optional Daml `Date` to an optional OCF date. Only null and
 * undefined mean "absent"; every present value is validated.
 */
export function optionalDamlDateToDateString(value: unknown, fieldPath: string): string | undefined {
  return value === null || value === undefined ? undefined : damlDateToDateString(value, fieldPath);
}

/** Convert a required-but-nullable Daml `Date`; only explicit null is absent. */
export function nullableDamlDateToDateString(value: unknown, fieldPath: string): string | null {
  return value === null ? null : damlDateToDateString(value, fieldPath);
}

/**
 * Normalize a numeric string by removing trailing zeros after the decimal point. DAML returns numbers like
 * "5000000.0000000000" but OCF expects "5000000". Also handles removing the decimal point if all fractional digits are
 * zeros, and drops a leading '+' and redundant leading zeros, which OCF Numeric allows and which carry no information.
 *
 * @throws OcpValidationError if the string contains scientific notation (e.g., "1.5e10"), is not a valid numeric string,
 *   or has more integer digits than the ledger stores (classification `contract_limit`)
 */
export function normalizeNumericString(value: string | number, fieldPath = 'numericString'): string {
  // DAML Numeric values may arrive as JavaScript numbers at runtime
  // despite being typed as string in the generated package types.
  // Coerce to string at this boundary.
  if (typeof value === 'number') {
    return normalizeNumericString(value.toString(), fieldPath);
  }

  // Validate: reject scientific notation
  if (value.toLowerCase().includes('e')) {
    throw new OcpValidationError(fieldPath, `Scientific notation is not supported`, {
      expectedType: 'string (decimal format)',
      receivedValue: value,
      code: OcpErrorCodes.INVALID_FORMAT,
    });
  }

  // Validate: must be a valid numeric string (optional sign, digits, optional decimal and more digits)
  if (!/^[+-]?\d+(\.\d+)?$/.test(value)) {
    throw new OcpValidationError(fieldPath, `Invalid numeric string format`, {
      expectedType: 'string (decimal format)',
      receivedValue: value,
      code: OcpErrorCodes.INVALID_FORMAT,
    });
  }
  // OCF Numeric has no upper bound, but the ledger refuses the whole batch for a number that DAML cannot hold.
  if (exceedsNumeric10(value)) {
    throw new OcpValidationError(
      fieldPath,
      'The contract cannot store a number with more than 28 digits before the decimal point',
      {
        expectedType: 'string (decimal with at most 28 integer digits)',
        receivedValue: value,
        code: OcpErrorCodes.OUT_OF_RANGE,
        classification: 'contract_limit',
      }
    );
  }

  // The ledger returns a negative zero as "0".
  if (/^-[0.]+$/.test(value)) return '0';

  const canonical = stripLeadingIntegerZeros(value.startsWith('+') ? value.slice(1) : value);

  // If no decimal point, there are no trailing zeros to remove
  if (!canonical.includes('.')) {
    return canonical;
  }

  // Remove trailing zeros after decimal point
  const result = canonical.replace(/\.?0+$/, '');

  // If we ended up with just an empty string after the decimal, it means there was nothing before it
  // This shouldn't happen with valid numeric strings, but just in case:
  if (result === '') {
    return '0';
  }

  return result;
}

/**
 * Normalize an OCF Percentage (`^0?(\.[0-9]{1,10})?$|^1(\.0{1,10})?$`) for a DAML Decimal field.
 *
 * OCF makes the leading `0` optional (`".2"` is a valid Percentage), so a missing integer digit is restored. The empty
 * string the OCF pattern also admits has no value to write, so it is refused rather than read as `"0"`.
 *
 * @throws OcpValidationError for a value that is not a decimal string, and for the empty string, which has the
 *   classification `contract_limit`
 */
export function normalizePercentageString(value: string | number, fieldPath = 'percentage'): string {
  if (value === '') {
    throw new OcpValidationError(fieldPath, 'An empty OCF Percentage has no numeric value; give one', {
      expectedType: 'non-empty OCF Percentage string',
      receivedValue: value,
      code: OcpErrorCodes.OUT_OF_RANGE,
      classification: 'contract_limit',
    });
  }
  const withIntegerDigit = typeof value === 'string' && value.startsWith('.') ? `0${value}` : value;
  return normalizeNumericString(withIntegerDigit, fieldPath);
}

/**
 * Pass through an optional numeric string for DAML fields.
 * Returns null for null/undefined values (DAML optional field semantics).
 */
export function optionalNumberToString(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return value;
}

/**
 * An optional ID for the ledger, where an empty one is written as absent: it names nothing, and the contract refuses an
 * empty reference.
 */
export function optionalString(value: string | null | undefined): string | null {
  return !value || value === '' ? null : value;
}

/** An optional text as the ledger holds it. OCF allows an empty one. For an ID, see {@link optionalString}. */
export function optionalText(value: string | null | undefined): string | null {
  return value ?? null;
}

/**
 * Convert an unknown value to a string, returning empty string for null/undefined.
 * Throws for non-string types (numbers, objects, etc.) to prevent silent coercion.
 *
 * Used internally for DAML optional enum fields where null means "not set".
 */
export function safeString(value: unknown, fieldPath = 'safeString'): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  throw new OcpValidationError(fieldPath, `Expected a string value, got ${typeof value}`, {
    code: OcpErrorCodes.INVALID_TYPE,
    expectedType: 'string',
    receivedValue: value,
  });
}

// ===== DAML Enum Conversions =====

/**
 * Convert a DAML trigger type tag to OCF ConversionTriggerType enum value.
 * Used by WarrantIssuance and ConvertibleIssuance converters to map DAML variant tags
 * to the standardized OCF enum values.
 *
 * @param tag - The DAML trigger type tag (e.g., 'OcfConversionTriggerTypeAutomaticOnDate')
 * @param source - Contextual source path used when the tag is unknown
 * @returns The corresponding OCF ConversionTriggerType enum value
 */
export function mapDamlTriggerTypeToOcf(tag: string, source = 'triggerType.tag'): ConversionTriggerType {
  return ocfEnumValue('OcfConversionTriggerType', tag, source);
}

// ===== Monetary Value Conversions =====

export function monetaryToDaml(monetary: Monetary, fieldPath?: string): DamlMonetary {
  return {
    amount: normalizeNumericString(monetary.amount, fieldPath ? `${fieldPath}.amount` : 'numericString'),
    currency: monetary.currency,
  };
}

export function damlMonetaryToNative(damlMonetary: DamlMonetary): Monetary {
  return {
    amount: normalizeNumericString(damlMonetary.amount),
    currency: damlMonetary.currency,
  };
}

/**
 * Convert DAML monetary data to native OCF format with validation.
 * Validates that amount and currency fields are present and correctly typed.
 *
 * @param monetary - The raw monetary object (or null/undefined)
 * @returns The validated native monetary object, or undefined if input is null/undefined
 * @throws OcpValidationError if amount or currency are invalid
 */
export function damlMonetaryToNativeWithValidation(monetary: unknown, fieldPath = 'monetary'): Monetary | undefined {
  if (monetary === null || monetary === undefined) return undefined;
  if (!isRecord(monetary)) {
    throw new OcpValidationError(fieldPath, 'Monetary value must be a non-null object', {
      code: OcpErrorCodes.INVALID_TYPE,
      expectedType: 'Monetary object or null/undefined',
      receivedValue: monetary,
    });
  }

  // Validate amount exists and is string
  if (monetary.amount === undefined || monetary.amount === null) {
    throw new OcpValidationError(`${fieldPath}.amount`, 'Monetary amount is required but was undefined or null', {
      code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
      expectedType: 'string',
      receivedValue: monetary.amount,
    });
  }
  if (typeof monetary.amount !== 'string') {
    throw new OcpValidationError(
      `${fieldPath}.amount`,
      `Monetary amount must be a string, got ${typeof monetary.amount}`,
      {
        code: OcpErrorCodes.INVALID_TYPE,
        expectedType: 'string',
        receivedValue: monetary.amount,
      }
    );
  }

  // Validate currency exists and is string
  if (typeof monetary.currency !== 'string' || !monetary.currency) {
    throw new OcpValidationError(
      `${fieldPath}.currency`,
      'Monetary currency is required and must be a non-empty string',
      {
        code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
        expectedType: 'string',
        receivedValue: monetary.currency,
      }
    );
  }

  const amount = normalizeNumericString(monetary.amount, `${fieldPath}.amount`);
  return { amount, currency: monetary.currency };
}

// ===== Initial Shares Authorized Conversions =====

/** DAML type for OcfInitialSharesAuthorized union */
type DamlInitialSharesAuthorized =
  | { tag: 'OcfInitialSharesNumeric'; value: string }
  | { tag: 'OcfInitialSharesEnum'; value: DamlEnumConstructor<'OcfAuthorizedShares'> };

/**
 * Convert initial_shares_authorized value to DAML tagged union format.
 * V30 DAML contracts use OcfInitialSharesAuthorized union type:
 * - OcfInitialSharesNumeric Decimal - for numeric values
 * - OcfInitialSharesEnum - for "UNLIMITED" or "NOT APPLICABLE"
 *
 * @param value - Numeric string, or "UNLIMITED"/"NOT APPLICABLE"
 * @returns DAML-formatted discriminated union
 */
export function initialSharesAuthorizedToDaml(value: string): DamlInitialSharesAuthorized {
  if (value === 'UNLIMITED') {
    return { tag: 'OcfInitialSharesEnum', value: damlEnumConstructor('OcfAuthorizedShares', 'UNLIMITED') };
  }
  if (value === 'NOT APPLICABLE') {
    return { tag: 'OcfInitialSharesEnum', value: damlEnumConstructor('OcfAuthorizedShares', 'NOT APPLICABLE') };
  }
  const numeric = canonicalizeOcfNumeric10(value);
  if (numeric.ok) {
    return {
      tag: 'OcfInitialSharesNumeric',
      value: numeric.value,
    };
  }
  throw new OcpValidationError(
    'initial_shares_authorized',
    `Expected a DAML Numeric 10 string, "UNLIMITED", or "NOT APPLICABLE", got "${value}": ${numeric.message}`,
    {
      code: OcpErrorCodes.INVALID_FORMAT,
      expectedType: 'numeric string | "UNLIMITED" | "NOT APPLICABLE"',
      receivedValue: value,
    }
  );
}

// ===== Address Conversions =====

function addressTypeToDaml(addressType: AddressType): DamlAddressType {
  return damlEnumConstructor('OcfAddressType', addressType, 'address.address_type');
}

function damlAddressTypeToNative(damlType: DamlAddressType): AddressType {
  return ocfEnumValue('OcfAddressType', damlType, 'address.address_type');
}

export function addressToDaml(address: Address): DamlAddress {
  return {
    address_type: addressTypeToDaml(address.address_type),
    street_suite: optionalText(address.street_suite),
    city: optionalText(address.city),
    country_subdivision: optionalText(address.country_subdivision),
    country: address.country,
    postal_code: optionalText(address.postal_code),
  };
}

export function damlAddressToNative(damlAddress: DamlAddress): Address {
  return {
    address_type: damlAddressTypeToNative(damlAddress.address_type),
    country: damlAddress.country,
    ...(typeof damlAddress.street_suite === 'string' ? { street_suite: damlAddress.street_suite } : {}),
    ...(typeof damlAddress.city === 'string' ? { city: damlAddress.city } : {}),
    ...(typeof damlAddress.country_subdivision === 'string'
      ? { country_subdivision: damlAddress.country_subdivision }
      : {}),
    ...(typeof damlAddress.postal_code === 'string' ? { postal_code: damlAddress.postal_code } : {}),
  };
}

// ===== DAML Map Helpers =====

/**
 * Parse a DAML Map from JSON API v2 response.
 *
 * DAML Maps are serialized as arrays of key-value tuples:
 * `[[key1, value1], [key2, value2], ...]`
 *
 * @param data - Raw DAML Map data from JSON API response (array of tuples)
 * @returns Array of [key, value] tuples, or empty array if data is null/undefined
 * @throws OcpParseError if the data format is invalid
 *
 * @example
 * ```typescript
 * const arrayData = [['id1', 'contract1'], ['id2', 'contract2']];
 * parseDamlMap(arrayData); // Returns [['id1', 'contract1'], ['id2', 'contract2']]
 *
 * const entries = parseDamlMap(data);
 * const map = new Map(entries);
 * ```
 */
export function parseDamlMap<K extends string, V>(data: unknown): Array<[K, V]> {
  if (data == null) {
    return [];
  }

  if (!Array.isArray(data)) {
    throw new OcpParseError(`parseDamlMap: Expected array of tuples, got ${typeof data}`, {
      code: OcpErrorCodes.INVALID_TYPE,
    });
  }

  return data.map((entry, index) => {
    if (!Array.isArray(entry) || entry.length !== 2) {
      throw new OcpParseError(`parseDamlMap: Invalid entry at index ${index} - expected [key, value] tuple`, {
        code: OcpErrorCodes.INVALID_FORMAT,
      });
    }
    const [key, value] = entry as [unknown, unknown];
    if (typeof key !== 'string') {
      throw new OcpParseError(`parseDamlMap: Invalid key type at index ${index} - expected string, got ${typeof key}`, {
        code: OcpErrorCodes.INVALID_TYPE,
      });
    }
    return [key as K, value as V];
  });
}

// ===== Data Cleaning Helpers =====

/**
 * Ensure a value is an array, normalizing null/undefined to an empty array.
 *
 * This is useful for OCF fields that should be arrays but may come from raw data
 * where they are null or undefined. The SDK normalizes these to empty arrays
 * to satisfy DAML contract requirements.
 *
 * @param value - The value to normalize (may be undefined, null, or an array)
 * @returns The array value, or an empty array if the input was null/undefined
 *
 * @example
 *   ```typescript
 *   ensureArray([1, 2, 3]); // Returns [1, 2, 3]
 *   ensureArray(null); // Returns []
 *   ensureArray(undefined); // Returns []
 *   ```
 */
export function ensureArray<T>(value: T[] | null | undefined): T[] {
  if (Array.isArray(value)) {
    return value;
  }
  return [];
}

/**
 * The comments of a record as the ledger holds them: as given, also an empty one.
 * Defensively drops null values that may appear at runtime despite TypeScript types.
 */
export function cleanComments(comments?: Array<string | null>): string[] {
  const runtimeComments: unknown = comments;
  if (runtimeComments === undefined || runtimeComments === null) return [];
  if (!Array.isArray(runtimeComments)) {
    throw new OcpValidationError('comments', 'Comments must be an array when provided', {
      code: OcpErrorCodes.INVALID_TYPE,
      expectedType: 'string[] or omitted',
      receivedValue: runtimeComments,
    });
  }
  return runtimeComments.filter((c): c is string => typeof c === 'string');
}

// ===== Shared DAML-to-Native Transfer/Cancellation Helpers =====

/**
 * Common DAML data structure for quantity-based transfers (Stock, Warrant, EquityCompensation).
 * All three share the same field structure for the transfer operation.
 */
export interface DamlQuantityTransferData {
  id: string;
  date: string;
  security_id: string;
  quantity: string;
  resulting_security_ids: string[];
  balance_security_id?: string;
  consideration_text?: string;
  comments?: string[];
}

/**
 * Common native output structure for quantity-based transfers.
 * The entity-specific converters will assert the correct return type.
 */
export interface NativeQuantityTransferData {
  id: string;
  date: string;
  security_id: string;
  quantity: string;
  resulting_security_ids: string[];
  balance_security_id?: string;
  consideration_text?: string;
  comments?: string[];
}

/**
 * Convert DAML quantity-based transfer data to native OCF format.
 * Used by Stock, Warrant, and EquityCompensation transfer converters.
 *
 * @param d - The DAML transfer data object
 * @param dateFieldPath - Contextual path for date validation failures
 * @returns The native transfer object (without object_type)
 */
export function quantityTransferToNative(
  d: DamlQuantityTransferData,
  dateFieldPath: string
): NativeQuantityTransferData {
  return {
    id: d.id,
    date: damlDateToDateString(d.date, dateFieldPath),
    security_id: d.security_id,
    quantity: normalizeNumericString(d.quantity),
    resulting_security_ids: d.resulting_security_ids,
    ...(d.balance_security_id ? { balance_security_id: d.balance_security_id } : {}),
    ...(typeof d.consideration_text === 'string' ? { consideration_text: d.consideration_text } : {}),
    ...(Array.isArray(d.comments) && d.comments.length > 0 ? { comments: d.comments } : {}),
  };
}

/**
 * Common DAML data structure for quantity-based cancellations (Stock, Warrant, EquityCompensation).
 * All three share the same field structure for the cancellation operation.
 */
export interface DamlQuantityCancellationData {
  id: string;
  date: string;
  security_id: string;
  quantity: string;
  reason_text: string;
  balance_security_id?: string;
  comments?: string[];
}

/**
 * Common native output structure for quantity-based cancellations.
 * The entity-specific converters will assert the correct return type.
 */
export interface NativeQuantityCancellationData {
  id: string;
  date: string;
  security_id: string;
  quantity: string;
  reason_text: string;
  balance_security_id?: string;
  comments?: string[];
}

/**
 * Convert DAML quantity-based cancellation data to native OCF format.
 * Used by Stock, Warrant, and EquityCompensation cancellation converters.
 *
 * @param d - The DAML cancellation data object
 * @param dateFieldPath - Contextual path for date validation failures
 * @returns The native cancellation object (without object_type)
 */
export function quantityCancellationToNative(
  d: DamlQuantityCancellationData,
  dateFieldPath: string
): NativeQuantityCancellationData {
  return {
    id: d.id,
    date: damlDateToDateString(d.date, dateFieldPath),
    security_id: d.security_id,
    quantity: normalizeNumericString(d.quantity),
    reason_text: d.reason_text,
    ...(d.balance_security_id ? { balance_security_id: d.balance_security_id } : {}),
    ...(Array.isArray(d.comments) && d.comments.length > 0 ? { comments: d.comments } : {}),
  };
}
