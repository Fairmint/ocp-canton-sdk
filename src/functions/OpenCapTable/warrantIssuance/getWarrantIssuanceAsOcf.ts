import type { LedgerJsonApiClient } from '@fairmint/canton-node-sdk';
import { Fairmint } from '@fairmint/open-captable-protocol-daml-js';
import { OcpErrorCodes, OcpParseError, OcpValidationError } from '../../../errors';
import type { GetByContractIdParams } from '../../../types/common';
import type {
  ConversionTriggerType,
  OcfWarrantIssuance,
  VestingSimple,
  WarrantExerciseTrigger,
} from '../../../types/native';
import { ocfEnumValue } from '../../../utils/damlEnums';
import {
  damlDateToDateString,
  damlMonetaryToNativeWithValidation,
  isRecord,
  mapDamlTriggerTypeToOcf,
  normalizeNumericString,
  optionalDamlDateToDateString,
} from '../../../utils/typeConversions';
import { conversionRightFromDaml } from '../shared/conversionRightFromDaml';
import { readSingleContract } from '../shared/singleContractRead';
import { triggerFieldsFromDaml } from '../shared/triggerFields';

export interface GetWarrantIssuanceAsOcfParams extends GetByContractIdParams {}
export interface GetWarrantIssuanceAsOcfResult {
  warrantIssuance: OcfWarrantIssuance;
  contractId: string;
}

function mapQuantitySource(qs: unknown): OcfWarrantIssuance['quantity_source'] | undefined {
  if (!qs || typeof qs !== 'string') return undefined;
  return ocfEnumValue('OcfQuantitySourceType', qs, 'warrantIssuance.quantity_source');
}

/**
 * Converts DAML WarrantIssuance data to native OCF format.
 * Used by the dispatcher pattern in damlToOcf.ts.
 *
 * Optional fields must stay aligned with `warrantIssuanceDataToDaml` in `createWarrantIssuance.ts`:
 * replication compares raw DB OCF to Canton readback; missing optional keys cause false residual edits.
 */
export function damlWarrantIssuanceDataToNative(d: Record<string, unknown>): OcfWarrantIssuance {
  const exercise_triggers: WarrantExerciseTrigger[] = Array.isArray(d.exercise_triggers)
    ? (d.exercise_triggers as unknown[]).map((raw: unknown, idx: number) => {
        const triggerPath = `warrantIssuance.exercise_triggers[${idx}]`;
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
          throw new OcpValidationError(triggerPath, 'Expected an exercise trigger object', {
            code: OcpErrorCodes.SCHEMA_MISMATCH,
            expectedType: 'non-null object',
            receivedValue: raw,
          });
        }
        const r = raw as Record<string, unknown>;
        const hasCanonicalType = typeof r.type_ === 'string';
        const tag = hasCanonicalType ? r.type_ : typeof r.tag === 'string' ? r.tag : '';
        const type: ConversionTriggerType = mapDamlTriggerTypeToOcf(
          String(tag),
          `${triggerPath}.${hasCanonicalType ? 'type_' : typeof r.tag === 'string' ? 'tag' : 'type_'}`
        );
        if (typeof r.trigger_id !== 'string') {
          throw new OcpValidationError(`${triggerPath}.trigger_id`, 'A trigger_id is required', {
            code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
            expectedType: 'string',
            receivedValue: r.trigger_id,
          });
        }
        const { trigger_id } = r as { trigger_id: string };
        const nickname: string | undefined = typeof r.nickname === 'string' ? r.nickname : undefined;
        const trigger_description: string | undefined =
          typeof r.trigger_description === 'string' ? r.trigger_description : undefined;
        const triggerFields = triggerFieldsFromDaml(r, type, triggerPath);

        const conversion_right = conversionRightFromDaml(r.conversion_right, `${triggerPath}.conversion_right`);

        const t: WarrantExerciseTrigger = {
          trigger_id,
          conversion_right,
          ...(nickname !== undefined ? { nickname } : {}),
          ...(trigger_description !== undefined ? { trigger_description } : {}),
          ...triggerFields,
        };
        return t;
      })
    : [];

  const exercise_price = d.exercise_price ? damlMonetaryToNativeWithValidation(d.exercise_price) : undefined;

  const purchase_price_obj = d.purchase_price as Record<string, unknown> | null | undefined;
  if (!purchase_price_obj) {
    throw new OcpValidationError('warrantIssuance.purchase_price', 'Missing required purchase_price', {
      code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
    });
  }
  const purchase_price = damlMonetaryToNativeWithValidation(purchase_price_obj);
  if (!purchase_price) {
    throw new OcpValidationError('warrantIssuance.purchase_price', 'Invalid purchase_price', {
      code: OcpErrorCodes.INVALID_FORMAT,
      receivedValue: purchase_price_obj,
    });
  }

  const comments = Array.isArray(d.comments) && d.comments.length > 0 ? (d.comments as string[]) : undefined;

  const vestings: VestingSimple[] | undefined =
    Array.isArray(d.vestings) && d.vestings.length > 0
      ? d.vestings.map((v, index) => {
          if (!isRecord(v)) {
            throw new OcpValidationError(
              `warrantIssuance.vestings[${index}]`,
              `Must be an object, got ${v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v}`,
              {
                code: OcpErrorCodes.INVALID_TYPE,
                expectedType: 'object',
                receivedValue: v,
              }
            );
          }

          if (typeof v.amount !== 'string' && typeof v.amount !== 'number') {
            throw new OcpValidationError(
              `warrantIssuance.vestings[${index}].amount`,
              `Must be string or number, got ${typeof v.amount}`,
              {
                code: OcpErrorCodes.INVALID_TYPE,
                expectedType: 'string | number',
                receivedValue: v.amount,
              }
            );
          }
          const amountStr = typeof v.amount === 'number' ? v.amount.toString() : v.amount;
          return {
            date: damlDateToDateString(v.date, `warrantIssuance.vestings[${index}].date`),
            amount: normalizeNumericString(amountStr),
          };
        })
      : undefined;

  // Validate required string fields
  if (typeof d.id !== 'string' || !d.id) {
    throw new OcpValidationError('warrantIssuance.id', 'Required field is missing or invalid', {
      code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
      receivedValue: d.id,
    });
  }
  if (typeof d.security_id !== 'string' || !d.security_id) {
    throw new OcpValidationError('warrantIssuance.security_id', 'Required field is missing or invalid', {
      code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
      receivedValue: d.security_id,
    });
  }
  if (typeof d.custom_id !== 'string') {
    throw new OcpValidationError('warrantIssuance.custom_id', 'Required field is missing or invalid', {
      code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
      receivedValue: d.custom_id,
    });
  }
  if (typeof d.stakeholder_id !== 'string' || !d.stakeholder_id) {
    throw new OcpValidationError('warrantIssuance.stakeholder_id', 'Required field is missing or invalid', {
      code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
      receivedValue: d.stakeholder_id,
    });
  }

  const warrantExpirationDate = optionalDamlDateToDateString(
    d.warrant_expiration_date,
    'warrantIssuance.warrant_expiration_date'
  );
  const boardApprovalDate = optionalDamlDateToDateString(d.board_approval_date, 'warrantIssuance.board_approval_date');
  const stockholderApprovalDate = optionalDamlDateToDateString(
    d.stockholder_approval_date,
    'warrantIssuance.stockholder_approval_date'
  );

  return {
    object_type: 'TX_WARRANT_ISSUANCE',
    id: d.id,
    date: damlDateToDateString(d.date, 'warrantIssuance.date'),
    security_id: d.security_id,
    custom_id: d.custom_id,
    stakeholder_id: d.stakeholder_id,
    ...(d.quantity !== null &&
    d.quantity !== undefined &&
    (typeof d.quantity === 'number' || typeof d.quantity === 'string')
      ? { quantity: normalizeNumericString(typeof d.quantity === 'number' ? d.quantity.toString() : d.quantity) }
      : {}),
    ...(exercise_price ? { exercise_price } : {}),
    purchase_price,
    exercise_triggers,
    // Include quantity_source only when DAML explicitly provides a mappable value.
    ...(() => {
      const mappedQuantitySource =
        d.quantity_source !== null && d.quantity_source !== undefined
          ? mapQuantitySource(d.quantity_source)
          : undefined;

      if (d.quantity_source !== null && d.quantity_source !== undefined && !mappedQuantitySource) {
        throw new OcpValidationError('warrantIssuance.quantity_source', 'Invalid quantity_source value', {
          code: OcpErrorCodes.INVALID_TYPE,
          expectedType: 'known quantity source',
          receivedValue: d.quantity_source,
        });
      }

      if (mappedQuantitySource) {
        return { quantity_source: mappedQuantitySource };
      }
      return {};
    })(),
    ...(warrantExpirationDate !== undefined ? { warrant_expiration_date: warrantExpirationDate } : {}),
    ...(d.vesting_terms_id && typeof d.vesting_terms_id === 'string' ? { vesting_terms_id: d.vesting_terms_id } : {}),
    ...(boardApprovalDate !== undefined ? { board_approval_date: boardApprovalDate } : {}),
    ...(stockholderApprovalDate !== undefined ? { stockholder_approval_date: stockholderApprovalDate } : {}),
    ...(typeof d.consideration_text === 'string' ? { consideration_text: d.consideration_text } : {}),
    ...(vestings ? { vestings } : {}),
    security_law_exemptions: d.security_law_exemptions as Array<{
      description: string;
      jurisdiction: string;
    }>,
    ...(comments ? { comments } : {}),
  };
}

export async function getWarrantIssuanceAsOcf(
  client: LedgerJsonApiClient,
  params: GetWarrantIssuanceAsOcfParams
): Promise<GetWarrantIssuanceAsOcfResult> {
  const { createArgument } = await readSingleContract(client, params, {
    operation: 'getWarrantIssuanceAsOcf',
    expectedTemplateId: Fairmint.OpenCapTable.OCF.WarrantIssuance.WarrantIssuance.templateId,
  });
  const arg = createArgument;
  if (!('ocf_data' in arg))
    throw new OcpParseError('Unexpected createArgument for WarrantIssuance', {
      source: 'WarrantIssuance.createArgument',
      code: OcpErrorCodes.SCHEMA_MISMATCH,
    });
  const d = arg.ocf_data as Record<string, unknown>;

  const native = damlWarrantIssuanceDataToNative(d);
  return { warrantIssuance: native, contractId: params.contractId };
}
