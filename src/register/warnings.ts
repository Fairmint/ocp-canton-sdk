/**
 * What to look at again in an update that the ledger accepts and OCF allows.
 *
 * None of it stops a write: each may be what the records say. The writer logs them (`RegisterWriter`), and a caller that
 * shows a change to a person before it is written can ask for them.
 */

import type { UpdateOperation } from '../types/register';
import { reviewClassTotals } from './classTotals';
import { findCorrectionProblems } from './corrections';
import { todayUtc } from './dates';
import { DEFAULT_MAX_REQUEST_SIZE } from './limits';
import { toUnits } from './numeric';
import { createdRecords } from './references';
import type { RegisterIndex } from './registerIndex';
import { estimateRequestSize } from './requestSize';
import { splitsOnOrBefore } from './splits';
import { findVestingDifferences } from './vestingChanges';

/** Something to look at again in an update. */
export interface UpdateWarning {
  /**
   * - `acceleration_left`: an acceleration stays on a lot whose issuance is deleted
   * - `class_total`: the lots a deleted event leaves outstanding are not what its records account for
   * - `shared_lot`: a lot of another class keeps the quantity it had with the part of a deleted event
   * - `moved_across_split`: a corrected issuance has a date in other units and the quantity it had
   * - `same_day_split_order`: a split goes after one of its day that the SDK applies later, by record ID
   * - `acceleration_out_of_order`: an acceleration comes after a later one, and the lot's tranches are not corrected
   * - `vesting_differs`: a corrected or restated lot has other vesting than its records give
   * - `acceleration_past_split`: an acceleration is dated ahead, on or after a split that has yet to come
   * - `request_size`: the update is likely above the synchronizer's request size
   */
  kind:
    | 'acceleration_left'
    | 'class_total'
    | 'shared_lot'
    | 'moved_across_split'
    | 'same_day_split_order'
    | 'acceleration_out_of_order'
    | 'vesting_differs'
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

type Add = (kind: UpdateWarning['kind'], operationIndex: number | null, message: string) => void;

function checkMovedIssuance(index: RegisterIndex, operation: UpdateOperation, place: number, add: Add): void {
  if (operation.kind !== 'edit' || operation.type !== 'stockIssuance') return;
  const { data } = operation;
  const before = index.record('stockIssuance', data.id)?.data;
  const splits = index.epochOf(data.stock_class_id)?.epoch.splits;
  if (
    before === undefined ||
    before === null ||
    splits === undefined ||
    before.stock_class_id !== data.stock_class_id
  ) {
    return;
  }
  if (splitsOnOrBefore(splits, before.date) === splitsOnOrBefore(splits, data.date)) return;
  if (toUnits(before.quantity) !== toUnits(data.quantity)) return;
  add(
    'moved_across_split',
    place,
    `TX_STOCK_ISSUANCE ${data.id} moves from ${before.date} to ${data.date}, across a split of its class, and keeps its quantity of ${data.quantity}: a quantity is in the units of its record's date`
  );
}

function checkSplitOrder(index: RegisterIndex, operation: UpdateOperation, place: number, add: Add): void {
  if (operation.kind !== 'record' || operation.type !== 'stockClassSplit') return;
  const { id, date, stock_class_id: stockClassId } = operation.data;
  const later = index.epochOf(stockClassId)?.epoch.splits.find((split) => split.date === date && split.split_id > id);
  if (later === undefined) return;
  add(
    'same_day_split_order',
    place,
    `Split ${id} goes after split ${later.split_id} of the same day, while validateOcfBook and planBook apply the splits of a day by record ID: rounding can differ unless both ratios are whole`
  );
}

function checkAcceleration(
  index: RegisterIndex,
  operation: UpdateOperation,
  place: number,
  today: string,
  add: Add
): void {
  if (operation.kind !== 'record' || operation.type !== 'vestingAcceleration') return;
  const { id, date, security_id: securityId } = operation.data;
  const state = index.stateOf(securityId)?.state;
  if (state === undefined || date <= today) return;
  const split = index
    .epochOf(state.stock_class_id)
    ?.epoch.splits.find((candidate) => candidate.date > today && candidate.date <= date);
  if (split === undefined) return;
  add(
    'acceleration_past_split',
    place,
    `TX_VESTING_ACCELERATION ${id} is dated ${date}, after split ${split.split_id} of ${split.date}, which is still to come: write it once the split has taken effect`
  );
}

function checkVesting(index: RegisterIndex, operations: readonly UpdateOperation[], today: string, add: Add): void {
  for (const { cause, securityId, operationIndex, isOnTerms } of findVestingDifferences(index, operations, today)) {
    if (cause === 'late') {
      add(
        'acceleration_out_of_order',
        operationIndex,
        `An acceleration of security ${securityId} comes after a later acceleration or split, and would leave its tranches different from those in date order: write what accelerationOperations returns for all of the update's accelerations together`
      );
    } else if (isOnTerms) {
      add(
        'vesting_differs',
        operationIndex,
        `Security ${securityId} is on vesting terms, and its snapshot or the shares accelerated since it may count an acceleration that this update corrects: state both again (restateLotAfter), or apply the TA's next snapshot`
      );
    } else {
      add(
        'vesting_differs',
        operationIndex,
        `The update leaves security ${securityId} with other vesting than its issuance and accelerations give, and the register does not compare them: set the state that restateLotAfter returns, or check the one that is set`
      );
    }
  }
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
  for (const { kind, severity, operationIndex, message } of findCorrectionProblems(index, operations)) {
    if (severity === 'warning' && kind === 'acceleration_left') add(kind, operationIndex, message);
  }
  const { changes, uncorrected } = reviewClassTotals(index, operations);
  for (const { stockClassId, expected, actual } of changes) {
    add(
      'class_total',
      null,
      `Stock class ${stockClassId} would have ${actual} shares outstanding after the correction, and its records account for ${expected}: compare it with the corrected records (compareClassTotals)`
    );
  }
  for (const { securityId, stockClassId, quantity, operationIndex } of uncorrected) {
    add(
      'shared_lot',
      operationIndex,
      `Security ${securityId} of stock class ${stockClassId} stays with the ${quantity} shares it had, and the deleted event had a part in them: correct its quantity in this update if the part goes, and compare the class with the corrected records (compareClassTotals)`
    );
  }
  operations.forEach((operation, place) => {
    checkMovedIssuance(index, operation, place, add);
    checkSplitOrder(index, operation, place, add);
    checkAcceleration(index, operation, place, today, add);
  });
  checkVesting(index, operations, today, add);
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
