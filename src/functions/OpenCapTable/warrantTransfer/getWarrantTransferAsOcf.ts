import type { LedgerJsonApiClient } from '@fairmint/canton-node-sdk';
import { Fairmint } from '@fairmint/open-captable-protocol-daml-js';
import type { GetByContractIdParams } from '../../../types/common';
import type { OcfWarrantTransfer } from '../../../types/native';
import { damlDateToDateString, normalizeNumericString } from '../../../utils/typeConversions';
import { readSingleContract } from '../shared/singleContractRead';

/** @see https://raw.githubusercontent.com/Open-Cap-Table-Coalition/Open-Cap-Format-OCF/main/schema/objects/transactions/transfer/WarrantTransfer.schema.json */
export interface OcfWarrantTransferEvent extends Omit<OcfWarrantTransfer, 'quantity'> {
  object_type: 'TX_WARRANT_TRANSFER';
  quantity: string;
}

export type GetWarrantTransferAsOcfParams = GetByContractIdParams;

export interface GetWarrantTransferAsOcfResult {
  event: OcfWarrantTransferEvent;
  contractId: string;
}

type WarrantTransferCreateArgument = Fairmint.OpenCapTable.OCF.WarrantTransfer.WarrantTransfer;

export async function getWarrantTransferAsOcf(
  client: LedgerJsonApiClient,
  params: GetWarrantTransferAsOcfParams
): Promise<GetWarrantTransferAsOcfResult> {
  const { createArgument } = await readSingleContract(client, params, {
    operation: 'getWarrantTransferAsOcf',
    expectedTemplateId: Fairmint.OpenCapTable.OCF.WarrantTransfer.WarrantTransfer.templateId,
  });
  const contract = createArgument as WarrantTransferCreateArgument;
  const data = contract.ocf_data;

  // DAML Numeric may arrive as a number at runtime.
  const quantity = data.quantity as string | number;
  const quantityStr = typeof quantity === 'number' ? quantity.toString() : quantity;

  const event: OcfWarrantTransferEvent = {
    object_type: 'TX_WARRANT_TRANSFER',
    id: data.id,
    date: damlDateToDateString(data.date, 'warrantTransfer.date'),
    security_id: data.security_id,
    quantity: normalizeNumericString(quantityStr),
    resulting_security_ids: data.resulting_security_ids,
    ...(data.balance_security_id ? { balance_security_id: data.balance_security_id } : {}),
    ...(typeof data.consideration_text === 'string' ? { consideration_text: data.consideration_text } : {}),
    ...(Array.isArray(data.comments) && data.comments.length ? { comments: data.comments } : {}),
  };
  return { event, contractId: params.contractId };
}
