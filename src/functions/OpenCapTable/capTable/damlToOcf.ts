/**
 * DAML to OCF dispatcher, the read counterpart of `ocfToDaml.ts`. Converters live in their entity folders.
 */

import type { LedgerJsonApiClient } from '@fairmint/canton-node-sdk';
import { Fairmint } from '@fairmint/open-captable-protocol-daml-js';
import { OcpErrorCodes, OcpParseError } from '../../../errors';
import type { ReadScopeParams } from '../../../types/common';
import {
  decodeGeneratedDaml,
  extractGeneratedCreateArgumentData,
  requireGeneratedRecord,
} from '../../../utils/generatedDamlValidation';
import { readSingleContract } from '../shared/singleContractRead';
import {
  ENTITY_DATA_FIELD_MAP,
  ENTITY_TAG_MAP,
  ENTITY_TEMPLATE_ID_MAP,
  type DamlDataTypeFor,
  type OcfDataTypeFor,
  type OcfEntityType,
} from './batchTypes';

import { damlConvertibleAcceptanceToNative } from '../convertibleAcceptance/convertibleAcceptanceDataToDaml';
import { damlConvertibleCancellationToNative } from '../convertibleCancellation/damlToOcf';
import { damlConvertibleConversionToNative } from '../convertibleConversion/damlToOcf';
import { damlConvertibleIssuanceDataToNative } from '../convertibleIssuance/getConvertibleIssuanceAsOcf';
import { damlConvertibleRetractionToNative } from '../convertibleRetraction/damlToOcf';
import { damlConvertibleTransferToNative } from '../convertibleTransfer/damlToOcf';
import { damlDocumentDataToNative } from '../document/getDocumentAsOcf';
import { damlEquityCompensationAcceptanceToNative } from '../equityCompensationAcceptance/equityCompensationAcceptanceDataToDaml';
import { damlEquityCompensationCancellationToNative } from '../equityCompensationCancellation/damlToOcf';
import { damlEquityCompensationExerciseDataToNative } from '../equityCompensationExercise/getEquityCompensationExerciseAsOcf';
import { damlEquityCompensationIssuanceDataToNative } from '../equityCompensationIssuance/getEquityCompensationIssuanceAsOcf';
import { damlEquityCompensationReleaseToNative } from '../equityCompensationRelease/damlToOcf';
import { damlEquityCompensationRepricingToNative } from '../equityCompensationRepricing/damlToOcf';
import { damlEquityCompensationRetractionToNative } from '../equityCompensationRetraction/damlToOcf';
import { damlEquityCompensationTransferToNative } from '../equityCompensationTransfer/damlToOcf';
import { damlFinancingToNative } from '../financing/damlToOcf';
import { damlIssuerDataToNative } from '../issuer/getIssuerAsOcf';
import { damlIssuerAuthorizedSharesAdjustmentDataToNative } from '../issuerAuthorizedSharesAdjustment/getIssuerAuthorizedSharesAdjustmentAsOcf';
import { damlStakeholderDataToNative } from '../stakeholder/getStakeholderAsOcf';
import {
  damlOptionalStakeholderRelationshipToNative,
  damlStakeholderRelationshipChangeEventToNative,
} from '../stakeholderRelationshipChangeEvent/damlToOcf';
import { damlStakeholderStatusChangeEventToNative } from '../stakeholderStatusChangeEvent/damlToOcf';
import { damlStockAcceptanceToNative } from '../stockAcceptance/stockAcceptanceDataToDaml';
import { damlStockCancellationToNative } from '../stockCancellation/damlToOcf';
import { damlStockClassDataToNative } from '../stockClass/getStockClassAsOcf';
import { damlStockClassAuthorizedSharesAdjustmentDataToNative } from '../stockClassAuthorizedSharesAdjustment/getStockClassAuthorizedSharesAdjustmentAsOcf';
import { damlStockClassConversionRatioAdjustmentToNative } from '../stockClassConversionRatioAdjustment/damlToStockClassConversionRatioAdjustment';
import { decodeStockClassConversionRatioAdjustmentCreateArgument } from '../stockClassConversionRatioAdjustment/getStockClassConversionRatioAdjustmentAsOcf';
import { damlStockClassSplitToNative } from '../stockClassSplit/damlToStockClassSplit';
import { damlStockConsolidationToNative } from '../stockConsolidation/damlToStockConsolidation';
import { damlStockConversionToNative } from '../stockConversion/damlToOcf';
import { damlStockIssuanceDataToNative } from '../stockIssuance/getStockIssuanceAsOcf';
import { damlStockLegendTemplateDataToNative } from '../stockLegendTemplate/getStockLegendTemplateAsOcf';
import { damlStockPlanDataToNative } from '../stockPlan/getStockPlanAsOcf';
import { damlStockPlanPoolAdjustmentDataToNative } from '../stockPlanPoolAdjustment/getStockPlanPoolAdjustmentAsOcf';
import { damlStockPlanReturnToPoolToNative } from '../stockPlanReturnToPool/damlToOcf';
import { damlStockReissuanceToNative } from '../stockReissuance/damlToStockReissuance';
import { damlStockRepurchaseToNative } from '../stockRepurchase/damlToOcf';
import { damlStockRetractionToNative } from '../stockRetraction/damlToOcf';
import { damlStockTransferToNative } from '../stockTransfer/damlToOcf';
import { damlValuationToNative } from '../valuation/damlToOcf';
import { damlVestingAccelerationToNative } from '../vestingAcceleration/damlToOcf';
import { damlVestingEventToNative } from '../vestingEvent/damlToOcf';
import { damlVestingStartToNative } from '../vestingStart/damlToOcf';
import { damlVestingTermsDataToNative } from '../vestingTerms/getVestingTermsAsOcf';
import { damlWarrantAcceptanceToNative } from '../warrantAcceptance/warrantAcceptanceDataToDaml';
import { damlWarrantCancellationToNative } from '../warrantCancellation/damlToOcf';
import { damlWarrantExerciseToNative } from '../warrantExercise/damlToOcf';
import { damlWarrantIssuanceDataToNative } from '../warrantIssuance/getWarrantIssuanceAsOcf';
import { damlWarrantRetractionToNative } from '../warrantRetraction/damlToOcf';
import { damlWarrantTransferToNative } from '../warrantTransfer/damlToOcf';

export { ENTITY_DATA_FIELD_MAP, ENTITY_TEMPLATE_ID_MAP };

export type SupportedOcfReadType = OcfEntityType;

/**
 * Convert decoded DAML entity data to native OCF.
 *
 * @throws OcpParseError if the entity type is not supported
 */
export function convertToOcf<const EntityType extends SupportedOcfReadType>(
  type: EntityType,
  damlData: DamlDataTypeFor<EntityType>
): OcfDataTypeFor<EntityType>;
export function convertToOcf(
  type: SupportedOcfReadType,
  data: DamlDataTypeFor<SupportedOcfReadType>
): OcfDataTypeFor<SupportedOcfReadType> {
  switch (type) {
    case 'document':
      return damlDocumentDataToNative(data as Parameters<typeof damlDocumentDataToNative>[0]);
    case 'financing':
      return damlFinancingToNative(data as Parameters<typeof damlFinancingToNative>[0]);
    case 'issuer':
      return damlIssuerDataToNative(data as Parameters<typeof damlIssuerDataToNative>[0]);
    case 'stakeholder':
      return damlStakeholderDataToNative(data as Parameters<typeof damlStakeholderDataToNative>[0]);
    case 'stockClass':
      return damlStockClassDataToNative(data);
    case 'stockLegendTemplate':
      return damlStockLegendTemplateDataToNative(data as Parameters<typeof damlStockLegendTemplateDataToNative>[0]);
    case 'stockPlan':
      return damlStockPlanDataToNative(data as Parameters<typeof damlStockPlanDataToNative>[0]);
    case 'vestingTerms':
      return damlVestingTermsDataToNative(data as Parameters<typeof damlVestingTermsDataToNative>[0]);

    case 'convertibleIssuance':
      return damlConvertibleIssuanceDataToNative(data);
    case 'equityCompensationIssuance':
      return damlEquityCompensationIssuanceDataToNative(data);
    case 'stockIssuance':
      return damlStockIssuanceDataToNative(data as Parameters<typeof damlStockIssuanceDataToNative>[0]);
    case 'warrantIssuance':
      return damlWarrantIssuanceDataToNative(data);

    case 'stockAcceptance':
      return damlStockAcceptanceToNative(data as Parameters<typeof damlStockAcceptanceToNative>[0]);
    case 'convertibleAcceptance':
      return damlConvertibleAcceptanceToNative(data as Parameters<typeof damlConvertibleAcceptanceToNative>[0]);
    case 'equityCompensationAcceptance':
      return damlEquityCompensationAcceptanceToNative(
        data as Parameters<typeof damlEquityCompensationAcceptanceToNative>[0]
      );
    case 'warrantAcceptance':
      return damlWarrantAcceptanceToNative(data as Parameters<typeof damlWarrantAcceptanceToNative>[0]);

    case 'equityCompensationExercise':
      return damlEquityCompensationExerciseDataToNative(data);

    case 'issuerAuthorizedSharesAdjustment':
      return damlIssuerAuthorizedSharesAdjustmentDataToNative(data);
    case 'stockClassAuthorizedSharesAdjustment':
      return damlStockClassAuthorizedSharesAdjustmentDataToNative(
        data as Parameters<typeof damlStockClassAuthorizedSharesAdjustmentDataToNative>[0]
      );
    case 'stockPlanPoolAdjustment':
      return damlStockPlanPoolAdjustmentDataToNative(
        data as Parameters<typeof damlStockPlanPoolAdjustmentDataToNative>[0]
      );

    case 'stockClassConversionRatioAdjustment':
      return damlStockClassConversionRatioAdjustmentToNative(
        data as Parameters<typeof damlStockClassConversionRatioAdjustmentToNative>[0]
      );
    case 'stockClassSplit':
      return damlStockClassSplitToNative(data as Parameters<typeof damlStockClassSplitToNative>[0]);
    case 'stockConsolidation':
      return damlStockConsolidationToNative(data as Parameters<typeof damlStockConsolidationToNative>[0]);

    case 'valuation':
      return damlValuationToNative(data as Parameters<typeof damlValuationToNative>[0]);
    case 'vestingAcceleration':
      return damlVestingAccelerationToNative(data as Parameters<typeof damlVestingAccelerationToNative>[0]);
    case 'vestingEvent':
      return damlVestingEventToNative(data as Parameters<typeof damlVestingEventToNative>[0]);
    case 'vestingStart':
      return damlVestingStartToNative(data as Parameters<typeof damlVestingStartToNative>[0]);

    case 'stockRetraction':
      return damlStockRetractionToNative(data as Parameters<typeof damlStockRetractionToNative>[0]);
    case 'stockConversion':
      return damlStockConversionToNative(data as Parameters<typeof damlStockConversionToNative>[0]);
    case 'stockPlanReturnToPool':
      return damlStockPlanReturnToPoolToNative(data as Parameters<typeof damlStockPlanReturnToPoolToNative>[0]);
    case 'stockReissuance':
      return damlStockReissuanceToNative(data as Parameters<typeof damlStockReissuanceToNative>[0]);
    case 'warrantExercise':
      return damlWarrantExerciseToNative(data);
    case 'warrantRetraction':
      return damlWarrantRetractionToNative(data as Parameters<typeof damlWarrantRetractionToNative>[0]);
    case 'convertibleConversion':
      return damlConvertibleConversionToNative(data as Parameters<typeof damlConvertibleConversionToNative>[0]);
    case 'convertibleRetraction':
      return damlConvertibleRetractionToNative(data as Parameters<typeof damlConvertibleRetractionToNative>[0]);
    case 'equityCompensationRelease':
      return damlEquityCompensationReleaseToNative(data as Parameters<typeof damlEquityCompensationReleaseToNative>[0]);
    case 'equityCompensationRepricing':
      return damlEquityCompensationRepricingToNative(
        data as Parameters<typeof damlEquityCompensationRepricingToNative>[0]
      );
    case 'equityCompensationRetraction':
      return damlEquityCompensationRetractionToNative(
        data as Parameters<typeof damlEquityCompensationRetractionToNative>[0]
      );

    case 'stockTransfer':
      return damlStockTransferToNative(data as Parameters<typeof damlStockTransferToNative>[0]);
    case 'warrantTransfer':
      return damlWarrantTransferToNative(data as Parameters<typeof damlWarrantTransferToNative>[0]);
    case 'equityCompensationTransfer':
      return damlEquityCompensationTransferToNative(
        data as Parameters<typeof damlEquityCompensationTransferToNative>[0]
      );
    case 'convertibleTransfer':
      return damlConvertibleTransferToNative(data as Parameters<typeof damlConvertibleTransferToNative>[0]);

    case 'stockCancellation':
      return damlStockCancellationToNative(data as Parameters<typeof damlStockCancellationToNative>[0]);
    case 'warrantCancellation':
      return damlWarrantCancellationToNative(data as Parameters<typeof damlWarrantCancellationToNative>[0]);
    case 'equityCompensationCancellation':
      return damlEquityCompensationCancellationToNative(
        data as Parameters<typeof damlEquityCompensationCancellationToNative>[0]
      );
    case 'convertibleCancellation':
      return damlConvertibleCancellationToNative(data as Parameters<typeof damlConvertibleCancellationToNative>[0]);

    case 'stockRepurchase':
      return damlStockRepurchaseToNative(data as Parameters<typeof damlStockRepurchaseToNative>[0]);

    case 'stakeholderRelationshipChangeEvent':
      return damlStakeholderRelationshipChangeEventToNative(
        data as Parameters<typeof damlStakeholderRelationshipChangeEventToNative>[0]
      );
    case 'stakeholderStatusChangeEvent':
      return damlStakeholderStatusChangeEventToNative(
        data as Parameters<typeof damlStakeholderStatusChangeEventToNative>[0]
      );

    default: {
      throw new OcpParseError(`Unsupported entity type for convertToOcf: ${String(type)}`, {
        source: 'damlToOcf.convertToOcf',
        code: OcpErrorCodes.UNKNOWN_ENTITY_TYPE,
      });
    }
  }
}

/** Decode unknown ledger JSON into the exact generated DAML payload for an entity kind. */
export function decodeDamlEntityData<const EntityType extends OcfEntityType>(
  entityType: EntityType,
  input: unknown
): DamlDataTypeFor<EntityType>;
export function decodeDamlEntityData(entityType: OcfEntityType, input: unknown): DamlDataTypeFor<OcfEntityType> {
  const tag = ENTITY_TAG_MAP[entityType].edit;
  const rootPath = `damlToOcf.${entityType}`;
  if (entityType === 'stakeholderRelationshipChangeEvent') {
    const relationship = requireGeneratedRecord(input, rootPath);
    for (const field of ['relationship_started', 'relationship_ended'] as const) {
      damlOptionalStakeholderRelationshipToNative(relationship[field], `${rootPath}.${field}`);
    }
  }
  return decodeGeneratedDaml(
    input,
    {
      decode: (value) => Fairmint.OpenCapTable.CapTable.OcfEditData.decoder.runWithException({ tag, value }).value,
      encode: (value) =>
        (
          Fairmint.OpenCapTable.CapTable.OcfEditData.encode({ tag, value } as Parameters<
            typeof Fairmint.OpenCapTable.CapTable.OcfEditData.encode
          >[0]) as { value: unknown }
        ).value,
    },
    rootPath,
    { context: { entityType, expectedTemplateId: ENTITY_TEMPLATE_ID_MAP[entityType] } }
  );
}

/**
 * Extract the entity's data record from a contract's create argument.
 *
 * @throws OcpParseError if the expected data field is not found
 */
export function extractEntityData(entityType: OcfEntityType, createArgument: unknown): Record<string, unknown> {
  const rootPath = `damlToOcf.${entityType}.createArgument`;
  const dataFieldName = ENTITY_DATA_FIELD_MAP[entityType];
  if (
    entityType === 'document' ||
    entityType === 'issuer' ||
    entityType === 'stockClassConversionRatioAdjustment' ||
    entityType === 'stockPlan' ||
    entityType === 'vestingTerms'
  ) {
    return extractGeneratedCreateArgumentData(createArgument, rootPath, {
      dataField: dataFieldName,
    });
  }

  return extractGeneratedCreateArgumentData(createArgument, rootPath, {
    dataField: dataFieldName,
    missingDataFieldSource: rootPath,
  });
}

export { extractCreateArgument } from '../shared/singleContractRead';

export interface GetEntityAsOcfResult<T extends SupportedOcfReadType> {
  data: OcfDataTypeFor<T>;
  contractId: string;
}

export interface GetEntityAsOcfOptions extends ReadScopeParams {}

/**
 * Read a contract and convert it to native OCF.
 *
 * @throws OcpParseError if the contract data is invalid or conversion fails
 */
export async function getEntityAsOcf<T extends SupportedOcfReadType>(
  client: LedgerJsonApiClient,
  entityType: T,
  contractId: string,
  options: GetEntityAsOcfOptions = {}
): Promise<GetEntityAsOcfResult<T>> {
  const { createArgument } = await readSingleContract(
    client,
    {
      contractId,
      ...options,
    },
    {
      operation: `getEntityAsOcf(${entityType})`,
      missingDataError: 'parse',
      expectedTemplateId: ENTITY_TEMPLATE_ID_MAP[entityType],
    }
  );

  const entityData = extractEntityData(entityType, createArgument);
  const decodedEntityData = decodeDamlEntityData(entityType, entityData);

  const nativeData = convertToOcf(entityType, decodedEntityData);
  if (entityType === 'stockClassConversionRatioAdjustment') {
    decodeStockClassConversionRatioAdjustmentCreateArgument(createArgument, `damlToOcf.${entityType}.createArgument`);
  }

  return {
    data: nativeData,
    contractId,
  };
}
