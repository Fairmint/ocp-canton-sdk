/**
 * What to look at again in an update that the ledger accepts and OCF allows.
 *
 * None of it stops a write: each may be what the records say. The writer logs them (`RegisterWriter`), and a caller that
 * shows a change to a person before it is written can ask for them.
 */

import type { OcfEntityType } from '../functions/OpenCapTable/capTable/entityTypes';
import type { UpdateOperation } from '../types/register';
import { todayUtc } from './dates';
import { recordsToReviewForSplit } from './lateSplits';
import { DEFAULT_MAX_REQUEST_SIZE } from './limits';
import { findLotsToCorrect } from './lotCorrections';
import { toUnits } from './numeric';
import { createdRecords, namesAnyInstrument, resultingSecurities } from './references';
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
   * - `request_size`: the update is likely above the synchronizer's request size
   */
  kind:
    | 'lot_to_correct'
    | 'split_behind_records'
    | 'shared_lot'
    | 'moved_across_split'
    | 'acceleration_past_split'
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
  if (operation.kind !== 'delete' || !namesAnyInstrument(operation.type)) return;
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
