import type { LedgerJsonApiClient } from '@fairmint/canton-node-sdk';
import { Fairmint } from '@fairmint/open-captable-protocol-daml-js';
import type { GetByContractIdParams } from '../../../types/common';
import type { OcfStakeholderStatusChangeEvent } from '../../../types/native';
import { extractGeneratedCreateArgumentData } from '../../../utils/generatedDamlValidation';
import { readSingleContract } from '../shared/singleContractRead';
import { damlStakeholderStatusChangeEventToNative, type DamlStakeholderStatusChangeData } from './damlToOcf';

export type GetStakeholderStatusChangeEventAsOcfParams = GetByContractIdParams;

export interface GetStakeholderStatusChangeEventAsOcfResult {
  event: OcfStakeholderStatusChangeEvent;
  contractId: string;
}

export async function getStakeholderStatusChangeEventAsOcf(
  client: LedgerJsonApiClient,
  params: GetStakeholderStatusChangeEventAsOcfParams
): Promise<GetStakeholderStatusChangeEventAsOcfResult> {
  const { createArgument } = await readSingleContract(client, params, {
    operation: 'getStakeholderStatusChangeEventAsOcf',
    expectedTemplateId: Fairmint.OpenCapTable.OCF.StakeholderStatusChangeEvent.StakeholderStatusChangeEvent.templateId,
  });
  const data = extractGeneratedCreateArgumentData(createArgument, 'StakeholderStatusChangeEvent.createArgument', {
    dataField: 'ocf_data',
  });
  const event = damlStakeholderStatusChangeEventToNative(
    data as unknown as DamlStakeholderStatusChangeData,
    'StakeholderStatusChangeEvent.createArgument.ocf_data'
  );

  return { event, contractId: params.contractId };
}
