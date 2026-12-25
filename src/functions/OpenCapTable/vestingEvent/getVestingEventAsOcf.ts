import type { LedgerJsonApiClient } from '@fairmint/canton-node-sdk';
import { Fairmint } from '@fairmint/open-captable-protocol-daml-js';
import type { GetByContractIdParams } from '../../../types/common';
import type { OcfVestingEvent } from '../../../types/native';
import { extractGeneratedCreateArgumentData } from '../../../utils/generatedDamlValidation';
import { readSingleContract } from '../shared/singleContractRead';
import { damlVestingEventToNative, type DamlVestingEventData } from './damlToOcf';

export type GetVestingEventAsOcfParams = GetByContractIdParams;

export interface GetVestingEventAsOcfResult {
  vestingEvent: OcfVestingEvent;
  contractId: string;
}

/** @see https://schema.opencaptablecoalition.com/v/1.2.0/objects/transactions/vesting/VestingEvent.schema.json */
export async function getVestingEventAsOcf(
  client: LedgerJsonApiClient,
  params: GetVestingEventAsOcfParams
): Promise<GetVestingEventAsOcfResult> {
  const { createArgument } = await readSingleContract(client, params, {
    operation: 'getVestingEventAsOcf',
    expectedTemplateId: Fairmint.OpenCapTable.OCF.VestingEvent.VestingEvent.templateId,
  });

  const vestingData = extractGeneratedCreateArgumentData(createArgument, 'VestingEvent.createArgument', {
    dataField: 'ocf_data',
  });

  const native = damlVestingEventToNative(
    vestingData as unknown as DamlVestingEventData,
    'VestingEvent.createArgument.ocf_data'
  );
  return {
    vestingEvent: native,
    contractId: params.contractId,
  };
}
