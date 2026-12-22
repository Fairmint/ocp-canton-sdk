/**
 * Centralized input validation utilities for OCF operations.
 *
 * These utilities provide consistent, actionable error messages and
 * reduce duplicated validation logic across the codebase.
 *
 * @example
 *   ```typescript
 *   import { validateRequiredString, validateRequiredNumeric, OcpValidationError } from './validation';
 *
 *   function createStakeholder(params: CreateStakeholderParams) {
 *     validateRequiredString(params.data.id, 'stakeholder.id');
 *     validateRequiredString(params.data.name.legal_name, 'stakeholder.name.legal_name');
 *     // ...
 *   }
 *   ```
 */

import { OcpErrorCodes, OcpValidationError } from '../errors';
import { tryIsoDateToDateString } from './typeConversions';

// Re-export OcpValidationError for convenience
export { OcpValidationError };

// ===== String Validation =====

/**
 * Validate that a value is a non-empty string.
 *
 * @param value - The value to validate
 * @param fieldPath - Dot-notation path for error messages (e.g., "stakeholder.id")
 * @throws {OcpValidationError} if the value is not a non-empty string
 */
export function validateRequiredString(value: unknown, fieldPath: string): asserts value is string {
  if (typeof value !== 'string') {
    throw new OcpValidationError(fieldPath, 'Required field must be a non-empty string', {
      expectedType: 'non-empty string',
      receivedValue: value,
      code: OcpErrorCodes.INVALID_TYPE,
    });
  }
  if (value.length === 0) {
    throw new OcpValidationError(fieldPath, 'Required field cannot be empty', {
      expectedType: 'non-empty string',
      receivedValue: value,
      code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
    });
  }
}

/**
 * Validate an OCF MD5 checksum.
 *
 * The bundled OCF schema defines MD5 values as exactly 32 hexadecimal
 * characters. Keeping this validation centralized makes direct converters
 * agree with schema-backed generic operations.
 *
 * @param value - The value to validate
 * @param fieldPath - Dot-notation path for error messages
 * @throws {OcpValidationError} if the value is not an OCF MD5 checksum
 */
export function validateMd5(value: unknown, fieldPath: string): asserts value is string {
  validateRequiredString(value, fieldPath);
  if (!/^[a-fA-F0-9]{32}$/.test(value)) {
    throw new OcpValidationError(fieldPath, 'MD5 checksum must contain exactly 32 hexadecimal characters', {
      expectedType: '32-character hexadecimal string',
      receivedValue: value,
      code: OcpErrorCodes.INVALID_FORMAT,
    });
  }
}

/**
 * Validate that a value is a string or undefined/null.
 * Returns the string or null for DAML optional fields.
 *
 * @param value - The value to validate
 * @param fieldPath - Dot-notation path for error messages
 * @returns The string value or null
 * @throws {OcpValidationError} if the value is not a string, undefined, or null
 */
export function validateOptionalString(value: unknown, fieldPath: string): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== 'string') {
    throw new OcpValidationError(fieldPath, 'Optional field must be a string if provided', {
      expectedType: 'string, undefined, or null',
      receivedValue: value,
      code: OcpErrorCodes.INVALID_TYPE,
    });
  }
  return value.length > 0 ? value : null;
}

// ===== Numeric Validation =====

/**
 * Validate that a value is a valid numeric string.
 *
 * @param value - The value to validate
 * @param fieldPath - Dot-notation path for error messages
 * @throws {OcpValidationError} if the value is not a valid numeric string
 */
export function validateRequiredNumeric(value: unknown, fieldPath: string): asserts value is string {
  if (typeof value !== 'string') {
    throw new OcpValidationError(fieldPath, 'Numeric field must be a string', {
      expectedType: 'numeric string',
      receivedValue: value,
      code: OcpErrorCodes.INVALID_TYPE,
    });
  }
  if (value.length === 0) {
    throw new OcpValidationError(fieldPath, 'Numeric string cannot be empty', {
      expectedType: 'non-empty numeric string',
      receivedValue: value,
      code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
    });
  }
  // Strict decimal format: no whitespace, no scientific notation
  if (!/^-?\d+(\.\d+)?$/.test(value)) {
    throw new OcpValidationError(fieldPath, 'String must be a valid decimal numeric format (no scientific notation)', {
      expectedType: 'decimal numeric string (e.g. "100", "3.14", "-50")',
      receivedValue: value,
      code: OcpErrorCodes.INVALID_FORMAT,
    });
  }
}

/**
 * Validate an optional numeric string for DAML.
 * Returns null for undefined/null values.
 *
 * @param value - The value to validate
 * @param fieldPath - Dot-notation path for error messages
 * @returns The numeric string value, or null
 */
export function validateOptionalNumeric(value: unknown, fieldPath: string): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  validateRequiredNumeric(value, fieldPath);
  return value;
}

/**
 * Validate that a numeric string value is within a range (inclusive).
 *
 * @param value - The numeric string value to validate
 * @param fieldPath - Dot-notation path for error messages
 * @param min - Minimum allowed value
 * @param max - Maximum allowed value
 * @throws {OcpValidationError} if the value is not a valid numeric string or outside the range
 */
export function validateNumericRange(value: string, fieldPath: string, min: number, max: number): void {
  validateRequiredNumeric(value, fieldPath);
  const num = Number(value);
  if (num < min || num > max) {
    throw new OcpValidationError(fieldPath, `Value must be between ${min} and ${max}`, {
      expectedType: `numeric string between ${min} and ${max}`,
      receivedValue: value,
      code: OcpErrorCodes.OUT_OF_RANGE,
    });
  }
}

/**
 * Validate that a numeric string value is positive (> 0).
 *
 * @param value - The numeric string value to validate
 * @param fieldPath - Dot-notation path for error messages
 * @throws {OcpValidationError} if the value is not a valid numeric string or not positive
 */
export function validatePositiveNumeric(value: string, fieldPath: string): void {
  validateRequiredNumeric(value, fieldPath);
  const num = Number(value);
  if (num <= 0) {
    throw new OcpValidationError(fieldPath, 'Value must be positive (> 0)', {
      expectedType: 'positive numeric string (> 0)',
      receivedValue: value,
      code: OcpErrorCodes.OUT_OF_RANGE,
    });
  }
}

/**
 * Validate that a numeric string value is non-negative (>= 0).
 *
 * @param value - The numeric string value to validate
 * @param fieldPath - Dot-notation path for error messages
 * @throws {OcpValidationError} if the value is not a valid numeric string or negative
 */
export function validateNonNegativeNumeric(value: string, fieldPath: string): void {
  validateRequiredNumeric(value, fieldPath);
  const num = Number(value);
  if (num < 0) {
    throw new OcpValidationError(fieldPath, 'Value must be non-negative (>= 0)', {
      expectedType: 'non-negative numeric string (>= 0)',
      receivedValue: value,
      code: OcpErrorCodes.OUT_OF_RANGE,
    });
  }
}

/**
 * Return a limit or count given as an option, such as a batch size or a concurrency.
 *
 * @throws {OcpValidationError} if it is not a positive integer
 */
export function requirePositiveInteger(value: number, name: string): number {
  if (Number.isSafeInteger(value) && value > 0) return value;
  throw new OcpValidationError(name, `${name} must be a positive integer`, {
    code: OcpErrorCodes.OUT_OF_RANGE,
    expectedType: 'positive integer',
    receivedValue: value,
  });
}

// ===== Date Validation =====

/**
 * Validate that a value is a valid ISO date string (YYYY-MM-DD).
 *
 * @param value - The value to validate
 * @param fieldPath - Dot-notation path for error messages
 * @throws {OcpValidationError} if the value is not a valid ISO date string
 */
export function validateRequiredDate(value: unknown, fieldPath: string): asserts value is string {
  if (typeof value !== 'string') {
    throw new OcpValidationError(fieldPath, 'Date must be an ISO date string (YYYY-MM-DD)', {
      expectedType: 'ISO date string (YYYY-MM-DD)',
      receivedValue: value,
      code: OcpErrorCodes.INVALID_TYPE,
    });
  }
  // OCF Date is date-only. Reuse the strict calendar parser used by the
  // ledger boundary, but reject valid RFC 3339 date-times in this validator.
  if (tryIsoDateToDateString(value) !== value) {
    throw new OcpValidationError(fieldPath, 'Date must be in ISO format (YYYY-MM-DD)', {
      expectedType: 'ISO date string (YYYY-MM-DD)',
      receivedValue: value,
      code: OcpErrorCodes.INVALID_FORMAT,
    });
  }
}

/**
 * Validate that a value is a valid ISO date string or undefined/null.
 *
 * @param value - The value to validate
 * @param fieldPath - Dot-notation path for error messages
 * @returns The date string or null
 */
export function validateOptionalDate(value: unknown, fieldPath: string): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  validateRequiredDate(value, fieldPath);
  return value;
}

// ===== Enum Validation =====

/**
 * Validate that a value is one of the allowed enum values.
 *
 * @param value - The value to validate
 * @param fieldPath - Dot-notation path for error messages
 * @param allowedValues - Array of allowed values
 * @throws {OcpValidationError} if the value is not in the allowed list
 */
export function validateEnum<T extends string>(
  value: unknown,
  fieldPath: string,
  allowedValues: readonly T[]
): asserts value is T {
  if (typeof value !== 'string') {
    throw new OcpValidationError(fieldPath, `Value must be one of: ${allowedValues.join(', ')}`, {
      expectedType: `one of: ${allowedValues.join(', ')}`,
      receivedValue: value,
      code: OcpErrorCodes.INVALID_TYPE,
    });
  }
  if (!allowedValues.includes(value as T)) {
    throw new OcpValidationError(fieldPath, `Value must be one of: ${allowedValues.join(', ')}`, {
      expectedType: `one of: ${allowedValues.join(', ')}`,
      receivedValue: value,
      code: OcpErrorCodes.INVALID_FORMAT,
    });
  }
}

/**
 * Validate an optional enum value.
 *
 * @param value - The value to validate
 * @param fieldPath - Dot-notation path for error messages
 * @param allowedValues - Array of allowed values
 * @returns The value or null
 */
export function validateOptionalEnum<T extends string>(
  value: unknown,
  fieldPath: string,
  allowedValues: readonly T[]
): T | null {
  if (value === undefined || value === null) {
    return null;
  }
  validateEnum(value, fieldPath, allowedValues);
  return value;
}

// ===== Array Validation =====

/**
 * Validate that a value is a non-empty array.
 *
 * @param value - The value to validate
 * @param fieldPath - Dot-notation path for error messages
 * @throws {OcpValidationError} if the value is not a non-empty array
 */
export function validateRequiredArray<T>(value: unknown, fieldPath: string): asserts value is T[] {
  if (!Array.isArray(value)) {
    throw new OcpValidationError(fieldPath, 'Value must be a non-empty array', {
      expectedType: 'non-empty array',
      receivedValue: value,
      code: OcpErrorCodes.INVALID_TYPE,
    });
  }
  if (value.length === 0) {
    throw new OcpValidationError(fieldPath, 'Array cannot be empty', {
      expectedType: 'non-empty array',
      receivedValue: value,
      code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
    });
  }
}

/**
 * Validate an optional array (can be undefined/null or array with items).
 *
 * @param value - The value to validate
 * @param fieldPath - Dot-notation path for error messages
 * @returns The array or null
 */
export function validateOptionalArray<T>(value: unknown, fieldPath: string): T[] | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (!Array.isArray(value)) {
    throw new OcpValidationError(fieldPath, 'Value must be an array if provided', {
      expectedType: 'array, undefined, or null',
      receivedValue: value,
      code: OcpErrorCodes.INVALID_TYPE,
    });
  }
  return value.length > 0 ? value : null;
}

// ===== Object Validation =====

/**
 * Validate that a value is a non-null object.
 *
 * @param value - The value to validate
 * @param fieldPath - Dot-notation path for error messages
 * @throws {OcpValidationError} if the value is not a non-null object
 */
export function validateRequiredObject(value: unknown, fieldPath: string): asserts value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) {
    throw new OcpValidationError(fieldPath, 'Value must be a non-null object', {
      expectedType: 'non-null object',
      receivedValue: value,
      code: OcpErrorCodes.INVALID_TYPE,
    });
  }
}

/**
 * Validate an optional object.
 *
 * @param value - The value to validate
 * @param fieldPath - Dot-notation path for error messages
 * @returns The object or null
 */
export function validateOptionalObject(value: unknown, fieldPath: string): Record<string, unknown> | null {
  if (value === undefined || value === null) {
    return null;
  }
  validateRequiredObject(value, fieldPath);
  return value;
}

// ===== Monetary Validation =====

/**
 * Monetary object structure for validation.
 */
export interface ValidatedMonetary {
  amount: string;
  currency: string;
}

/**
 * Validate that a value is a valid Monetary object.
 *
 * @param value - The value to validate
 * @param fieldPath - Dot-notation path for error messages
 * @throws {OcpValidationError} if the value is not a valid Monetary object
 */
export function validateRequiredMonetary(value: unknown, fieldPath: string): asserts value is ValidatedMonetary {
  validateRequiredObject(value, fieldPath);
  const obj = value;
  validateRequiredNumeric(obj.amount, `${fieldPath}.amount`);
  validateRequiredString(obj.currency, `${fieldPath}.currency`);
}

/**
 * Validate an optional Monetary object.
 *
 * @param value - The value to validate
 * @param fieldPath - Dot-notation path for error messages
 * @returns The validated monetary object or null
 */
export function validateOptionalMonetary(value: unknown, fieldPath: string): ValidatedMonetary | null {
  if (value === undefined || value === null) {
    return null;
  }
  validateRequiredMonetary(value, fieldPath);
  return {
    amount: value.amount,
    currency: value.currency,
  };
}

// ===== Contract ID Validation =====

/**
 * Validate that a value is a valid Canton contract ID.
 * Contract IDs are typically in format: hexdigits:hexdigits or just hexdigits.
 *
 * @param value - The value to validate
 * @param fieldPath - Dot-notation path for error messages
 * @throws {OcpValidationError} if the value is not a valid contract ID
 */
export function validateContractId(value: unknown, fieldPath: string): asserts value is string {
  validateRequiredString(value, fieldPath);
  // Contract IDs should be non-empty strings; the exact format is flexible
  // but they should not contain whitespace
  if (/\s/.test(value)) {
    throw new OcpValidationError(fieldPath, 'Contract ID cannot contain whitespace', {
      expectedType: 'contract ID without whitespace',
      receivedValue: value,
      code: OcpErrorCodes.INVALID_FORMAT,
    });
  }
}

// ===== Party ID Validation =====

/**
 * Validate that a value is a valid Canton party ID.
 * Party IDs typically follow the format: identifier::fingerprint
 *
 * @param value - The value to validate
 * @param fieldPath - Dot-notation path for error messages
 * @throws {OcpValidationError} if the value is not a valid party ID
 */
export function validatePartyId(value: unknown, fieldPath: string): asserts value is string {
  validateRequiredString(value, fieldPath);
  // Basic validation - party IDs should not contain whitespace
  if (/\s/.test(value)) {
    throw new OcpValidationError(fieldPath, 'Party ID cannot contain whitespace', {
      expectedType: 'party ID without whitespace',
      receivedValue: value,
      code: OcpErrorCodes.INVALID_FORMAT,
    });
  }
}

// ===== Composite Validators =====

/**
 * Validate all items in an array using a validator function.
 *
 * @param items - The array of items to validate
 * @param fieldPath - Base path for error messages
 * @param itemValidator - Function to validate each item
 */
export function validateArrayItems<T>(
  items: unknown[],
  fieldPath: string,
  itemValidator: (item: unknown, itemPath: string) => asserts item is T
): asserts items is T[] {
  for (let i = 0; i < items.length; i++) {
    itemValidator(items[i], `${fieldPath}[${i}]`);
  }
}

/**
 * Create a composite validator that runs multiple validations.
 *
 * @example
 *   ```typescript
 *   const validateStakeholder = createValidator<OcfStakeholder>(
 *     (value, path) => {
 *       validateRequiredString(value.id, `${path}.id`);
 *       validateRequiredObject(value.name, `${path}.name`);
 *       validateRequiredString(value.name?.legal_name, `${path}.name.legal_name`);
 *       validateEnum(value.stakeholder_type, `${path}.stakeholder_type`, ['INDIVIDUAL', 'INSTITUTION']);
 *     }
 *   );
 *
 *   validateStakeholder(data, 'stakeholder');
 *   ```
 */
export function createValidator<T>(
  validatorFn: (value: Record<string, unknown>, fieldPath: string) => void
): (value: unknown, fieldPath: string) => asserts value is T {
  return (value: unknown, fieldPath: string): asserts value is T => {
    validateRequiredObject(value, fieldPath);
    validatorFn(value, fieldPath);
  };
}
