/**
 * The off-ledger check of an update: the book's OCF as the update leaves it, through `validateOcfBook`.
 *
 * The contract keeps the register consistent, but it does not see the whole book: ceilings, plan pools, the history of
 * warrants, convertibles and equity compensation, and vesting against terms are the SDK's to check. The check refuses
 * what an update makes wrong. A book that has errors already stays writable, or nothing could correct it.
 */

import { OcpErrorCodes, OcpValidationError } from '../errors';
import { defineReadonlyErrorFields } from '../errors/OcpError';
import type { UpdateOperation } from '../types/register';
import type { OcfBookViolation, ValidateOcfBookOptions } from '../validation/book';
import { validateOcfBook } from '../validation/book';
import { createdRecords } from './references';
import type { RegisterIndex } from './registerIndex';

/** Options of the check: those of `validateOcfBook`. */
export type CheckUpdateOptions = ValidateOcfBookOptions;

/** What an update makes wrong in its book. */
export class OcpBookUpdateError extends OcpValidationError {
  /** The errors the book has after the update and not before it, as `validateOcfBook` reports them */
  readonly violations: readonly OcfBookViolation[];

  constructor(violations: readonly OcfBookViolation[]) {
    const [first] = violations;
    const more = violations.length > 1 ? ` (and ${violations.length - 1} more)` : '';
    super('operations', `The update makes the book wrong: ${first?.rule ?? ''}: ${first?.message ?? ''}${more}`, {
      code: OcpErrorCodes.INVALID_FORMAT,
      classification: 'book_check_failed',
    });
    this.name = 'OcpBookUpdateError';
    this.violations = violations;
    defineReadonlyErrorFields(this, { violations });
  }
}

function recordKey(entityType: string, objectId: string): string {
  return JSON.stringify([entityType, objectId]);
}

/** Every record of a book as OCF, by type and ID. */
function bookRecords(index: RegisterIndex): Map<string, unknown> {
  const records = new Map<string, unknown>();
  for (const record of index.records()) {
    if (record.data === null) {
      throw new OcpValidationError(
        'index',
        'The check reads the records: read the book without `retainPayloads: false`',
        {
          code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
          expectedType: 'an index with record payloads',
        }
      );
    }
    records.set(recordKey(record.entityType, record.objectId), record.data);
  }
  return records;
}

function applyOperation(records: Map<string, unknown>, operation: UpdateOperation, place: number): void {
  if (operation.kind === 'edit') {
    records.set(recordKey(operation.type, operation.data.id), operation.data);
    return;
  }
  if (operation.kind === 'delete') {
    records.delete(recordKey(operation.type, operation.objectId));
    return;
  }
  if (operation.kind.startsWith('splitUnits')) {
    throw new OcpValidationError(
      `operations[${place}]`,
      "The check does not compute what settling a split's units changes: validate the book from its source instead, " +
        'and write the update with `checks: false`',
      { code: OcpErrorCodes.INVALID_FORMAT, receivedValue: operation.kind }
    );
  }
  for (const { entityType, data } of createdRecords(operation)) {
    const key = recordKey(entityType, (data as { id: string }).id);
    // An ID in use is an error of the update: keep both records for the validator to report
    records.set(records.has(key) ? `${key}#${records.size}` : key, data);
  }
}

/**
 * The errors an update would add to its book, in the order `validateOcfBook` reports them. An error the book already
 * has, by rule and subject, is not among them; nor is a warning.
 *
 * @throws OcpValidationError when the index holds no payloads, or the update settles a split's units
 */
export function findUpdateViolations(
  index: RegisterIndex,
  operations: readonly UpdateOperation[],
  options: CheckUpdateOptions = {}
): OcfBookViolation[] {
  const errorsOf = (records: ReadonlyMap<string, unknown>): OcfBookViolation[] =>
    validateOcfBook([...records.values()], options).violations.filter(
      ({ severity, acknowledged }) => severity === 'error' && acknowledged === undefined
    );
  const records = bookRecords(index);
  const before = new Map(records);
  operations.forEach((operation, place) => applyOperation(records, operation, place));
  const after = errorsOf(records);
  if (after.length === 0) return [];
  const known = new Set(errorsOf(before).map(({ rule, subject }) => JSON.stringify([rule, subject])));
  return after.filter(({ rule, subject }) => !known.has(JSON.stringify([rule, subject])));
}

/**
 * Refuse an update that makes its book wrong.
 *
 * @throws OcpBookUpdateError with every error the update adds; otherwise as {@link findUpdateViolations}
 */
export function checkUpdate(
  index: RegisterIndex,
  operations: readonly UpdateOperation[],
  options: CheckUpdateOptions = {}
): void {
  const violations = findUpdateViolations(index, operations, options);
  if (violations.length > 0) throw new OcpBookUpdateError(violations);
}
