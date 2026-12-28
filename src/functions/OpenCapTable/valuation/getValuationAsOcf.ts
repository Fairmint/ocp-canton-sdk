import type { LedgerJsonApiClient } from '@fairmint/canton-node-sdk';
import { Fairmint } from '@fairmint/open-captable-protocol-daml-js';
import { OcpErrorCodes, OcpParseError } from '../../../errors';
import type { GetByContractIdParams } from '../../../types/common';
import type { OcfValuation } from '../../../types/native';
import { readSingleContract } from '../shared/singleContractRead';
import { damlValuationToNative, type DamlValuationData } from './damlToOcf';

export interface GetValuationAsOcfParams extends GetByContractIdParams {}

export interface GetValuationAsOcfResult {
  valuation: OcfValuation;
  contractId: string;
}

/** @see https://schema.opencaptablecoalition.com/v/1.2.0/objects/Valuation.schema.json */
export async function getValuationAsOcf(
  client: LedgerJsonApiClient,
  params: GetValuationAsOcfParams
): Promise<GetValuationAsOcfResult> {
  const { createArgument } = await readSingleContract(client, params, {
    operation: 'getValuationAsOcf',
    expectedTemplateId: Fairmint.OpenCapTable.OCF.Valuation.Valuation.templateId,
  });

  function hasValuationData(arg: unknown): arg is { ocf_data: DamlValuationData } {
    const record = arg as Record<string, unknown>;
    return typeof arg === 'object' && arg !== null && 'ocf_data' in record && typeof record.ocf_data === 'object';
  }

  if (!hasValuationData(createArgument)) {
    throw new OcpParseError('Unexpected createArgument shape for Valuation', {
      source: 'Valuation.createArgument',
      code: OcpErrorCodes.SCHEMA_MISMATCH,
    });
  }

  const native = damlValuationToNative(createArgument.ocf_data);
  return {
    valuation: native,
    contractId: params.contractId,
  };
}
