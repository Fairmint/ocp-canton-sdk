import type { LedgerJsonApiClient } from '@fairmint/canton-node-sdk';
import { Fairmint } from '@fairmint/open-captable-protocol-daml-js';
import { OcpErrorCodes, OcpParseError } from '../../../errors';
import type { OcfStockAcceptance } from '../../../types';
import type { GetByContractIdParams } from '../../../types/common';
import { damlDateToDateString } from '../../../utils/typeConversions';
import { readSingleContract } from '../shared/singleContractRead';

export interface OcfStockAcceptanceEvent extends OcfStockAcceptance {
  object_type: 'TX_STOCK_ACCEPTANCE';
}

export type GetStockAcceptanceAsOcfParams = GetByContractIdParams;

export interface GetStockAcceptanceAsOcfResult {
  event: OcfStockAcceptanceEvent;
  contractId: string;
}

interface StockAcceptanceCreateArgument {
  ocf_data: {
    id: string;
    date: string;
    security_id: string;
    comments: string[];
  };
}

function hasStockAcceptanceData(arg: unknown): arg is StockAcceptanceCreateArgument {
  const record = arg as { ocf_data?: unknown };
  return typeof record.ocf_data === 'object' && record.ocf_data !== null;
}

export async function getStockAcceptanceAsOcf(
  client: LedgerJsonApiClient,
  params: GetStockAcceptanceAsOcfParams
): Promise<GetStockAcceptanceAsOcfResult> {
  const { createArgument } = await readSingleContract(client, params, {
    operation: 'getStockAcceptanceAsOcf',
    expectedTemplateId: Fairmint.OpenCapTable.OCF.StockAcceptance.StockAcceptance.templateId,
  });
  if (!hasStockAcceptanceData(createArgument)) {
    throw new OcpParseError('StockAcceptance data not found in contract create argument', {
      source: 'StockAcceptance.createArgument',
      code: OcpErrorCodes.SCHEMA_MISMATCH,
    });
  }

  const contract = createArgument;
  const data = contract.ocf_data;

  const event: OcfStockAcceptanceEvent = {
    object_type: 'TX_STOCK_ACCEPTANCE',
    id: data.id,
    date: damlDateToDateString(data.date, 'stockAcceptance.date'),
    security_id: data.security_id,
    ...(Array.isArray(data.comments) && data.comments.length ? { comments: data.comments } : {}),
  };

  return { event, contractId: params.contractId };
}
