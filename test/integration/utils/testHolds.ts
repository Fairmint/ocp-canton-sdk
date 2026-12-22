/**
 * Holds and settlement for integration tests: `CapTable_PlaceHolds`, `CapTable_CancelHolds` and `CapTable_Settle`
 * submitted as the transfer agent, with the contracts they need resolved from the book's key index.
 *
 * Production places a trade's holds and settles it through the trade desk; these helpers call the anchor's choices
 * directly, as the SDK's builders let tooling do.
 */

import type { CancelHoldsParams, PlaceHoldsParams } from '../../../src/functions/OpenCapTable/capTable/holds';
import type { SettleParams } from '../../../src/functions/OpenCapTable/capTable/settle';
import { resolveCancelHoldsInputs, resolvePlaceHoldsInputs, resolveSettleInputs } from '../../../src/register/inputs';
import type { SubmitAndWaitForTransactionResponse } from '../../../src/types/common';
import type { CancelHoldsResult, DeliveredTerms, PlaceHoldResult } from '../../../src/types/register';
import { anchorOf, submitToBook, type TestBook } from './testBook';

type Bound<Params> = Omit<Params, 'capTableContractId' | 'capTableTemplateId' | 'transferAgent' | 'inputs'>;

/** Place one hold per lot under one reference, as the transfer agent. Returns the placed holds, in the lots' order. */
export async function placeHolds(book: TestBook, params: Bound<PlaceHoldsParams>): Promise<PlaceHoldResult[]> {
  const { capTable } = book.ctx.ocp.OpenCapTable;
  const { inputs } = resolvePlaceHoldsInputs(book.index, params.holdType, params.lots);
  const command = capTable.buildPlaceHolds({ ...anchorOf(book), inputs, ...params });
  return capTable.readPlaceHoldsResult(await submitToBook(book, command)).lots;
}

/** Cancel whole holds, current or voided, as the transfer agent. */
export async function cancelHolds(book: TestBook, params: Bound<CancelHoldsParams>): Promise<CancelHoldsResult> {
  const { capTable } = book.ctx.ocp.OpenCapTable;
  const { inputs } = resolveCancelHoldsInputs(book.index, params.holds);
  const command = capTable.buildCancelHolds({ ...anchorOf(book), inputs, ...params });
  return capTable.readCancelHoldsResult(await submitToBook(book, command));
}

/** What a settlement committed: its delivered terms, and the transaction they were read from. */
export interface SettleOutcome {
  terms: DeliveredTerms;
  response: SubmitAndWaitForTransactionResponse;
}

/** Settle a trade, as the transfer agent: draw its lots and cancel the holds it does not draw. */
export async function settle(book: TestBook, params: Bound<SettleParams>): Promise<SettleOutcome> {
  const { capTable } = book.ctx.ocp.OpenCapTable;
  const { inputs } = resolveSettleInputs(book.index, params.buyer, params.lots);
  const response = await submitToBook(book, capTable.buildSettle({ ...anchorOf(book), inputs, ...params }));
  return { terms: capTable.readSettleResult(response), response };
}
