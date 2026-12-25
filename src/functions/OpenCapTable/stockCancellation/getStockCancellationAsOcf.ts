import type { LedgerJsonApiClient } from '@fairmint/canton-node-sdk';
import { Fairmint } from '@fairmint/open-captable-protocol-daml-js';
import type { GetByContractIdParams } from '../../../types/common';
import { damlDateToDateString, normalizeNumericString } from '../../../utils/typeConversions';
import { readSingleContract } from '../shared/singleContractRead';

export interface OcfStockCancellationEvent {
  object_type: 'TX_STOCK_CANCELLATION';
  id: string;
  date: string;
  security_id: string;
  quantity: string;
  balance_security_id?: string;
  reason_text: string;
  comments?: string[];
}

export type GetStockCancellationAsOcfParams = GetByContractIdParams;
export interface GetStockCancellationAsOcfResult {
  event: OcfStockCancellationEvent;
  contractId: string;
}

type StockCancellationCreateArgument = Fairmint.OpenCapTable.OCF.StockCancellation.StockCancellation;

export async function getStockCancellationAsOcf(
  client: LedgerJsonApiClient,
  params: GetStockCancellationAsOcfParams
): Promise<GetStockCancellationAsOcfResult> {
  const { createArgument } = await readSingleContract(client, params, {
    operation: 'getStockCancellationAsOcf',
    expectedTemplateId: Fairmint.OpenCapTable.OCF.StockCancellation.StockCancellation.templateId,
  });
  const contract = createArgument as StockCancellationCreateArgument;
  const data = contract.ocf_data;

  // DAML Numeric may arrive as a number at runtime.
  const quantity = data.quantity as string | number;
  const quantityStr = typeof quantity === 'number' ? quantity.toString() : quantity;

  const event: OcfStockCancellationEvent = {
    object_type: 'TX_STOCK_CANCELLATION',
    id: data.id,
    date: damlDateToDateString(data.date, 'stockCancellation.date'),
    security_id: data.security_id,
    quantity: normalizeNumericString(quantityStr),
    ...(data.balance_security_id ? { balance_security_id: data.balance_security_id } : {}),
    reason_text: data.reason_text,
    ...(Array.isArray(data.comments) && data.comments.length ? { comments: data.comments } : {}),
  };
  return { event, contractId: params.contractId };
}
