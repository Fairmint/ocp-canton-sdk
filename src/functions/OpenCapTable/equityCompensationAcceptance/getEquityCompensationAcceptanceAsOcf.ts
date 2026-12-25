import type { LedgerJsonApiClient } from '@fairmint/canton-node-sdk';
import { Fairmint } from '@fairmint/open-captable-protocol-daml-js';
import { OcpErrorCodes, OcpParseError } from '../../../errors';
import type { OcfEquityCompensationAcceptance } from '../../../types';
import type { GetByContractIdParams } from '../../../types/common';
import { damlDateToDateString } from '../../../utils/typeConversions';
import { readSingleContract } from '../shared/singleContractRead';

export interface OcfEquityCompensationAcceptanceEvent extends OcfEquityCompensationAcceptance {
  object_type: 'TX_EQUITY_COMPENSATION_ACCEPTANCE';
}

export type GetEquityCompensationAcceptanceAsOcfParams = GetByContractIdParams;

export interface GetEquityCompensationAcceptanceAsOcfResult {
  event: OcfEquityCompensationAcceptanceEvent;
  contractId: string;
}

interface EquityCompensationAcceptanceCreateArgument {
  ocf_data: {
    id: string;
    date: string;
    security_id: string;
    comments: string[];
  };
}

function hasEquityCompensationAcceptanceData(arg: unknown): arg is EquityCompensationAcceptanceCreateArgument {
  const record = arg as { ocf_data?: unknown };
  return typeof record.ocf_data === 'object' && record.ocf_data !== null;
}

export async function getEquityCompensationAcceptanceAsOcf(
  client: LedgerJsonApiClient,
  params: GetEquityCompensationAcceptanceAsOcfParams
): Promise<GetEquityCompensationAcceptanceAsOcfResult> {
  const { createArgument } = await readSingleContract(client, params, {
    operation: 'getEquityCompensationAcceptanceAsOcf',
    expectedTemplateId: Fairmint.OpenCapTable.OCF.EquityCompensationAcceptance.EquityCompensationAcceptance.templateId,
  });
  if (!hasEquityCompensationAcceptanceData(createArgument)) {
    throw new OcpParseError('EquityCompensationAcceptance data not found in contract create argument', {
      source: 'EquityCompensationAcceptance.createArgument',
      code: OcpErrorCodes.SCHEMA_MISMATCH,
    });
  }

  const contract = createArgument;
  const data = contract.ocf_data;

  const event: OcfEquityCompensationAcceptanceEvent = {
    object_type: 'TX_EQUITY_COMPENSATION_ACCEPTANCE',
    id: data.id,
    date: damlDateToDateString(data.date, 'equityCompensationAcceptance.date'),
    security_id: data.security_id,
    ...(Array.isArray(data.comments) && data.comments.length ? { comments: data.comments } : {}),
  };

  return { event, contractId: params.contractId };
}
