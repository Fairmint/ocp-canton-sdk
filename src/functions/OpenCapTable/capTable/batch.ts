/**
 * `CapTable_BeginBatch` and `CapTable_EndBatch`: the brackets of a change too large for one transaction. Beginning a
 * batch consumes the anchor, so writes in flight fail, and recreates it batching; until the batch ends, the only write
 * is a `CapTable_Update` that names it. Readers read the book as of the batching anchor's creation, so the batch's
 * updates become visible together when it ends.
 *
 * An open batch is abandoned by restoring the book in more of its updates and ending it, or by tearing the book down.
 */

import { OCP_TEMPLATES } from '@fairmint/open-captable-protocol-daml-js';
import type { SubmitAndWaitForTransactionResponse } from '../../../types/common';
import type { CapTableCommand } from '../../../types/register';
import { requireExerciseResult } from '../shared/exerciseResult';
import { anchorCommand, requireText, type CapTableAnchorRef } from './anchorCommand';
import { decodeContractIdResult } from './results';

const BEGIN_BATCH_CHOICE = 'CapTable_BeginBatch';
const END_BATCH_CHOICE = 'CapTable_EndBatch';

/** Parameters of `CapTable_BeginBatch` and `CapTable_EndBatch`. */
export interface BatchParams extends CapTableAnchorRef {
  /** The transfer agent: the choices' controller */
  transferAgent: string;
  /** The writer's name for the batch, which each of its updates carries */
  batchId: string;
}

function batchCommand(params: BatchParams, choice: string): CapTableCommand {
  return anchorCommand(
    params,
    choice,
    { batch_id: requireText(params.batchId, 'batchId') },
    requireText(params.transferAgent, 'transferAgent')
  );
}

function readAnchor(
  response: SubmitAndWaitForTransactionResponse,
  choice: string,
  options: { capTableContractId?: string }
): string {
  return decodeContractIdResult(
    requireExerciseResult(response, {
      templateId: OCP_TEMPLATES.capTable,
      choice,
      ...(options.capTableContractId !== undefined ? { contractId: options.capTableContractId } : {}),
    }),
    `${choice}.exerciseResult`
  );
}

/** Build `CapTable_BeginBatch`, submitted as the transfer agent on an active anchor. */
export function buildBeginBatchCommand(params: BatchParams): CapTableCommand {
  return batchCommand(params, BEGIN_BATCH_CHOICE);
}

/** Build `CapTable_EndBatch`, submitted as the transfer agent on the anchor with this batch open. */
export function buildEndBatchCommand(params: BatchParams): CapTableCommand {
  return batchCommand(params, END_BATCH_CHOICE);
}

/**
 * The batching anchor `CapTable_BeginBatch` created, from the submission's ledger-effects transaction.
 *
 * @throws OcpContractError (`RESULT_NOT_FOUND`) when the transaction carries no such result
 */
export function readBeginBatchResult(
  response: SubmitAndWaitForTransactionResponse,
  options: { capTableContractId?: string } = {}
): string {
  return readAnchor(response, BEGIN_BATCH_CHOICE, options);
}

/**
 * The active anchor `CapTable_EndBatch` created, from the submission's ledger-effects transaction.
 *
 * @throws OcpContractError (`RESULT_NOT_FOUND`) when the transaction carries no such result
 */
export function readEndBatchResult(
  response: SubmitAndWaitForTransactionResponse,
  options: { capTableContractId?: string } = {}
): string {
  return readAnchor(response, END_BATCH_CHOICE, options);
}
