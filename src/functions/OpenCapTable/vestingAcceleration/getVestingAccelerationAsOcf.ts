import type { LedgerJsonApiClient } from '@fairmint/canton-node-sdk';
import { Fairmint } from '@fairmint/open-captable-protocol-daml-js';
import type { GetByContractIdParams } from '../../../types/common';
import type { OcfVestingAcceleration } from '../../../types/native';
import { extractGeneratedCreateArgumentData } from '../../../utils/generatedDamlValidation';
import { readSingleContract } from '../shared/singleContractRead';
import { damlVestingAccelerationToNative, type DamlVestingAccelerationData } from './damlToOcf';

export type GetVestingAccelerationAsOcfParams = GetByContractIdParams;

export interface GetVestingAccelerationAsOcfResult {
  vestingAcceleration: OcfVestingAcceleration;
  contractId: string;
}

/** @see https://schema.opencaptablecoalition.com/v/1.2.0/objects/transactions/vesting/VestingAcceleration.schema.json */
export async function getVestingAccelerationAsOcf(
  client: LedgerJsonApiClient,
  params: GetVestingAccelerationAsOcfParams
): Promise<GetVestingAccelerationAsOcfResult> {
  const { createArgument } = await readSingleContract(client, params, {
    operation: 'getVestingAccelerationAsOcf',
    expectedTemplateId: Fairmint.OpenCapTable.OCF.VestingAcceleration.VestingAcceleration.templateId,
  });

  const accelerationData = extractGeneratedCreateArgumentData(createArgument, 'VestingAcceleration.createArgument', {
    dataField: 'ocf_data',
  });

  const native = damlVestingAccelerationToNative(
    accelerationData as unknown as DamlVestingAccelerationData,
    'VestingAcceleration.createArgument.ocf_data'
  );
  return {
    vestingAcceleration: native,
    contractId: params.contractId,
  };
}
