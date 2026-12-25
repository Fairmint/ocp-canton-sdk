import type { LedgerJsonApiClient } from '@fairmint/canton-node-sdk';
import { Fairmint } from '@fairmint/open-captable-protocol-daml-js';
import type { GetByContractIdParams } from '../../../types/common';
import type { OcfStockTransfer } from '../../../types/native';
import { damlDateToDateString, normalizeNumericString } from '../../../utils/typeConversions';
import { readSingleContract } from '../shared/singleContractRead';

/** @see https://raw.githubusercontent.com/Open-Cap-Table-Coalition/Open-Cap-Format-OCF/main/schema/objects/transactions/transfer/StockTransfer.schema.json */
export interface OcfStockTransferEvent extends Omit<OcfStockTransfer, 'quantity'> {
  object_type: 'TX_STOCK_TRANSFER';
  quantity: string;
}

export type GetStockTransferAsOcfParams = GetByContractIdParams;

export interface GetStockTransferAsOcfResult {
  event: OcfStockTransferEvent;
  contractId: string;
}

type StockTransferCreateArgument = Fairmint.OpenCapTable.OCF.StockTransfer.StockTransfer;

export async function getStockTransferAsOcf(
  client: LedgerJsonApiClient,
  params: GetStockTransferAsOcfParams
): Promise<GetStockTransferAsOcfResult> {
  const { createArgument } = await readSingleContract(client, params, {
    operation: 'getStockTransferAsOcf',
    expectedTemplateId: Fairmint.OpenCapTable.OCF.StockTransfer.StockTransfer.templateId,
  });
  const contract = createArgument as StockTransferCreateArgument;
  const data = contract.ocf_data;

  // DAML Numeric may arrive as a number at runtime.
  const quantity = data.quantity as string | number;
  const quantityStr = typeof quantity === 'number' ? quantity.toString() : quantity;

  const event: OcfStockTransferEvent = {
    object_type: 'TX_STOCK_TRANSFER',
    id: data.id,
    date: damlDateToDateString(data.date, 'stockTransfer.date'),
    security_id: data.security_id,
    quantity: normalizeNumericString(quantityStr),
    resulting_security_ids: data.resulting_security_ids,
    ...(data.balance_security_id ? { balance_security_id: data.balance_security_id } : {}),
    ...(typeof data.consideration_text === 'string' ? { consideration_text: data.consideration_text } : {}),
    ...(Array.isArray(data.comments) && data.comments.length ? { comments: data.comments } : {}),
  };
  return { event, contractId: params.contractId };
}
