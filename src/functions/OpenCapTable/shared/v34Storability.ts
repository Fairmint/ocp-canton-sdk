import { OcpErrorCodes, OcpValidationError } from '../../../errors';

/** Refuse a schema-valid value that a template check in the v34 contract would reject. */
export function v34CannotStore(fieldPath: string, what: string, receivedValue?: unknown): never {
  throw new OcpValidationError(fieldPath, `The v34 contract cannot store ${what}`, {
    code: OcpErrorCodes.OUT_OF_RANGE,
    classification: 'v34_contract_limit',
    receivedValue,
  });
}
