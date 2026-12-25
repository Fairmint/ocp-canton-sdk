import type { LedgerJsonApiClient } from '@fairmint/canton-node-sdk';
import { Fairmint } from '@fairmint/open-captable-protocol-daml-js';
import type { GetByContractIdParams } from '../../../types/common';
import { damlDateToDateString, normalizeNumericString } from '../../../utils/typeConversions';
import { readSingleContract } from '../shared/singleContractRead';

/** @see https://raw.githubusercontent.com/Open-Cap-Table-Coalition/Open-Cap-Format-OCF/main/schema/objects/transactions/cancellation/WarrantCancellation.schema.json */
export interface OcfWarrantCancellationEvent {
  object_type: 'TX_WARRANT_CANCELLATION';
  id: string;
  date: string;
  security_id: string;
  quantity: string;
  balance_security_id?: string;
  reason_text: string;
  comments?: string[];
}

export type GetWarrantCancellationAsOcfParams = GetByContractIdParams;

export interface GetWarrantCancellationAsOcfResult {
  event: OcfWarrantCancellationEvent;
  contractId: string;
}

type WarrantCancellationCreateArgument = Fairmint.OpenCapTable.OCF.WarrantCancellation.WarrantCancellation;

export async function getWarrantCancellationAsOcf(
  client: LedgerJsonApiClient,
  params: GetWarrantCancellationAsOcfParams
): Promise<GetWarrantCancellationAsOcfResult> {
  const { createArgument } = await readSingleContract(client, params, {
    operation: 'getWarrantCancellationAsOcf',
    expectedTemplateId: Fairmint.OpenCapTable.OCF.WarrantCancellation.WarrantCancellation.templateId,
  });
  const contract = createArgument as WarrantCancellationCreateArgument;
  const data = contract.ocf_data;

  // DAML Numeric may arrive as a number at runtime.
  const quantity = data.quantity as string | number;
  const quantityStr = typeof quantity === 'number' ? quantity.toString() : quantity;

  const event: OcfWarrantCancellationEvent = {
    object_type: 'TX_WARRANT_CANCELLATION',
    id: data.id,
    date: damlDateToDateString(data.date, 'warrantCancellation.date'),
    security_id: data.security_id,
    quantity: normalizeNumericString(quantityStr),
    ...(data.balance_security_id ? { balance_security_id: data.balance_security_id } : {}),
    reason_text: data.reason_text,
    ...(Array.isArray(data.comments) && data.comments.length ? { comments: data.comments } : {}),
  };
  return { event, contractId: params.contractId };
}
