import { OcpErrorCodes, OcpValidationError, type OcpErrorCode } from '../../../errors';

function invalidInteger(
  value: unknown,
  fieldPath: string,
  minimum: number,
  message: string,
  code: OcpErrorCode = OcpErrorCodes.INVALID_FORMAT
): never {
  throw new OcpValidationError(fieldPath, message, {
    code,
    expectedType: `integer >= ${minimum}`,
    receivedValue: value,
  });
}

/** Validate an OCF integer before encoding it as a generated DAML Int string. */
export function ocfVestingPeriodIntegerToDaml(value: unknown, fieldPath: string, minimum: number): string {
  if (value === undefined) {
    return invalidInteger(
      value,
      fieldPath,
      minimum,
      'Required vesting period integer is missing',
      OcpErrorCodes.REQUIRED_FIELD_MISSING
    );
  }
  if (typeof value !== 'number') {
    return invalidInteger(
      value,
      fieldPath,
      minimum,
      'Vesting period integer must be a number',
      OcpErrorCodes.INVALID_TYPE
    );
  }
  if (!Number.isSafeInteger(value) || value < minimum) {
    return invalidInteger(
      value,
      fieldPath,
      minimum,
      `Vesting period integer must be a safe integer greater than or equal to ${minimum}`
    );
  }
  return value.toString();
}

/**
 * Read a generated DAML Int. The contract stores more than a JavaScript number holds exactly: a larger one is read as
 * the nearest number, as a `seniority` is.
 */
export function damlVestingPeriodIntegerToNative(value: unknown, fieldPath: string, minimum: number): number {
  if (value === undefined) {
    return invalidInteger(
      value,
      fieldPath,
      minimum,
      'Required generated DAML Int is missing',
      OcpErrorCodes.REQUIRED_FIELD_MISSING
    );
  }
  if (typeof value !== 'string') {
    return invalidInteger(value, fieldPath, minimum, 'Generated DAML Int must be a string', OcpErrorCodes.INVALID_TYPE);
  }
  if (!/^(?:0|-?[1-9]\d*)$/.test(value)) {
    return invalidInteger(value, fieldPath, minimum, 'Generated DAML Int must use canonical integer syntax');
  }

  const native = Number(value);
  if (native < minimum) {
    return invalidInteger(value, fieldPath, minimum, `Generated DAML Int must be at least ${minimum}`);
  }
  return native;
}
