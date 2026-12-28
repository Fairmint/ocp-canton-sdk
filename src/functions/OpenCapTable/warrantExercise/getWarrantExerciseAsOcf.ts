import type { LedgerJsonApiClient } from '@fairmint/canton-node-sdk';
import { Fairmint } from '@fairmint/open-captable-protocol-daml-js';
import { OcpContractError, OcpErrorCodes } from '../../../errors';
import type { GetByContractIdParams } from '../../../types/common';
import type { OcfWarrantExercise } from '../../../types/native';
import { isRecord } from '../../../utils/typeConversions';
import { readSingleContract } from '../shared/singleContractRead';
import { damlWarrantExerciseToNative } from './damlToOcf';

/** @see https://raw.githubusercontent.com/Open-Cap-Table-Coalition/Open-Cap-Format-OCF/main/schema/objects/transactions/exercise/WarrantExercise.schema.json */
export type OcfWarrantExerciseEvent = OcfWarrantExercise;

export type GetWarrantExerciseAsOcfParams = GetByContractIdParams;

export interface GetWarrantExerciseAsOcfResult {
  event: OcfWarrantExerciseEvent;
  contractId: string;
}

/** @see https://schema.opencaptablecoalition.com/v/1.2.0/objects/transactions/exercise/WarrantExercise.schema.json */
export async function getWarrantExerciseAsOcf(
  client: LedgerJsonApiClient,
  params: GetWarrantExerciseAsOcfParams
): Promise<GetWarrantExerciseAsOcfResult> {
  const { createArgument } = await readSingleContract(client, params, {
    operation: 'getWarrantExerciseAsOcf',
    expectedTemplateId: Fairmint.OpenCapTable.OCF.WarrantExercise.WarrantExercise.templateId,
  });

  const exerciseData = createArgument.ocf_data;
  if (!isRecord(exerciseData)) {
    throw new OcpContractError('WarrantExercise data not found in contract create argument', {
      contractId: params.contractId,
      code: OcpErrorCodes.SCHEMA_MISMATCH,
    });
  }
  const d = exerciseData;

  const native = damlWarrantExerciseToNative(d);
  return { event: native, contractId: params.contractId };
}
