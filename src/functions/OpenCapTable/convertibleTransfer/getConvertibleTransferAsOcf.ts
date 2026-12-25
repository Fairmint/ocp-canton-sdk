import type { LedgerJsonApiClient } from '@fairmint/canton-node-sdk';
import { Fairmint } from '@fairmint/open-captable-protocol-daml-js';
import type { GetByContractIdParams } from '../../../types/common';
import type { OcfConvertibleTransfer } from '../../../types/native';
import { damlDateToDateString, normalizeNumericString } from '../../../utils/typeConversions';
import { readSingleContract } from '../shared/singleContractRead';

/** @see https://raw.githubusercontent.com/Open-Cap-Table-Coalition/Open-Cap-Format-OCF/main/schema/objects/transactions/transfer/ConvertibleTransfer.schema.json */
export interface OcfConvertibleTransferEvent extends Omit<OcfConvertibleTransfer, 'amount'> {
  object_type: 'TX_CONVERTIBLE_TRANSFER';
  amount: { amount: string; currency: string };
}

export type GetConvertibleTransferAsOcfParams = GetByContractIdParams;

export interface GetConvertibleTransferAsOcfResult {
  event: OcfConvertibleTransferEvent;
  contractId: string;
}

type ConvertibleTransferCreateArgument = Fairmint.OpenCapTable.OCF.ConvertibleTransfer.ConvertibleTransfer;

export async function getConvertibleTransferAsOcf(
  client: LedgerJsonApiClient,
  params: GetConvertibleTransferAsOcfParams
): Promise<GetConvertibleTransferAsOcfResult> {
  const { createArgument } = await readSingleContract(client, params, {
    operation: 'getConvertibleTransferAsOcf',
    expectedTemplateId: Fairmint.OpenCapTable.OCF.ConvertibleTransfer.ConvertibleTransfer.templateId,
  });
  const contract = createArgument as ConvertibleTransferCreateArgument;
  const data = contract.ocf_data;

  // DAML Numeric may arrive as a number at runtime.
  const amountValue = data.amount.amount as string | number;
  const amountStr = typeof amountValue === 'number' ? amountValue.toString() : amountValue;

  const event: OcfConvertibleTransferEvent = {
    object_type: 'TX_CONVERTIBLE_TRANSFER',
    id: data.id,
    date: damlDateToDateString(data.date, 'convertibleTransfer.date'),
    security_id: data.security_id,
    amount: {
      amount: normalizeNumericString(amountStr),
      currency: data.amount.currency,
    },
    resulting_security_ids: data.resulting_security_ids,
    ...(data.balance_security_id ? { balance_security_id: data.balance_security_id } : {}),
    ...(typeof data.consideration_text === 'string' ? { consideration_text: data.consideration_text } : {}),
    ...(Array.isArray(data.comments) && data.comments.length ? { comments: data.comments } : {}),
  };
  return { event, contractId: params.contractId };
}
