/**
 * What to look at again in an update that the ledger accepts and OCF allows.
 *
 * None of it stops a write: each may be what the records say. The writer logs them (`RegisterWriter`), and a caller that
 * shows a change to a person before it is written can ask for them.
 */

import type { OcfEntityType } from '../functions/OpenCapTable/capTable/entityTypes';
import type { OcfVestingEvent, OcfVestingStart } from '../types/native';
import type { UpdateOperation } from '../types/register';
import { mostVestedOn } from '../validation/book/vestedByTerms';
import { todayUtc } from './dates';
import { recordsToReviewForSplit } from './lateSplits';
import { DEFAULT_MAX_REQUEST_SIZE } from './limits';
import { findLotsToCorrect } from './lotCorrections';
import { toUnits } from './numeric';
import { createdRecords, resultingSecurities, sharesResults } from './references';
import type { RegisterIndex } from './registerIndex';
import { estimateRequestSize } from './requestSize';
import { splitsDatedIn } from './splits';

/** Something to look at again in an update. */
export interface UpdateWarning {
  /**
   * - `lot_to_correct`: the update leaves a lot behind its records; on a lot the update writes, the ledger refuses that
   * - `split_behind_records`: a split is recorded on or before the date of records of its class
   * - `shared_lot`: a lot that several events result in keeps its quantity when one of them is deleted
   * - `moved_across_split`: a corrected issuance has a date in other units and the quantity it had
   * - `acceleration_past_split`: an acceleration is dated ahead, on or after a split that has yet to come
   * - `snapshot_to_review`: a vesting start or event is corrected or deleted under a vested snapshot that may count it
   * - `snapshot_above_terms`: a vested snapshot is of more than the vesting terms and the records on the lot give
   * - `request_size`: the update is likely above the synchronizer's request size
   */
  kind:
    | 'lot_to_correct'
    | 'split_behind_records'
    | 'shared_lot'
    | 'moved_across_split'
    | 'acceleration_past_split'
    | 'snapshot_to_review'
    | 'snapshot_above_terms'
    | 'request_size';
  /** The operation it is about, by place; `null` for the whole update */
  operationIndex: number | null;
  message: string;
}

/** Options of {@link findUpdateWarnings}. */
export interface UpdateWarningOptions {
  /** The date the update is written on (default: today in UTC) */
  today?: string;
  /** The synchronizer's `maxRequestSize` (default `DEFAULT_MAX_REQUEST_SIZE`) */
  maxRequestSize?: number;
}

const recordKey = (entityType: OcfEntityType, objectId: string): string => `${entityType}:${objectId}`;

type Add = (kind: UpdateWarning['kind'], operationIndex: number | null, message: string) => void;

function checkMovedIssuance(index: RegisterIndex, operation: UpdateOperation, place: number, add: Add): void {
  if (operation.kind !== 'edit' || operation.type !== 'stockIssuance') return;
  const { data } = operation;
  const before = index.record('stockIssuance', data.id)?.data;
  const splits = index.classSplitsOf(data.stock_class_id)?.classSplits.splits ?? [];
  if (before?.stock_class_id !== data.stock_class_id) return;
  const [first, last] = before.date < data.date ? [before.date, data.date] : [data.date, before.date];
  if (splitsDatedIn(splits, first, last).length === 0 || toUnits(before.quantity) !== toUnits(data.quantity)) return;
  add(
    'moved_across_split',
    place,
    `TX_STOCK_ISSUANCE ${data.id} moves from ${before.date} to ${data.date}, across a split of its class, and keeps its quantity of ${data.quantity}: a quantity is in the units of its record's date`
  );
}

function checkSplit(
  index: RegisterIndex,
  operation: UpdateOperation,
  place: number,
  corrected: ReadonlySet<string>,
  add: Add
): void {
  if (operation.kind !== 'create' || operation.type !== 'stockClassSplit') return;
  const { id, date, stock_class_id: stockClassId } = operation.data;
  const behind = recordsToReviewForSplit(index, stockClassId, date).filter(
    ({ entityType, objectId }) => !corrected.has(recordKey(entityType, objectId))
  );
  if (behind.length === 0) return;
  add(
    'split_behind_records',
    place,
    `Split ${id} of ${date} is recorded behind ${behind.length} records of stock class ${stockClassId} dated on or after it, which this update leaves as they are: correct those that state shares or prices from before it (recordsToReviewForSplit)`
  );
}

function checkSharedLots(
  index: RegisterIndex,
  operation: UpdateOperation,
  place: number,
  corrected: ReadonlySet<string>,
  add: Add
): void {
  if (operation.kind !== 'delete' || !sharesResults(operation.type)) return;
  const data: object | null | undefined = index.record(operation.type, operation.objectId)?.data;
  if (data === undefined || data === null) return;
  for (const securityId of resultingSecurities(operation.type, data)) {
    const issuance = index.issuanceOf(securityId);
    if (issuance?.entityType !== 'stockIssuance' || issuance.data === null) continue;
    if (corrected.has(recordKey('stockIssuance', issuance.objectId))) continue;
    add(
      'shared_lot',
      place,
      `Security ${securityId} keeps its ${issuance.data.quantity} shares when ${operation.type} ${operation.objectId}, which results in it, is deleted: correct its issuance in this update if that event's part goes`
    );
  }
}

function checkAcceleration(
  index: RegisterIndex,
  operation: UpdateOperation,
  place: number,
  today: string,
  add: Add
): void {
  if (operation.kind !== 'create' || operation.type !== 'vestingAcceleration') return;
  const { id, date, security_id: securityId } = operation.data;
  const lot = index.lotOf(securityId)?.lot;
  if (lot?.ended !== null || lot.vesting.kind !== 'tranches' || date <= today) return;
  const splits = index.classSplitsOf(lot.stock_class_id)?.classSplits.splits ?? [];
  const [split] = splitsDatedIn(splits, today, date);
  if (split === undefined) return;
  add(
    'acceleration_past_split',
    place,
    `TX_VESTING_ACCELERATION ${id} is dated ${date}, after split ${split.split_id} of ${split.date}, which is still to come: write it once the split has taken effect`
  );
}

/** A vesting start or event, as far as it decides what vests. */
type VestingRecord = OcfVestingStart | OcfVestingEvent;

function checkVestingRecord(
  index: RegisterIndex,
  operation: UpdateOperation,
  place: number,
  restated: ReadonlySet<string>,
  add: Add
): void {
  if (operation.kind !== 'edit' && operation.kind !== 'delete') return;
  if (operation.type !== 'vestingStart' && operation.type !== 'vestingEvent') return;
  const id = operation.kind === 'edit' ? operation.data.id : operation.objectId;
  const before: VestingRecord | null | undefined = index.record(operation.type, id)?.data;
  if (before === null || before === undefined || restated.has(before.security_id)) return;
  if (operation.kind === 'edit') {
    const fields = ['date', 'security_id', 'vesting_condition_id'] as const;
    if (fields.every((field) => operation.data[field] === before[field])) return;
  }
  const lot = index.lotOf(before.security_id)?.lot;
  if (lot?.ended !== null || lot.snapshot === null) return;
  add(
    'snapshot_to_review',
    place,
    `${before.object_type} ${id} changes, but security ${before.security_id} keeps its snapshot of ${lot.snapshot.vested} vested shares as of ${lot.snapshot.as_of}: state it again (vestingSnapshot, or correctLot for fewer) if it counts that record`
  );
}

/** The records that decide what vests of a security, as an update leaves them. */
function vestingRecordsOf(
  index: RegisterIndex,
  operations: readonly UpdateOperation[],
  securityId: string,
  { termsId, stockClassId }: { termsId: string; stockClassId: string }
): object[] {
  const records = new Map<string, object>();
  const put = (type: OcfEntityType, data: object | null): void => {
    if (data !== null) records.set(recordKey(type, (data as { id: string }).id), data);
  };
  for (const record of index.recordsNaming(securityId)) put(record.entityType, record.data);
  put('vestingTerms', index.record('vestingTerms', termsId)?.data ?? null);
  for (const { split_id: splitId } of index.classSplitsOf(stockClassId)?.classSplits.splits ?? []) {
    put('stockClassSplit', index.record('stockClassSplit', splitId)?.data ?? null);
  }
  for (const operation of operations) {
    if (operation.kind === 'delete') records.delete(recordKey(operation.type, operation.objectId));
    else if (operation.kind === 'edit') put(operation.type, operation.data);
    else for (const { entityType: type, data } of createdRecords(operation)) put(type, data);
  }
  return [...records.values()];
}

function checkSnapshot(
  index: RegisterIndex,
  operations: readonly UpdateOperation[],
  operation: UpdateOperation,
  place: number,
  add: Add
): void {
  if (operation.kind !== 'vestingSnapshot') return;
  const { securityId, asOf, vested } = operation;
  const lot = index.lotOf(securityId)?.lot;
  if (lot?.vesting.kind !== 'on_terms') return;
  const records = vestingRecordsOf(index, operations, securityId, {
    termsId: lot.vesting.vesting_terms_id,
    stockClassId: lot.stock_class_id,
  });
  const most = mostVestedOn(records, securityId, asOf);
  if (most === undefined || toUnits(vested) <= toUnits(most)) return;
  add(
    'snapshot_above_terms',
    place,
    `The snapshot of security ${securityId} says that ${vested} shares had vested by ${asOf}, but its vesting terms and the records on it give at most ${most}: record the vesting start or event it counts`
  );
}

/**
 * What to look at again in an update, given the book as it stands before it. An index without record data
 * (`retainPayloads: false`) shows none of it.
 */
export function findUpdateWarnings(
  index: RegisterIndex,
  operations: readonly UpdateOperation[],
  options: UpdateWarningOptions = {}
): UpdateWarning[] {
  if (!index.retainsPayloads) return [];
  const { today = todayUtc(), maxRequestSize = DEFAULT_MAX_REQUEST_SIZE } = options;
  const warnings: UpdateWarning[] = [];
  const add: Add = (kind, operationIndex, message) => {
    warnings.push({ kind, operationIndex, message });
  };
  const corrected = new Set<string>();
  const restated = new Set(
    operations.flatMap((operation) => {
      if (operation.kind === 'vestingSnapshot') return [operation.securityId];
      return operation.kind === 'correctLot' ? [operation.lot.security_id] : [];
    })
  );
  for (const operation of operations) {
    if (operation.kind === 'edit') corrected.add(recordKey(operation.type, operation.data.id));
    if (operation.kind === 'delete') corrected.add(recordKey(operation.type, operation.objectId));
  }
  for (const { securityId, reason, operationIndex } of findLotsToCorrect(index, operations)) {
    add(
      'lot_to_correct',
      operationIndex < operations.length ? operationIndex : null,
      reason === 'splits'
        ? `The lot of security ${securityId} does not reflect its class's splits as they stand, and its next event is refused until it does: add what withLotCorrections gives`
        : `The update changes what vests on security ${securityId} without stating it: add what withLotCorrections gives`
    );
  }
  operations.forEach((operation, place) => {
    checkMovedIssuance(index, operation, place, add);
    checkSplit(index, operation, place, corrected, add);
    checkSharedLots(index, operation, place, corrected, add);
    checkAcceleration(index, operation, place, today, add);
    checkVestingRecord(index, operation, place, restated, add);
    checkSnapshot(index, operations, operation, place, add);
  });
  const size = estimateRequestSize(index, operations);
  if (size > maxRequestSize) {
    const created = operations.flatMap(createdRecords).length;
    add(
      'request_size',
      null,
      `The update is estimated at ${size} bytes, above the request size of ${maxRequestSize}: ${operations.length} operations that write ${created} records. Divide it over the updates of a batch`
    );
  }
  return warnings;
}
