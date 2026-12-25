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
import { todayUtc } from './dates';
import { createdRecords } from './references';
import type { RegisterIndex } from './registerIndex';

/** Options of the check: those of `validateOcfBook`, with today in UTC as the default `asOf`. */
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

function applyOperation(records: Map<string, unknown>, operation: UpdateOperation): void {
  if (operation.kind === 'edit') {
    records.set(recordKey(operation.type, operation.data.id), operation.data);
    return;
  }
  if (operation.kind === 'delete') {
    records.delete(recordKey(operation.type, operation.objectId));
    return;
  }
  for (const { entityType, data } of createdRecords(operation)) {
    const key = recordKey(entityType, (data as { id: string }).id);
    // An ID in use is an error of the update: keep both records for the validator to report
    records.set(records.has(key) ? `${key}#${records.size}` : key, data);
  }
}

/** What the validator says of an update. */
export interface UpdateReview {
  /** The errors the book has after the update and not before it */
  errors: OcfBookViolation[];
  /** The warnings of the book after the update that name a record or a security the update writes on */
  warnings: OcfBookViolation[];
}

/** The object and security IDs that the records an update writes have. */
function writtenIds(operations: readonly UpdateOperation[]): { records: Set<string>; securities: Set<string> } {
  const records = new Set<string>();
  const securities = new Set<string>();
  for (const operation of operations) {
    const written = operation.kind === 'edit' ? [operation.data] : createdRecords(operation).map(({ data }) => data);
    for (const record of written) {
      const { id, security_id: securityId } = record as { id: string; security_id?: string };
      records.add(id);
      if (securityId !== undefined) securities.add(securityId);
    }
  }
  return { records, securities };
}

/**
 * The errors an update would add to its book, and the warnings about what it writes, in the order `validateOcfBook`
 * reports them.
 *
 * @throws OcpValidationError when the index holds no payloads
 */
export function reviewUpdate(
  index: RegisterIndex,
  operations: readonly UpdateOperation[],
  options: CheckUpdateOptions = {}
): UpdateReview {
  const findingsOf = (records: ReadonlyMap<string, unknown>): OcfBookViolation[] =>
    validateOcfBook([...records.values()], { asOf: todayUtc(), ...options }).violations.filter(
      ({ acknowledged }) => acknowledged === undefined
    );
  const records = bookRecords(index);
  const before = new Map(records);
  for (const operation of operations) applyOperation(records, operation);
  const after = findingsOf(records);
  const written = writtenIds(operations);
  const warnings = after.filter(
    ({ severity, recordIds, securityIds }) =>
      severity === 'warning' &&
      (recordIds.some((id) => written.records.has(id)) || securityIds.some((id) => written.securities.has(id)))
  );
  const errors = after.filter(({ severity }) => severity === 'error');
  if (errors.length === 0) return { errors, warnings };
  const known = new Map(
    findingsOf(before).map(({ rule, subject, recordIds }) => [JSON.stringify([rule, subject]), new Set(recordIds)])
  );
  // A missing target is one finding however many records name it, so a record that starts to name it is a new error
  const isKnown = ({ rule, subject, recordIds }: OcfBookViolation): boolean => {
    const namedBy = known.get(JSON.stringify([rule, subject]));
    return namedBy !== undefined && (!rule.startsWith('missing_') || recordIds.every((id) => namedBy.has(id)));
  };
  return { errors: errors.filter((error) => !isKnown(error)), warnings };
}

/**
 * The errors an update would add to its book, in the order `validateOcfBook` reports them. An error the book already
 * has, by rule and subject, is not among them, unless the update has another record name what is missing; nor is a
 * warning.
 *
 * @throws OcpValidationError when the index holds no payloads
 */
export function findUpdateViolations(
  index: RegisterIndex,
  operations: readonly UpdateOperation[],
  options: CheckUpdateOptions = {}
): OcfBookViolation[] {
  return reviewUpdate(index, operations, options).errors;
}

/**
 * Refuse an update that makes its book wrong. Returns the warnings about what it writes, which refuse nothing.
 *
 * @throws OcpBookUpdateError with every error the update adds; otherwise as {@link findUpdateViolations}
 */
export function checkUpdate(
  index: RegisterIndex,
  operations: readonly UpdateOperation[],
  options: CheckUpdateOptions = {}
): OcfBookViolation[] {
  const { errors, warnings } = reviewUpdate(index, operations, options);
  if (errors.length > 0) throw new OcpBookUpdateError(errors);
  return warnings;
}
