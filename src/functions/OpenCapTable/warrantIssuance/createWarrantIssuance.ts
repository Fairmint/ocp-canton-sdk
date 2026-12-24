import { type Fairmint } from '@fairmint/open-captable-protocol-daml-js';
import { OcpErrorCodes, OcpParseError, OcpValidationError } from '../../../errors';
import type {
  CapitalizationDefinitionRules,
  ConversionTriggerFor,
  ConversionTriggerType,
  ConvertibleConversionRight,
  Monetary,
} from '../../../types';
import { resolveConversionRightType } from '../../../utils/conversionRightType';
import {
  cleanComments,
  dateStringToDAMLTime,
  monetaryToDaml,
  normalizeNumericString,
  normalizePercentageString,
  optionalDateStringToDAMLTime,
  optionalString,
} from '../../../utils/typeConversions';
import { convertibleConversionRightToDaml } from '../convertibleIssuance/createConvertibleIssuance';
import { triggerFieldsToDaml } from '../shared/triggerFields';
import { filterAndMapVestingsToDaml } from '../shared/vesting';

export interface SimpleVesting {
  date: string;
  amount: string;
}

export type WarrantTriggerTypeInput = ConversionTriggerType;

export type WarrantConversionMechanismInput =
  | { type: 'CUSTOM_CONVERSION'; custom_conversion_description: string }
  | {
      type: 'FIXED_PERCENT_OF_CAPITALIZATION_CONVERSION';
      converts_to_percent: string;
      capitalization_definition?: string | null;
      capitalization_definition_rules?: CapitalizationDefinitionRules | null;
    }
  | { type: 'FIXED_AMOUNT_CONVERSION'; converts_to_quantity: string }
  | {
      type: 'VALUATION_BASED_CONVERSION';
      valuation_type: string;
      valuation_amount?: Monetary | null;
      capitalization_definition?: string | null;
      capitalization_definition_rules?: CapitalizationDefinitionRules | null;
    }
  | {
      type: 'PPS_BASED_CONVERSION';
      description: string;
      discount?: boolean;
      discount_percentage?: string | null;
      discount_amount?: Monetary | null;
    };

/** Strict ratio-conversion mechanism for STOCK_CLASS_CONVERSION_RIGHT triggers (OCF RatioConversionMechanism) */
export interface StockClassRatioConversionMechanismInput {
  type: 'RATIO_CONVERSION';
  ratio: { numerator: string; denominator: string };
  conversion_price: Monetary;
  rounding_type: 'NORMAL' | 'CEILING' | 'FLOOR';
}

/** WARRANT_CONVERSION_RIGHT branch of a warrant exercise trigger's conversion_right */
export interface WarrantConversionRightInput {
  type: 'WARRANT_CONVERSION_RIGHT';
  conversion_mechanism: WarrantConversionMechanismInput;
  converts_to_future_round?: boolean;
  converts_to_stock_class_id?: string;
}

/** STOCK_CLASS_CONVERSION_RIGHT branch of a warrant exercise trigger's conversion_right */
export interface StockClassConversionRightInput {
  type: 'STOCK_CLASS_CONVERSION_RIGHT';
  conversion_mechanism: StockClassRatioConversionMechanismInput;
  converts_to_stock_class_id: string;
  converts_to_future_round?: boolean;
}

/** Any branch of the OCF `conversion_right` union. A `type` missing from untyped JSON is inferred from the mechanism. */
export type WarrantConversionRightKindInput =
  WarrantConversionRightInput | StockClassConversionRightInput | ConvertibleConversionRight;

/** Exact object-shaped exercise-trigger row from the OCF schema. */
export type WarrantExerciseTriggerInput = ConversionTriggerFor<WarrantConversionRightKindInput>;

function normalizeTriggerType(t: WarrantTriggerTypeInput): WarrantTriggerTypeInput {
  return t;
}

function triggerTypeToDamlEnum(
  t: WarrantTriggerTypeInput,
  fieldPath: string
): Fairmint.OpenCapTable.Types.Conversion.OcfConversionTriggerType {
  switch (t) {
    case 'AUTOMATIC_ON_DATE':
      return 'OcfTriggerTypeTypeAutomaticOnDate';
    case 'ELECTIVE_AT_WILL':
      return 'OcfTriggerTypeTypeElectiveAtWill';
    case 'ELECTIVE_ON_CONDITION':
      return 'OcfTriggerTypeTypeElectiveOnCondition';
    case 'ELECTIVE_IN_RANGE':
      return 'OcfTriggerTypeTypeElectiveInRange';
    case 'UNSPECIFIED':
      return 'OcfTriggerTypeTypeUnspecified';
    case 'AUTOMATIC_ON_CONDITION':
      return 'OcfTriggerTypeTypeAutomaticOnCondition';
    default: {
      const exhaustiveCheck: never = t;
      throw new OcpParseError(`Unknown warrant trigger type: ${exhaustiveCheck as string}`, {
        source: fieldPath,
        code: OcpErrorCodes.UNKNOWN_ENUM_VALUE,
      });
    }
  }
}

function mapWarrantCapitalizationRules(
  rules: CapitalizationDefinitionRules | null | undefined
): Fairmint.OpenCapTable.Types.Conversion.OcfCapitalizationDefinitionRules | null {
  if (!rules) return null;
  return {
    include_outstanding_shares: rules.include_outstanding_shares ?? false,
    include_outstanding_options: rules.include_outstanding_options ?? false,
    include_outstanding_unissued_options: rules.include_outstanding_unissued_options ?? false,
    include_this_security: rules.include_this_security ?? false,
    include_other_converting_securities: rules.include_other_converting_securities ?? false,
    include_option_pool_topup_for_promised_options: rules.include_option_pool_topup_for_promised_options ?? false,
    include_additional_option_pool_topup: rules.include_additional_option_pool_topup ?? false,
    include_new_money: rules.include_new_money ?? false,
  };
}

function warrantMechanismToDamlVariant(
  m: WarrantConversionMechanismInput,
  mechanismPath: string
): Fairmint.OpenCapTable.Types.Conversion.OcfWarrantConversionMechanism {
  const raw = m as unknown;
  if (raw == null || typeof raw !== 'object' || !('type' in raw)) {
    throw new OcpValidationError(
      mechanismPath,
      'conversion_right.conversion_mechanism is required for warrant issuance',
      { code: OcpErrorCodes.REQUIRED_FIELD_MISSING, receivedValue: raw }
    );
  }
  const mech = raw as WarrantConversionMechanismInput;
  switch (mech.type) {
    case 'CUSTOM_CONVERSION':
      return {
        tag: 'OcfWarrantMechanismCustom',
        value: { custom_conversion_description: mech.custom_conversion_description },
      };

    case 'FIXED_PERCENT_OF_CAPITALIZATION_CONVERSION':
      return {
        tag: 'OcfWarrantMechanismPercentCapitalization',
        value: {
          converts_to_percent: normalizePercentageString(
            mech.converts_to_percent,
            `${mechanismPath}.converts_to_percent`
          ),
          capitalization_definition: optionalString(mech.capitalization_definition ?? undefined),
          capitalization_definition_rules: mapWarrantCapitalizationRules(mech.capitalization_definition_rules),
        },
      };

    case 'FIXED_AMOUNT_CONVERSION':
      return {
        tag: 'OcfWarrantMechanismFixedAmount',
        value: {
          converts_to_quantity: normalizeNumericString(
            mech.converts_to_quantity,
            `${mechanismPath}.converts_to_quantity`
          ),
        },
      };

    case 'VALUATION_BASED_CONVERSION':
      return {
        tag: 'OcfWarrantMechanismValuationBased',
        value: {
          valuation_type: mech.valuation_type,
          valuation_amount: mech.valuation_amount
            ? monetaryToDaml(mech.valuation_amount, `${mechanismPath}.valuation_amount`)
            : null,
          capitalization_definition: optionalString(mech.capitalization_definition ?? undefined),
          capitalization_definition_rules: mapWarrantCapitalizationRules(mech.capitalization_definition_rules),
        },
      };

    case 'PPS_BASED_CONVERSION': {
      const dpct = mech.discount_percentage;
      return {
        tag: 'OcfWarrantMechanismPpsBased',
        value: {
          description: mech.description,
          // OCF admits an omitted discount only when no discount is given; the DAML field is required.
          discount: mech.discount ?? false,
          discount_percentage:
            // OCF admits an empty percentage. It says nothing without a discount, and lacks a number with one.
            dpct == null || (dpct === '' && !mech.discount)
              ? null
              : normalizePercentageString(dpct, `${mechanismPath}.discount_percentage`),
          discount_amount: mech.discount_amount
            ? monetaryToDaml(mech.discount_amount, `${mechanismPath}.discount_amount`)
            : null,
        },
      };
    }

    default: {
      const _exhaustive: never = mech;
      throw new OcpParseError(
        `Unknown warrant conversion_mechanism.type: "${(_exhaustive as { type: string }).type}" for WARRANT_CONVERSION_RIGHT`,
        { source: `${mechanismPath}.type`, code: OcpErrorCodes.UNKNOWN_ENUM_VALUE }
      );
    }
  }
}

type WarrantExerciseTriggerObject = WarrantExerciseTriggerInput;

function warrantNestedConversionTrigger(
  t: WarrantExerciseTriggerObject & { trigger_id: string },
  converts_to_stock_class_id: string,
  index: number
): Fairmint.OpenCapTable.Types.Conversion.OcfConversionTrigger {
  const normalized = normalizeTriggerType(t.type);
  const triggerPath = `warrantIssuance.exercise_triggers[${index}]`;
  const typeEnum = triggerTypeToDamlEnum(normalized, `${triggerPath}.type`);
  const triggerFields = triggerFieldsToDaml(t, triggerPath);
  return {
    type_: typeEnum,
    trigger_id: t.trigger_id,
    nickname: optionalString(t.nickname),
    trigger_description: optionalString(t.trigger_description),
    ...triggerFields,
    conversion_right: {
      tag: 'OcfRightConvertible',
      value: {
        type_: 'STOCK_CLASS_CONVERSION_RIGHT',
        conversion_mechanism: {
          tag: 'OcfConvMechCustom',
          value: { custom_conversion_description: 'Stock class conversion' },
        },
        converts_to_future_round: null,
        converts_to_stock_class_id,
      },
    },
  };
}

/** Typed helper: convert a strict StockClassRatioConversionMechanismInput to DAML ratio fields. */
function toDamlRatio(
  mech: StockClassRatioConversionMechanismInput,
  mechanismPath: string
): {
  ratio: Fairmint.OpenCapTable.Types.Stock.OcfRatio;
  conversion_price: Fairmint.OpenCapTable.Types.Monetary.OcfMonetary;
  rounding_type: Fairmint.OpenCapTable.Types.Conversion.OcfRoundingType | null;
} {
  // Runtime JSON may omit rounding_type despite the declared type requiring it.
  const rawRounding = mech.rounding_type as string | null | undefined;
  if (rawRounding == null) {
    throw new OcpValidationError(
      `${mechanismPath}.rounding_type`,
      'OCF RatioConversionMechanism requires rounding_type',
      {
        code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
        expectedType: "'NORMAL' | 'CEILING' | 'FLOOR'",
        receivedValue: mech.rounding_type,
      }
    );
  }
  const roundingTypeMap: Record<string, Fairmint.OpenCapTable.Types.Conversion.OcfRoundingType | undefined> = {
    NORMAL: 'OcfRoundingNormal',
    CEILING: 'OcfRoundingCeiling',
    FLOOR: 'OcfRoundingFloor',
  };
  // hasOwnProperty guards against prototype-inherited keys ("constructor", "toString", …) passing as enum values
  const roundingType = Object.prototype.hasOwnProperty.call(roundingTypeMap, rawRounding)
    ? roundingTypeMap[rawRounding]
    : undefined;
  if (roundingType === undefined) {
    throw new OcpValidationError(`${mechanismPath}.rounding_type`, 'Unsupported rounding_type value', {
      code: OcpErrorCodes.UNKNOWN_ENUM_VALUE,
      expectedType: "'NORMAL' | 'CEILING' | 'FLOOR'",
      receivedValue: mech.rounding_type,
    });
  }
  return {
    ratio: {
      numerator: normalizeNumericString(mech.ratio.numerator, `${mechanismPath}.ratio.numerator`),
      denominator: normalizeNumericString(mech.ratio.denominator, `${mechanismPath}.ratio.denominator`),
    },
    conversion_price: monetaryToDaml(mech.conversion_price, `${mechanismPath}.conversion_price`),
    rounding_type: roundingType,
  };
}

function buildWarrantStockClassConversionRight(
  exerciseTrigger: WarrantExerciseTriggerObject & { trigger_id: string },
  details: StockClassConversionRightInput,
  index: number
): Fairmint.OpenCapTable.Types.Conversion.OcfAnyConversionRight {
  const targetStockClassId = (details as { converts_to_stock_class_id?: unknown }).converts_to_stock_class_id;
  if (typeof targetStockClassId !== 'string' || targetStockClassId.length === 0) {
    throw new OcpValidationError(
      `warrantIssuance.exercise_triggers[${index}].conversion_right.converts_to_stock_class_id`,
      'The current DAML package requires a target stock class for warrant stock-class conversion rights',
      {
        code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
        expectedType: 'non-empty string',
        receivedValue: targetStockClassId,
      }
    );
  }

  const mechanismPath = `warrantIssuance.exercise_triggers[${index}].conversion_right.conversion_mechanism`;
  // Runtime guard: protect against invalid data reaching this path (e.g. from untyped JSON)
  const mechType = (details.conversion_mechanism as { type: string }).type;
  if (mechType !== 'RATIO_CONVERSION') {
    throw new OcpParseError(
      `Unsupported conversion_mechanism.type "${mechType}" for STOCK_CLASS_CONVERSION_RIGHT on warrant — only RATIO_CONVERSION is supported`,
      { source: mechanismPath, code: OcpErrorCodes.UNKNOWN_ENUM_VALUE }
    );
  }
  const { ratio, conversion_price, rounding_type } = toDamlRatio(details.conversion_mechanism, mechanismPath);
  const converts_to_future_round =
    typeof details.converts_to_future_round === 'boolean' ? details.converts_to_future_round : null;

  const value: Fairmint.OpenCapTable.Types.Conversion.OcfStockClassConversionRight = {
    type_: 'STOCK_CLASS_CONVERSION_RIGHT',
    conversion_mechanism: 'OcfConversionMechanismRatioConversion',
    conversion_trigger: warrantNestedConversionTrigger(exerciseTrigger, targetStockClassId, index),
    converts_to_stock_class_id: targetStockClassId,
    ratio,
    conversion_price,
    rounding_type,
    converts_to_future_round,
    ceiling_price_per_share: null,
    custom_description: null,
    discount_rate: null,
    expires_at: null,
    floor_price_per_share: null,
    percent_of_capitalization: null,
    reference_share_price: null,
    reference_valuation_price_per_share: null,
    valuation_cap: null,
  };

  return { tag: 'OcfRightStockClass', value };
}

function buildWarrantRight(
  exerciseTrigger: unknown,
  index: number
): Fairmint.OpenCapTable.Types.Conversion.OcfAnyConversionRight {
  const triggerPath = `warrantIssuance.exercise_triggers[${index}]`;
  if (!exerciseTrigger || typeof exerciseTrigger !== 'object' || Array.isArray(exerciseTrigger)) {
    throw new OcpValidationError(
      `${triggerPath}.conversion_right`,
      'conversion_right is required for each warrant exercise trigger',
      { code: OcpErrorCodes.REQUIRED_FIELD_MISSING, receivedValue: exerciseTrigger }
    );
  }

  const trigger = exerciseTrigger as WarrantExerciseTriggerInput;
  const rawRight = (exerciseTrigger as Record<string, unknown>).conversion_right;
  if (!rawRight || typeof rawRight !== 'object' || Array.isArray(rawRight)) {
    throw new OcpValidationError(
      `${triggerPath}.conversion_right`,
      'conversion_right is required for each warrant exercise trigger',
      { code: OcpErrorCodes.REQUIRED_FIELD_MISSING, receivedValue: rawRight }
    );
  }
  const cr = {
    ...rawRight,
    type: resolveConversionRightType(rawRight as Record<string, unknown>),
  } as WarrantConversionRightKindInput;

  switch (cr.type) {
    case 'STOCK_CLASS_CONVERSION_RIGHT': {
      return buildWarrantStockClassConversionRight(trigger, cr, index);
    }
    case 'WARRANT_CONVERSION_RIGHT': {
      const mechanism = warrantMechanismToDamlVariant(
        cr.conversion_mechanism,
        `${triggerPath}.conversion_right.conversion_mechanism`
      );
      const converts_to_future_round =
        typeof cr.converts_to_future_round === 'boolean' ? cr.converts_to_future_round : null;
      const converts_to_stock_class_id = optionalString(cr.converts_to_stock_class_id);
      return {
        tag: 'OcfRightWarrant',
        value: {
          type_: 'WARRANT_CONVERSION_RIGHT',
          conversion_mechanism: mechanism,
          converts_to_future_round,
          converts_to_stock_class_id,
        },
      };
    }
    case 'CONVERTIBLE_CONVERSION_RIGHT':
      return {
        tag: 'OcfRightConvertible',
        value: convertibleConversionRightToDaml(cr, `${triggerPath}.conversion_right`),
      };
    default: {
      const _exhaustive: never = cr;
      throw new OcpParseError(`Unknown conversion_right.type: "${(_exhaustive as { type: string }).type}"`, {
        source: `${triggerPath}.conversion_right.type`,
        code: OcpErrorCodes.UNKNOWN_ENUM_VALUE,
      });
    }
  }
}

function quantitySourceToDamlEnum(
  qs:
    | 'HUMAN_ESTIMATED'
    | 'MACHINE_ESTIMATED'
    | 'UNSPECIFIED'
    | 'INSTRUMENT_FIXED'
    | 'INSTRUMENT_MAX'
    | 'INSTRUMENT_MIN'
    | null
    | undefined
): Fairmint.OpenCapTable.Types.Stock.OcfQuantitySourceType | null {
  if (qs === undefined || qs === null) return null;
  switch (qs) {
    case 'HUMAN_ESTIMATED':
      return 'OcfQuantityHumanEstimated';
    case 'MACHINE_ESTIMATED':
      return 'OcfQuantityMachineEstimated';
    case 'UNSPECIFIED':
      return 'OcfQuantityUnspecified';
    case 'INSTRUMENT_FIXED':
      return 'OcfQuantityInstrumentFixed';
    case 'INSTRUMENT_MAX':
      return 'OcfQuantityInstrumentMax';
    case 'INSTRUMENT_MIN':
      return 'OcfQuantityInstrumentMin';
    default: {
      const exhaustiveCheck: never = qs;
      throw new OcpParseError(`Unknown quantity_source: ${String(exhaustiveCheck)}`, {
        source: 'warrantIssuance.quantity_source',
        code: OcpErrorCodes.UNKNOWN_ENUM_VALUE,
      });
    }
  }
}

function buildWarrantTrigger(t: WarrantExerciseTriggerInput, index: number) {
  const triggerPath = `warrantIssuance.exercise_triggers[${index}]`;
  const rawTrigger: unknown = t;
  if (!rawTrigger || typeof rawTrigger !== 'object' || Array.isArray(rawTrigger)) {
    throw new OcpValidationError(triggerPath, 'Expected an exercise trigger object', {
      code: OcpErrorCodes.INVALID_TYPE,
      expectedType: 'object',
      receivedValue: rawTrigger,
    });
  }
  const rawTriggerRecord = rawTrigger as Record<string, unknown>;
  if (typeof rawTriggerRecord.trigger_id !== 'string' || rawTriggerRecord.trigger_id.length === 0) {
    throw new OcpValidationError(
      `${triggerPath}.trigger_id`,
      'trigger_id is required for each warrant exercise trigger',
      {
        code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
        expectedType: 'non-empty string',
        receivedValue: rawTriggerRecord.trigger_id,
      }
    );
  }
  const trigger = rawTriggerRecord as unknown as WarrantExerciseTriggerInput;
  const normalized = normalizeTriggerType(trigger.type);
  const typeEnum = triggerTypeToDamlEnum(normalized, `${triggerPath}.type`);
  const conversion_right = buildWarrantRight(trigger, index);
  const triggerFields = triggerFieldsToDaml(trigger, triggerPath);
  return {
    type_: typeEnum,
    trigger_id: trigger.trigger_id,
    nickname: optionalString(trigger.nickname),
    trigger_description: optionalString(trigger.trigger_description),
    conversion_right,
    ...triggerFields,
  };
}

export function warrantIssuanceDataToDaml(d: {
  id: string;
  date: string;
  security_id: string;
  custom_id: string;
  stakeholder_id: string;
  board_approval_date?: string;
  stockholder_approval_date?: string;
  consideration_text?: string;
  security_law_exemptions: Array<{ description: string; jurisdiction: string }>;
  quantity?: string;
  quantity_source?:
    'HUMAN_ESTIMATED' | 'MACHINE_ESTIMATED' | 'UNSPECIFIED' | 'INSTRUMENT_FIXED' | 'INSTRUMENT_MAX' | 'INSTRUMENT_MIN';
  exercise_price?: Monetary;
  purchase_price: Monetary;
  exercise_triggers: WarrantExerciseTriggerInput[];
  warrant_expiration_date?: string;
  vesting_terms_id?: string;
  vestings?: SimpleVesting[];
  comments?: string[];
}): Fairmint.OpenCapTable.OCF.WarrantIssuance.WarrantIssuanceOcfData {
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
    date: dateStringToDAMLTime(d.date, 'warrantIssuance.date'),
    security_id: d.security_id,
    custom_id: d.custom_id,
    stakeholder_id: d.stakeholder_id,
    board_approval_date: optionalDateStringToDAMLTime(d.board_approval_date, 'warrantIssuance.board_approval_date'),
    stockholder_approval_date: optionalDateStringToDAMLTime(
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
    warrant_expiration_date: optionalDateStringToDAMLTime(
      d.warrant_expiration_date,
      'warrantIssuance.warrant_expiration_date'
    ),
    vesting_terms_id: optionalString(d.vesting_terms_id),
    vestings: filterAndMapVestingsToDaml(d.vestings, 'warrantIssuance.vestings'),
    comments: cleanComments(d.comments),
  };
}
