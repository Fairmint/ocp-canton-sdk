import type { LedgerJsonApiClient } from '@fairmint/canton-node-sdk';
import { Fairmint } from '@fairmint/open-captable-protocol-daml-js';
import type { GetByContractIdParams } from '../../../types/common';
import type { OcfStakeholderRelationshipChangeEvent } from '../../../types/native';
import {
  GENERATED_CONTEXT_FIELDS,
  assertSafeGeneratedDamlJson,
  decodeGeneratedDaml,
  rejectUnknownGeneratedFields,
  requireGeneratedRecord,
  requireGeneratedString,
} from '../../../utils/generatedDamlValidation';
import { readSingleContract } from '../shared/singleContractRead';
import {
  damlStakeholderRelationshipChangeEventToNative,
  type DamlStakeholderRelationshipChangeData,
} from './damlToOcf';

export type GetStakeholderRelationshipChangeEventAsOcfParams = GetByContractIdParams;

export interface GetStakeholderRelationshipChangeEventAsOcfResult {
  event: OcfStakeholderRelationshipChangeEvent;
  contractId: string;
}

export async function getStakeholderRelationshipChangeEventAsOcf(
  client: LedgerJsonApiClient,
  params: GetStakeholderRelationshipChangeEventAsOcfParams
): Promise<GetStakeholderRelationshipChangeEventAsOcfResult> {
  const { createArgument } = await readSingleContract(client, params, {
    operation: 'getStakeholderRelationshipChangeEventAsOcf',
    expectedTemplateId:
      Fairmint.OpenCapTable.OCF.StakeholderRelationshipChangeEvent.StakeholderRelationshipChangeEvent.templateId,
  });
  const argumentPath = 'StakeholderRelationshipChangeEvent.createArgument';
  assertSafeGeneratedDamlJson(createArgument, argumentPath);
  const sourceContract = requireGeneratedRecord(createArgument, argumentPath);
  rejectUnknownGeneratedFields(sourceContract, argumentPath, ['context', 'ocf_data']);
  const contextPath = `${argumentPath}.context`;
  const context = requireGeneratedRecord(sourceContract.context, contextPath);
  rejectUnknownGeneratedFields(context, contextPath, GENERATED_CONTEXT_FIELDS);
  for (const field of GENERATED_CONTEXT_FIELDS) {
    requireGeneratedString(context[field], `${contextPath}.${field}`);
  }
  requireGeneratedRecord(sourceContract.ocf_data, `${argumentPath}.ocf_data`);

  const event: OcfStakeholderRelationshipChangeEvent = damlStakeholderRelationshipChangeEventToNative(
    sourceContract.ocf_data as DamlStakeholderRelationshipChangeData
  );
  decodeGeneratedDaml(
    createArgument,
    {
      decode: (value) =>
        Fairmint.OpenCapTable.OCF.StakeholderRelationshipChangeEvent.StakeholderRelationshipChangeEvent.decoder.runWithException(
          value
        ),
      encode: (value) =>
        Fairmint.OpenCapTable.OCF.StakeholderRelationshipChangeEvent.StakeholderRelationshipChangeEvent.encode(value),
    },
    argumentPath
  );

  return { event, contractId: params.contractId };
}
