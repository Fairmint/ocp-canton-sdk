import { type Fairmint } from '@fairmint/open-captable-protocol-daml-js';
import { OcpErrorCodes, OcpValidationError } from '../../../errors';
import type { PkgWarrantIssuanceOcfData } from '../../../types/daml';
import type { ConversionTriggerType, OcfWarrantIssuance, WarrantExerciseTrigger } from '../../../types/native';
import { damlEnumConstructor } from '../../../utils/damlEnums';
import {
  cleanComments,
  dateStringToDAMLDate,
  monetaryToDaml,
  normalizeNumericString,
  optionalDateStringToDAMLDate,
  optionalString,
} from '../../../utils/typeConversions';
import { conversionRightToDaml } from '../shared/conversionRightToDaml';
import { triggerFieldsToDaml } from '../shared/triggerFields';
import { vestingsToDaml } from '../shared/vesting';

export interface SimpleVesting {
  date: string;
  amount: string;
}

export type WarrantTriggerTypeInput = ConversionTriggerType;

/** Exact object-shaped exercise-trigger row from the OCF schema. */
export type WarrantExerciseTriggerInput = WarrantExerciseTrigger;

function normalizeTriggerType(t: WarrantTriggerTypeInput): WarrantTriggerTypeInput {
  return t;
}

function triggerTypeToDamlEnum(
  t: WarrantTriggerTypeInput,
  fieldPath: string
): Fairmint.OpenCapTable.Types.Conversion.OcfConversionTriggerType {
  return damlEnumConstructor('OcfConversionTriggerType', t, fieldPath);
}

function quantitySourceToDamlEnum(
  qs: OcfWarrantIssuance['quantity_source'] | null
): Fairmint.OpenCapTable.Types.Stock.OcfQuantitySourceType | null {
  if (qs === undefined || qs === null) return null;
  return damlEnumConstructor('OcfQuantitySourceType', qs, 'warrantIssuance.quantity_source');
}

function buildWarrantTrigger(
  t: WarrantExerciseTriggerInput,
  index: number
): Fairmint.OpenCapTable.Types.Conversion.OcfConversionTrigger {
  const triggerPath = `warrantIssuance.exercise_triggers[${index}]`;
  // Runtime JSON may carry anything where the declared type promises a trigger object.
  const rawTrigger: unknown = t;
  if (!rawTrigger || typeof rawTrigger !== 'object' || Array.isArray(rawTrigger)) {
    throw new OcpValidationError(triggerPath, 'Expected an exercise trigger object', {
      code: OcpErrorCodes.INVALID_TYPE,
      expectedType: 'object',
      receivedValue: rawTrigger,
    });
  }
  const triggerId: unknown = (rawTrigger as { trigger_id?: unknown }).trigger_id;
  if (typeof triggerId !== 'string' || triggerId.length === 0) {
    throw new OcpValidationError(
      `${triggerPath}.trigger_id`,
      'trigger_id is required for each warrant exercise trigger',
      {
        code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
        expectedType: 'non-empty string',
        receivedValue: triggerId,
      }
    );
  }
  const normalized = normalizeTriggerType(t.type);
  const typeEnum = triggerTypeToDamlEnum(normalized, `${triggerPath}.type`);
  return {
    type_: typeEnum,
    trigger_id: t.trigger_id,
    nickname: optionalString(t.nickname),
    trigger_description: optionalString(t.trigger_description),
    conversion_right: conversionRightToDaml(t.conversion_right, `${triggerPath}.conversion_right`),
    ...triggerFieldsToDaml(t, triggerPath),
  };
}

/**
 * Convert native OCF warrant issuance data to the generated DAML `WarrantIssuanceOcfData`.
 *
 * @param d - The native OCF warrant issuance data
 * @returns The DAML-formatted warrant issuance data
 */
export function warrantIssuanceDataToDaml(d: OcfWarrantIssuance): PkgWarrantIssuanceOcfData {
  // Runtime truthiness check: DB JSONB may store quantity as explicit null or empty string
  // Must match the truthiness check used for the quantity field itself (d.quantity ? ... : null)
  const hasQuantity = Boolean(d.quantity);
  const quantitySourceDaml = hasQuantity
    ? quantitySourceToDamlEnum(d.quantity_source ?? 'UNSPECIFIED')
    : d.quantity_source
      ? quantitySourceToDamlEnum(d.quantity_source)
      : null;

  return {
    id: d.id,
    date: dateStringToDAMLDate(d.date, 'warrantIssuance.date'),
    security_id: d.security_id,
    custom_id: d.custom_id,
    stakeholder_id: d.stakeholder_id,
    board_approval_date: optionalDateStringToDAMLDate(d.board_approval_date, 'warrantIssuance.board_approval_date'),
    stockholder_approval_date: optionalDateStringToDAMLDate(
      d.stockholder_approval_date,
      'warrantIssuance.stockholder_approval_date'
    ),
    consideration_text: optionalString(d.consideration_text),
    security_law_exemptions: d.security_law_exemptions,
    quantity: d.quantity != null ? normalizeNumericString(d.quantity, 'warrantIssuance.quantity') : null,
    quantity_source: quantitySourceDaml ?? null,
    exercise_price: d.exercise_price ? monetaryToDaml(d.exercise_price, 'warrantIssuance.exercise_price') : null,
    purchase_price: monetaryToDaml(d.purchase_price, 'warrantIssuance.purchase_price'),
    exercise_triggers: d.exercise_triggers.map((t, idx) => buildWarrantTrigger(t, idx)),
    warrant_expiration_date: optionalDateStringToDAMLDate(
      d.warrant_expiration_date,
      'warrantIssuance.warrant_expiration_date'
    ),
    vesting_terms_id: optionalString(d.vesting_terms_id),
    vestings: vestingsToDaml(d.vestings, 'warrantIssuance.vestings'),
    comments: cleanComments(d.comments),
  };
}
