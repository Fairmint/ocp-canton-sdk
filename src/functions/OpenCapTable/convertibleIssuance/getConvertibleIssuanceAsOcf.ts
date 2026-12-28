import type { LedgerJsonApiClient } from '@fairmint/canton-node-sdk';
import { Fairmint } from '@fairmint/open-captable-protocol-daml-js';
import { OcpErrorCodes, OcpParseError, OcpValidationError } from '../../../errors';
import type { GetByContractIdParams } from '../../../types/common';
import type {
  ConversionTriggerType,
  ConvertibleConversionTrigger,
  OcfConvertibleIssuance,
} from '../../../types/native';
import { isDamlEnumConstructor, ocfEnumValue } from '../../../utils/damlEnums';
import {
  damlDateToDateString,
  mapDamlTriggerTypeToOcf,
  normalizeNumericString,
  optionalDamlDateToDateString,
} from '../../../utils/typeConversions';
import { conversionRightFromDaml } from '../shared/conversionRightFromDaml';
import { readSingleContract } from '../shared/singleContractRead';
import { triggerFieldsFromDaml } from '../shared/triggerFields';

export type OcfConvertibleIssuanceEvent = OcfConvertibleIssuance;

export interface GetConvertibleIssuanceAsOcfParams extends GetByContractIdParams {}

export interface GetConvertibleIssuanceAsOcfResult {
  event: OcfConvertibleIssuanceEvent;
  contractId: string;
}

/** A Daml `Int` has 64 bits. One that a number cannot hold exactly is refused, not rounded. */
function seniorityToNative(value: unknown): number {
  const seniority = typeof value === 'string' ? Number(value) : value;
  if (typeof seniority === 'number' && Number.isSafeInteger(seniority) && value !== '') return seniority;
  throw new OcpValidationError('convertibleIssuance.seniority', 'Expected an integer that a number holds exactly', {
    code: OcpErrorCodes.INVALID_FORMAT,
    expectedType: 'safe integer',
    receivedValue: value,
  });
}

const convertTriggers = (ts: unknown[] | undefined): ConvertibleConversionTrigger[] => {
  if (!Array.isArray(ts)) return [];

  return ts.map((raw, idx) => {
    const triggerPath = `convertibleIssuance.conversion_triggers[${idx}]`;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new OcpValidationError(triggerPath, 'Expected a conversion trigger object', {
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

    const trigger: ConvertibleConversionTrigger = {
      trigger_id,
      conversion_right,
      ...(nickname !== undefined ? { nickname } : {}),
      ...(trigger_description !== undefined ? { trigger_description } : {}),
      ...triggerFields,
    };
    return trigger;
  });
};

/** Convert DAML ConvertibleIssuance data to native OCF format */
export function damlConvertibleIssuanceDataToNative(d: Record<string, unknown>): OcfConvertibleIssuance {
  // Validate required fields
  if (typeof d.id !== 'string' || !d.id) {
    throw new OcpValidationError('convertibleIssuance.id', 'Required field is missing or invalid', {
      code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
      receivedValue: d.id,
    });
  }
  if (typeof d.security_id !== 'string' || !d.security_id) {
    throw new OcpValidationError('convertibleIssuance.security_id', 'Required field is missing or invalid', {
      code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
      receivedValue: d.security_id,
    });
  }

  const investmentAmount = d.investment_amount as { amount?: unknown; currency?: unknown } | undefined;

  // Validate investment amount
  if (
    !investmentAmount ||
    (typeof investmentAmount.amount !== 'string' && typeof investmentAmount.amount !== 'number')
  ) {
    throw new OcpValidationError(
      'convertibleIssuance.investment_amount.amount',
      'Required field must be string or number',
      {
        code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
        expectedType: 'string | number',
        receivedValue: investmentAmount?.amount,
      }
    );
  }
  if (typeof investmentAmount.currency !== 'string' || !investmentAmount.currency) {
    throw new OcpValidationError(
      'convertibleIssuance.investment_amount.currency',
      'Required field must be a non-empty string',
      {
        code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
        expectedType: 'string',
        receivedValue: investmentAmount.currency,
      }
    );
  }

  // Convert to string after validation
  const investmentAmountStr =
    typeof investmentAmount.amount === 'number' ? investmentAmount.amount.toString() : investmentAmount.amount;

  const boardApprovalDate = optionalDamlDateToDateString(
    d.board_approval_date,
    'convertibleIssuance.board_approval_date'
  );
  const stockholderApprovalDate = optionalDamlDateToDateString(
    d.stockholder_approval_date,
    'convertibleIssuance.stockholder_approval_date'
  );

  const issuance = {
    object_type: 'TX_CONVERTIBLE_ISSUANCE',
    id: d.id,
    date: damlDateToDateString(d.date, 'convertibleIssuance.date'),
    security_id: d.security_id,
    custom_id: d.custom_id as string,
    stakeholder_id: d.stakeholder_id as string,
    ...(boardApprovalDate !== undefined ? { board_approval_date: boardApprovalDate } : {}),
    ...(stockholderApprovalDate !== undefined ? { stockholder_approval_date: stockholderApprovalDate } : {}),
    investment_amount: {
      amount: normalizeNumericString(investmentAmountStr),
      currency: investmentAmount.currency,
    },
    ...(typeof d.consideration_text === 'string' ? { consideration_text: d.consideration_text } : {}),
    convertible_type: (() => {
      const ct = typeof d.convertible_type === 'string' ? d.convertible_type : '';
      if (!isDamlEnumConstructor('OcfConvertibleType', ct)) {
        throw new OcpValidationError(
          'convertibleIssuance.convertible_type',
          `Unknown or missing convertible_type: ${ct}`,
          {
            code: OcpErrorCodes.UNKNOWN_ENUM_VALUE,
            receivedValue: d.convertible_type,
          }
        );
      }
      return ocfEnumValue('OcfConvertibleType', ct, 'convertibleIssuance.convertible_type');
    })(),
    conversion_triggers: convertTriggers(d.conversion_triggers as unknown[]),
    ...(typeof d.pro_rata === 'number' || typeof d.pro_rata === 'string'
      ? {
          pro_rata: normalizeNumericString(typeof d.pro_rata === 'number' ? d.pro_rata.toString() : d.pro_rata),
        }
      : {}),
    seniority: seniorityToNative(d.seniority),
    security_law_exemptions: d.security_law_exemptions as Array<{
      description: string;
      jurisdiction: string;
    }>,
    ...(Array.isArray(d.comments) && d.comments.length > 0 ? { comments: d.comments as string[] } : {}),
  } satisfies OcfConvertibleIssuance;

  return issuance;
}

/** Retrieve a ConvertibleIssuance contract and return it as an OCF JSON object */
export async function getConvertibleIssuanceAsOcf(
  client: LedgerJsonApiClient,
  params: GetConvertibleIssuanceAsOcfParams
): Promise<GetConvertibleIssuanceAsOcfResult> {
  const { createArgument } = await readSingleContract(client, params, {
    operation: 'getConvertibleIssuanceAsOcf',
    expectedTemplateId: Fairmint.OpenCapTable.OCF.ConvertibleIssuance.ConvertibleIssuance.templateId,
  });
  const arg = createArgument;
  if (typeof arg !== 'object' || !('ocf_data' in arg)) {
    throw new OcpParseError('Unexpected createArgument for ConvertibleIssuance', {
      source: 'ConvertibleIssuance.createArgument',
      code: OcpErrorCodes.SCHEMA_MISMATCH,
    });
  }
  const d = (arg as { ocf_data: Record<string, unknown> }).ocf_data;

  const native = damlConvertibleIssuanceDataToNative(d);
  return { event: native, contractId: params.contractId };
}
