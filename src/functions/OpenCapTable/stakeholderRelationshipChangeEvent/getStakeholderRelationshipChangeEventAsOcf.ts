import type { LedgerJsonApiClient } from '@fairmint/canton-node-sdk';
import { Fairmint } from '@fairmint/open-captable-protocol-daml-js';
import type { GetByContractIdParams } from '../../../types/common';
import type { OcfStakeholderRelationshipChangeEvent } from '../../../types/native';
import {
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
  rejectUnknownGeneratedFields(sourceContract, argumentPath, ['context', 'event_data']);
  const contextPath = `${argumentPath}.context`;
  const context = requireGeneratedRecord(sourceContract.context, contextPath);
  rejectUnknownGeneratedFields(context, contextPath, ['issuer', 'system_operator']);
  requireGeneratedString(context.issuer, `${contextPath}.issuer`);
  requireGeneratedString(context.system_operator, `${contextPath}.system_operator`);
  requireGeneratedRecord(sourceContract.event_data, `${argumentPath}.event_data`);

  const event: OcfStakeholderRelationshipChangeEvent = damlStakeholderRelationshipChangeEventToNative(
    sourceContract.event_data as DamlStakeholderRelationshipChangeData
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
