/**
 * How close a cap table is to the largest size that an OpenCapTable-v34 contract can be written at.
 *
 * Every v34 `UpdateCapTable` checks the whole book, so its transaction view holds every object on the cap table, and
 * the ledger refuses a view over its maximum size. The SDK can only make this limit visible: splitting a write does not
 * help, because each part still loads the whole book. A register that does not load the book on each write has no such
 * limit, so none of these numbers apply to one.
 *
 * @module capacity
 */

import { OcpContractError, OcpErrorCodes, OcpValidationError } from '../../../errors';
import type { CapTableState } from './getCapTableState';

/** From this many objects in one write, a v34 cap table is close to the limit. */
export const V34_WARN_OBJECTS = 8_000;

/** The most objects one v34 write should hold. The ledger was seen to refuse writes above about 10,300 small objects. */
export const V34_MAX_OBJECTS = 10_000;

/** Canton's default maximum view size, 10 MiB. */
export const V34_MAX_VIEW_BYTES = 10_485_760;

const WARN_VIEW_FRACTION = 0.8;

/** The classification of an error about a write that is too large for the contract, wherever the limit was noticed. */
export const CAP_TABLE_CAPACITY_EXCEEDED = 'cap_table_capacity_exceeded';

/** The number of operations of each kind in one write. */
export interface CapTableChange {
  creates?: number;
  edits?: number;
  deletes?: number;
}

export interface CapTableCapacityOptions {
  /**
   * The average size of the book's objects on the ledger. The limit is one of bytes, so a book of large objects, such as
   * grants with many vestings, reaches it with fewer of them than `maxObjects`. When given, the estimated size of the
   * write counts too: from 80% of the maximum view size it is `approaching`, above 100% it is `exceeded`.
   */
  averageObjectBytes?: number;
  /** Default: {@link V34_WARN_OBJECTS} */
  warnAt?: number;
  /** Default: {@link V34_MAX_OBJECTS} */
  maxObjects?: number;
}

export interface CapTableCapacity {
  status: 'ok' | 'approaching' | 'exceeded';
  /** Objects on the cap table now, without the issuer */
  objectsBefore: number;
  /** Objects on the cap table once the write is done */
  objectsAfter: number;
  /** Objects that the write itself loads or creates. A deleted or replaced object is an input of it, so it counts. */
  objectsInView: number;
  /** `objectsInView` at `averageObjectBytes` each, when that is given */
  estimatedBytes?: number;
}

/** Count the objects on a cap table, without its issuer. */
export function countCapTableObjects(state: Pick<CapTableState, 'entities'>): number {
  let count = 0;
  for (const [entityType, ids] of state.entities) {
    if (entityType !== 'issuer') count += ids.size;
  }
  return count;
}

function requirePositive(value: number, field: string): number {
  if (value > 0) return value;
  throw new OcpValidationError(field, `${field} must be a positive number`, {
    code: OcpErrorCodes.OUT_OF_RANGE,
    expectedType: 'positive number',
    receivedValue: value,
  });
}

function requireCount(value: number | undefined, field: string): number {
  if (value === undefined) return 0;
  if (Number.isSafeInteger(value) && value >= 0) return value;
  throw new OcpValidationError(field, `${field} must be a number of operations`, {
    code: OcpErrorCodes.OUT_OF_RANGE,
    expectedType: 'non-negative integer',
    receivedValue: value,
  });
}

/**
 * Compare a write with the size limit of a v34 cap table. The result is an estimate: only the ledger knows the exact
 * size of a write.
 *
 * @example
 * ```typescript
 * const { status, objectsInView } = assessCapTableCapacity(cantonState, { creates: diff.creates.length });
 * if (status !== 'ok') console.warn(`The next write holds ${objectsInView} objects`);
 * ```
 */
export function assessCapTableCapacity(
  state: Pick<CapTableState, 'entities'>,
  change: CapTableChange = {},
  options: CapTableCapacityOptions = {}
): CapTableCapacity {
  const creates = requireCount(change.creates, 'creates');
  const edits = requireCount(change.edits, 'edits');
  const deletes = requireCount(change.deletes, 'deletes');
  const warnAt = requirePositive(options.warnAt ?? V34_WARN_OBJECTS, 'warnAt');
  const maxObjects = requirePositive(options.maxObjects ?? V34_MAX_OBJECTS, 'maxObjects');

  const objectsBefore = countCapTableObjects(state);
  const objectsInView = objectsBefore + creates + edits;
  const estimatedBytes =
    options.averageObjectBytes === undefined
      ? undefined
      : Math.ceil(objectsInView * requirePositive(options.averageObjectBytes, 'averageObjectBytes'));
  const bytes = estimatedBytes ?? 0;

  let status: CapTableCapacity['status'] = 'ok';
  if (objectsInView > maxObjects || bytes > V34_MAX_VIEW_BYTES) status = 'exceeded';
  else if (objectsInView >= warnAt || bytes >= V34_MAX_VIEW_BYTES * WARN_VIEW_FRACTION) status = 'approaching';

  return {
    status,
    objectsBefore,
    objectsAfter: objectsBefore + creates - deletes,
    objectsInView,
    ...(estimatedBytes !== undefined ? { estimatedBytes } : {}),
  };
}

/** Describe a capacity in one sentence, for a log or an error. */
export function describeCapTableCapacity({ status, objectsInView, estimatedBytes }: CapTableCapacity): string {
  const size = `${objectsInView} objects${estimatedBytes === undefined ? '' : `, about ${estimatedBytes} bytes`}`;
  const limits = {
    ok: 'is within the size limit of one ledger transaction',
    approaching: 'is close to the size limit of one ledger transaction',
    exceeded: 'is likely over the size limit of one ledger transaction',
  };
  return `A write of the whole cap table (${size}) ${limits[status]}`;
}

/**
 * Assess a write like {@link assessCapTableCapacity}, and refuse one that is over the limit.
 *
 * The limits are estimates, so this can refuse a write that the ledger would still take. Raise `maxObjects` if so.
 *
 * @throws OcpContractError with classification `cap_table_capacity_exceeded`
 */
export function assertCapTableCapacity(
  state: Pick<CapTableState, 'entities'>,
  change: CapTableChange = {},
  options: CapTableCapacityOptions = {}
): CapTableCapacity {
  const capacity = assessCapTableCapacity(state, change, options);
  if (capacity.status === 'exceeded') {
    throw new OcpContractError(`${describeCapTableCapacity(capacity)}.`, {
      choice: 'UpdateCapTable',
      code: OcpErrorCodes.OUT_OF_RANGE,
      classification: CAP_TABLE_CAPACITY_EXCEEDED,
      context: { ...capacity },
    });
  }
  return capacity;
}

/** Whether the ledger refused a write because its transaction view is over the maximum size. */
export function isMaxViewSizeError(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current instanceof Error; depth += 1) {
    // The client keeps the response body of a failed request as the error's context.
    const { context, cause } = current as Error & { context?: unknown; cause?: unknown };
    if (namesMaxViewSize(current.message) || namesMaxViewSize(context)) return true;
    current = cause;
  }
  return namesMaxViewSize(current);
}

function namesMaxViewSize(value: unknown): boolean {
  let text: string | undefined;
  try {
    text = typeof value === 'string' ? value : JSON.stringify(value);
  } catch {
    // Not a response body
  }
  return text !== undefined && /max_?view_?size_?exceeded/i.test(text);
}
