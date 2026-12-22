import { OcpErrorCodes, OcpValidationError } from '../../../errors';
import { assertSafeOcfJson } from '../../../utils/ocfJsonValidation';

type BatchOperationEnvelopeKind = 'create' | 'edit' | 'delete';

const BATCH_OPERATION_ENVELOPE_FIELDS = {
  create: ['type', 'data'],
  edit: ['type', 'data'],
  delete: ['type', 'id'],
} as const satisfies Record<BatchOperationEnvelopeKind, readonly string[]>;

/** Validate the exact public operation envelope before any field is read. */
export function assertExactBatchOperationEnvelope(
  operation: unknown,
  kind: BatchOperationEnvelopeKind,
  fieldPath: string
): void {
  assertSafeOcfJson(operation, fieldPath);
  const record = operation as Record<string, unknown>;
  const expectedFields = BATCH_OPERATION_ENVELOPE_FIELDS[kind];
  const allowedFields = new Set<string>(expectedFields);
  const unknownField = Object.keys(record).find((field) => !allowedFields.has(field));
  if (unknownField !== undefined) {
    throw new OcpValidationError(`${fieldPath}.${unknownField}`, `Unexpected ${kind} operation field ${unknownField}`, {
      code: OcpErrorCodes.INVALID_FORMAT,
      expectedType: `only ${expectedFields.join(', ')}`,
      receivedValue: record[unknownField],
    });
  }

  for (const field of expectedFields) {
    if (!Object.prototype.hasOwnProperty.call(record, field) || record[field] === undefined) {
      throw new OcpValidationError(`${fieldPath}.${field}`, `${kind} operation is missing required field ${field}`, {
        code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
        expectedType: expectedFields.join(', '),
      });
    }
  }
}
