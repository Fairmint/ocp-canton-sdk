import { type Fairmint } from '@fairmint/open-captable-protocol-daml-js';
import { OcpErrorCodes, OcpValidationError } from '../../../errors';
import type { PkgConvertibleIssuanceOcfData } from '../../../types/daml';
import type {
  ConversionTriggerType,
  ConvertibleConversionTrigger,
  OcfConvertibleIssuance,
} from '../../../types/native';
import { damlEnumConstructor } from '../../../utils/damlEnums';
import {
  cleanComments,
  dateStringToDAMLDate,
  isRecord,
  monetaryToDaml,
  normalizeNumericString,
  optionalDateStringToDAMLDate,
  optionalString,
} from '../../../utils/typeConversions';
import { conversionRightToDaml } from '../shared/conversionRightToDaml';
import { triggerFieldsToDaml } from '../shared/triggerFields';

type ConversionTriggerTypeInput = ConversionTriggerType;

export type ConversionTriggerInput = ConvertibleConversionTrigger;

function convertibleTypeToDaml(
  t: OcfConvertibleIssuance['convertible_type']
): Fairmint.OpenCapTable.Types.Conversion.OcfConvertibleType {
  return damlEnumConstructor('OcfConvertibleType', t, 'convertibleIssuance.convertible_type');
}

function normalizeTriggerType(t: ConversionTriggerTypeInput): ConversionTriggerTypeInput {
  return t;
}

function triggerTypeToDamlEnum(
  t: ConversionTriggerTypeInput,
  fieldPath: string
): Fairmint.OpenCapTable.Types.Conversion.OcfConversionTriggerType {
  return damlEnumConstructor('OcfConversionTriggerType', t, fieldPath);
}

function buildTriggerToDaml(
  t: ConversionTriggerInput,
  index: number
): Fairmint.OpenCapTable.OCF.ConvertibleIssuance.OcfConvertibleConversionTrigger {
  const triggerPath = `convertibleIssuance.conversion_triggers[${index}]`;
  // Runtime JSON may carry anything where the declared type promises a trigger object.
  const rawTrigger: unknown = t;
  if (!isRecord(rawTrigger)) {
    throw new OcpValidationError(triggerPath, 'Expected a conversion trigger object', {
      code: OcpErrorCodes.INVALID_TYPE,
      expectedType: 'object',
      receivedValue: rawTrigger,
    });
  }
  if (typeof rawTrigger.trigger_id !== 'string' || rawTrigger.trigger_id.length === 0) {
    throw new OcpValidationError(
      `${triggerPath}.trigger_id`,
      'trigger_id is required for each convertible conversion trigger',
      {
        code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
        expectedType: 'non-empty string',
        receivedValue: rawTrigger.trigger_id,
      }
    );
  }
  const normalized = normalizeTriggerType(t.type);
  return {
    type_: triggerTypeToDamlEnum(normalized, `${triggerPath}.type`),
    trigger_id: t.trigger_id,
    nickname: optionalString(t.nickname),
    trigger_description: optionalString(t.trigger_description),
    conversion_right: conversionRightToDaml(t.conversion_right, `${triggerPath}.conversion_right`),
    ...triggerFieldsToDaml(t, triggerPath),
  };
}

/**
 * Convert native OCF convertible issuance data to the generated DAML `ConvertibleIssuanceOcfData`.
 *
 * @param d - The native OCF convertible issuance data
 * @returns The DAML-formatted convertible issuance data
 */
export function convertibleIssuanceDataToDaml(d: OcfConvertibleIssuance): PkgConvertibleIssuanceOcfData {
  return {
    id: d.id,
    date: dateStringToDAMLDate(d.date, 'convertibleIssuance.date'),
    security_id: d.security_id,
    custom_id: d.custom_id,
    stakeholder_id: d.stakeholder_id,
    board_approval_date: optionalDateStringToDAMLDate(d.board_approval_date, 'convertibleIssuance.board_approval_date'),
    stockholder_approval_date: optionalDateStringToDAMLDate(
      d.stockholder_approval_date,
      'convertibleIssuance.stockholder_approval_date'
    ),
    consideration_text: optionalString(d.consideration_text),
    security_law_exemptions: d.security_law_exemptions,
    investment_amount: monetaryToDaml(d.investment_amount, 'convertibleIssuance.investment_amount'),
    convertible_type: convertibleTypeToDaml(d.convertible_type),
    conversion_triggers: d.conversion_triggers.map((t, idx) => buildTriggerToDaml(t, idx)),
    pro_rata: d.pro_rata != null ? normalizeNumericString(d.pro_rata, 'convertibleIssuance.pro_rata') : null,
    seniority: d.seniority.toString(),
    comments: cleanComments(d.comments),
  };
}
