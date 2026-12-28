import type { LedgerJsonApiClient } from '@fairmint/canton-node-sdk';
import { Fairmint } from '@fairmint/open-captable-protocol-daml-js';
import type { GetByContractIdParams } from '../../../types/common';
import { damlDateToDateString, normalizeNumericString } from '../../../utils/typeConversions';
import { readSingleContract } from '../shared/singleContractRead';

/** @see https://raw.githubusercontent.com/Open-Cap-Table-Coalition/Open-Cap-Format-OCF/main/schema/objects/transactions/cancellation/EquityCompensationCancellation.schema.json */
export interface OcfEquityCompensationCancellationEvent {
  object_type: 'TX_EQUITY_COMPENSATION_CANCELLATION';
  id: string;
  date: string;
  security_id: string;
  quantity: string;
  balance_security_id?: string;
  reason_text: string;
  comments?: string[];
}

export type GetEquityCompensationCancellationAsOcfParams = GetByContractIdParams;

export interface GetEquityCompensationCancellationAsOcfResult {
  event: OcfEquityCompensationCancellationEvent;
  contractId: string;
}

type EquityCompensationCancellationCreateArgument =
  Fairmint.OpenCapTable.OCF.EquityCompensationCancellation.EquityCompensationCancellation;

export async function getEquityCompensationCancellationAsOcf(
  client: LedgerJsonApiClient,
  params: GetEquityCompensationCancellationAsOcfParams
): Promise<GetEquityCompensationCancellationAsOcfResult> {
  const { createArgument } = await readSingleContract(client, params, {
    operation: 'getEquityCompensationCancellationAsOcf',
    expectedTemplateId:
      Fairmint.OpenCapTable.OCF.EquityCompensationCancellation.EquityCompensationCancellation.templateId,
  });
  const contract = createArgument as EquityCompensationCancellationCreateArgument;
  const data = contract.ocf_data;

  // DAML Numeric may arrive as a number at runtime.
  const quantity = data.quantity as string | number;
  const quantityStr = typeof quantity === 'number' ? quantity.toString() : quantity;

  const event: OcfEquityCompensationCancellationEvent = {
    object_type: 'TX_EQUITY_COMPENSATION_CANCELLATION',
    id: data.id,
    date: damlDateToDateString(data.date, 'equityCompensationCancellation.date'),
    security_id: data.security_id,
    quantity: normalizeNumericString(quantityStr),
    ...(data.balance_security_id ? { balance_security_id: data.balance_security_id } : {}),
    reason_text: data.reason_text,
    ...(Array.isArray(data.comments) && data.comments.length ? { comments: data.comments } : {}),
  };
  return { event, contractId: params.contractId };
}
