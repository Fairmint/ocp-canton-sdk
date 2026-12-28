import { type Fairmint } from '@fairmint/open-captable-protocol-daml-js';
import { OcpErrorCodes, OcpParseError, OcpValidationError } from '../../../errors';
import type {
  CapitalizationDefinitionRules,
  ConversionTriggerRight,
  ConvertibleConversionMechanism,
  ConvertibleInterestRate,
  StockClassConversionRight,
  WarrantConversionMechanism,
} from '../../../types/native';
import { resolveConversionRightType } from '../../../utils/conversionRightType';
import { damlEnumConstructor, damlEnumConstructorFromInput, isOcfEnumValue } from '../../../utils/damlEnums';
import {
  dateStringToDAMLDate,
  isRecord,
  monetaryToDaml,
  normalizeNumericString,
  normalizePercentageString,
  optionalDateStringToDAMLDate,
  optionalString,
  optionalText,
} from '../../../utils/typeConversions';

function capitalizationRulesToDaml(
  rules: CapitalizationDefinitionRules | undefined
): Fairmint.OpenCapTable.Types.Conversion.OcfCapitalizationDefinitionRules | null {
  if (!rules) return null;
  return {
    include_outstanding_shares: Boolean(rules.include_outstanding_shares),
    include_outstanding_options: Boolean(rules.include_outstanding_options),
    include_outstanding_unissued_options: Boolean(rules.include_outstanding_unissued_options),
    include_this_security: Boolean(rules.include_this_security),
    include_other_converting_securities: Boolean(rules.include_other_converting_securities),
    include_option_pool_topup_for_promised_options: Boolean(rules.include_option_pool_topup_for_promised_options),
    include_additional_option_pool_topup: Boolean(rules.include_additional_option_pool_topup),
    include_new_money: Boolean(rules.include_new_money),
  };
}

/** Convert the optional exit multiple a SAFE or a note may carry; a ratio needs both of its sides. */
function exitMultipleToDaml(
  exitMultiple: unknown,
  fieldPath: string
): Fairmint.OpenCapTable.Types.Stock.OcfRatio | null {
  if (exitMultiple === undefined || exitMultiple === null) return null;
  const ratio = isRecord(exitMultiple) ? exitMultiple : {};
  const requireSide = (side: 'numerator' | 'denominator'): string => {
    const value = ratio[side];
    if (typeof value !== 'string' && typeof value !== 'number') {
      throw new OcpValidationError(`${fieldPath}.${side}`, `exit_multiple requires a ${side}`, {
        code: value === undefined || value === null ? OcpErrorCodes.REQUIRED_FIELD_MISSING : OcpErrorCodes.INVALID_TYPE,
        expectedType: 'OCF Numeric string',
        receivedValue: value,
      });
    }
    return normalizeNumericString(value, `${fieldPath}.${side}`);
  };
  return { numerator: requireSide('numerator'), denominator: requireSide('denominator') };
}

function interestRatesToDaml(
  rates: readonly ConvertibleInterestRate[],
  mechanismPath: string
): Fairmint.OpenCapTable.Types.Conversion.OcfInterestRate[] {
  return rates.map((rate, interestRateIndex) => {
    const interestRatePath = `${mechanismPath}.interest_rates[${interestRateIndex}]`;
    // Runtime JSON may carry anything where the declared type promises an interest rate row.
    const raw: unknown = rate;
    if (!isRecord(raw)) {
      throw new OcpValidationError(interestRatePath, 'Interest rate must be an object', {
        code: OcpErrorCodes.INVALID_TYPE,
        expectedType: 'object',
        receivedValue: raw,
      });
    }

    const accrualStartDate: unknown = raw.accrual_start_date;
    if (accrualStartDate === null || accrualStartDate === undefined) {
      throw new OcpValidationError(
        `${interestRatePath}.accrual_start_date`,
        'accrual_start_date is required for each convertible note interest rate',
        {
          code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
          receivedValue: accrualStartDate,
        }
      );
    }

    const interestRate: unknown = raw.rate;
    if (interestRate === null || interestRate === undefined) {
      throw new OcpValidationError(
        `${interestRatePath}.rate`,
        'rate is required for each convertible note interest rate',
        {
          code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
          receivedValue: interestRate,
        }
      );
    }
    if (typeof interestRate !== 'string' && typeof interestRate !== 'number') {
      throw new OcpValidationError(`${interestRatePath}.rate`, 'Interest rate must be a string or number', {
        code: OcpErrorCodes.INVALID_TYPE,
        expectedType: 'string | number',
        receivedValue: interestRate,
      });
    }

    return {
      rate: normalizePercentageString(interestRate, `${interestRatePath}.rate`),
      accrual_start_date: dateStringToDAMLDate(accrualStartDate, `${interestRatePath}.accrual_start_date`),
      accrual_end_date: optionalDateStringToDAMLDate(raw.accrual_end_date, `${interestRatePath}.accrual_end_date`),
    };
  });
}

function requireMechanismField(
  mechanism: object,
  field: string,
  mechanismPath: string,
  mechanismType: string
): unknown {
  const value: unknown = (mechanism as Record<string, unknown>)[field];
  if (value === undefined || value === null || value === '') {
    throw new OcpValidationError(`${mechanismPath}.${field}`, `${mechanismType} requires ${field}`, {
      code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
      receivedValue: value,
    });
  }
  return value;
}

function convertibleMechanismToDaml(
  m: ConvertibleConversionMechanism | undefined,
  mechanismPath: string
): Fairmint.OpenCapTable.Types.Conversion.OcfConvertibleConversionMechanism {
  // Runtime JSON may omit the mechanism or carry a non-object despite the declared type.
  const raw: unknown = m;
  if (!isRecord(raw)) {
    throw new OcpValidationError(mechanismPath, 'conversion_right.conversion_mechanism is required', {
      code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
      receivedValue: raw,
    });
  }
  const mechanismField = (field: string): string => `${mechanismPath}.${field}`;
  const mechanism = m as ConvertibleConversionMechanism;

  switch (mechanism.type) {
    case 'SAFE_CONVERSION': {
      const conversionMfn: unknown = mechanism.conversion_mfn;
      if (typeof conversionMfn !== 'boolean') {
        throw new OcpValidationError(mechanismField('conversion_mfn'), 'SAFE_CONVERSION requires conversion_mfn', {
          code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
          expectedType: 'boolean',
          receivedValue: conversionMfn,
        });
      }
      return {
        tag: 'OcfConvMechSAFE',
        value: {
          conversion_mfn: conversionMfn,
          conversion_discount:
            mechanism.conversion_discount != null
              ? normalizePercentageString(mechanism.conversion_discount, mechanismField('conversion_discount'))
              : null,
          conversion_valuation_cap: mechanism.conversion_valuation_cap
            ? monetaryToDaml(mechanism.conversion_valuation_cap, mechanismField('conversion_valuation_cap'))
            : null,
          conversion_timing:
            mechanism.conversion_timing === undefined
              ? null
              : damlEnumConstructor(
                  'OcfConversionTimingType',
                  mechanism.conversion_timing,
                  mechanismField('conversion_timing')
                ),
          exit_multiple: exitMultipleToDaml(mechanism.exit_multiple, mechanismField('exit_multiple')),
          capitalization_definition: optionalText(mechanism.capitalization_definition),
          capitalization_definition_rules: capitalizationRulesToDaml(mechanism.capitalization_definition_rules),
        },
      };
    }
    case 'CONVERTIBLE_NOTE_CONVERSION': {
      const interestRates: unknown = mechanism.interest_rates;
      if (!Array.isArray(interestRates)) {
        throw new OcpValidationError(
          mechanismField('interest_rates'),
          'CONVERTIBLE_NOTE_CONVERSION requires interest_rates',
          { code: OcpErrorCodes.REQUIRED_FIELD_MISSING, receivedValue: interestRates }
        );
      }
      for (const field of ['day_count_convention', 'interest_payout', 'interest_accrual_period', 'compounding_type']) {
        requireMechanismField(mechanism, field, mechanismPath, 'CONVERTIBLE_NOTE_CONVERSION');
      }
      return {
        tag: 'OcfConvMechNote',
        value: {
          interest_rates: interestRatesToDaml(mechanism.interest_rates, mechanismPath),
          day_count_convention: damlEnumConstructor(
            'OcfDayCountType',
            mechanism.day_count_convention,
            mechanismField('day_count_convention')
          ),
          interest_payout: damlEnumConstructor(
            'OcfInterestPayoutType',
            mechanism.interest_payout,
            mechanismField('interest_payout')
          ),
          interest_accrual_period: damlEnumConstructor(
            'OcfAccrualPeriodType',
            mechanism.interest_accrual_period,
            mechanismField('interest_accrual_period')
          ),
          compounding_type: damlEnumConstructor(
            'OcfCompoundingType',
            mechanism.compounding_type,
            mechanismField('compounding_type')
          ),
          conversion_discount:
            mechanism.conversion_discount != null
              ? normalizePercentageString(mechanism.conversion_discount, mechanismField('conversion_discount'))
              : null,
          conversion_valuation_cap: mechanism.conversion_valuation_cap
            ? monetaryToDaml(mechanism.conversion_valuation_cap, mechanismField('conversion_valuation_cap'))
            : null,
          capitalization_definition: optionalText(mechanism.capitalization_definition),
          capitalization_definition_rules: capitalizationRulesToDaml(mechanism.capitalization_definition_rules),
          exit_multiple: exitMultipleToDaml(mechanism.exit_multiple, mechanismField('exit_multiple')),
          conversion_mfn: typeof mechanism.conversion_mfn === 'boolean' ? mechanism.conversion_mfn : null,
        },
      };
    }
    case 'FIXED_PERCENT_OF_CAPITALIZATION_CONVERSION': {
      const convertsToPercent: unknown = mechanism.converts_to_percent;
      if (convertsToPercent === undefined || typeof convertsToPercent !== 'string') {
        throw new OcpValidationError(
          mechanismField('converts_to_percent'),
          'FIXED_PERCENT_OF_CAPITALIZATION_CONVERSION requires converts_to_percent as string',
          { code: OcpErrorCodes.REQUIRED_FIELD_MISSING, receivedValue: convertsToPercent }
        );
      }
      return {
        tag: 'OcfConvMechPercentCapitalization',
        value: {
          converts_to_percent: normalizePercentageString(convertsToPercent, mechanismField('converts_to_percent')),
          capitalization_definition: optionalText(mechanism.capitalization_definition),
          capitalization_definition_rules: capitalizationRulesToDaml(mechanism.capitalization_definition_rules),
        },
      };
    }
    case 'FIXED_AMOUNT_CONVERSION': {
      const convertsToQuantity: unknown = mechanism.converts_to_quantity;
      if (convertsToQuantity === undefined || typeof convertsToQuantity !== 'string') {
        throw new OcpValidationError(
          mechanismField('converts_to_quantity'),
          'FIXED_AMOUNT_CONVERSION requires converts_to_quantity as string',
          { code: OcpErrorCodes.REQUIRED_FIELD_MISSING, receivedValue: convertsToQuantity }
        );
      }
      return {
        tag: 'OcfConvMechFixedAmount',
        value: {
          converts_to_quantity: normalizeNumericString(convertsToQuantity, mechanismField('converts_to_quantity')),
        },
      };
    }
    case 'CUSTOM_CONVERSION': {
      const description: unknown = mechanism.custom_conversion_description;
      if (typeof description !== 'string') {
        throw new OcpValidationError(
          mechanismField('custom_conversion_description'),
          'CUSTOM_CONVERSION requires custom_conversion_description',
          { code: OcpErrorCodes.REQUIRED_FIELD_MISSING, receivedValue: description }
        );
      }
      return { tag: 'OcfConvMechCustom', value: { custom_conversion_description: description } };
    }
    default: {
      // OCF's convertible conversion mechanisms are the five above; the
      // valuation- and share-price-based mechanisms are warrant-only, and anything else is not OCF at all.
      const unknownType = String((mechanism as { type?: unknown }).type);
      if (unknownType === 'VALUATION_BASED_CONVERSION' || unknownType === 'PPS_BASED_CONVERSION') {
        throw new OcpValidationError(
          mechanismField('type'),
          `${unknownType} is not a convertible conversion mechanism in OCF`,
          { code: OcpErrorCodes.UNKNOWN_ENUM_VALUE, receivedValue: unknownType }
        );
      }
      throw new OcpParseError(`Unknown conversion mechanism: ${unknownType}`, {
        source: mechanismField('type'),
        code: OcpErrorCodes.UNKNOWN_ENUM_VALUE,
      });
    }
  }
}

function warrantMechanismToDaml(
  m: WarrantConversionMechanism,
  mechanismPath: string
): Fairmint.OpenCapTable.Types.Conversion.OcfWarrantConversionMechanism {
  // Runtime JSON may omit the mechanism or its discriminator despite the declared type.
  const raw: unknown = m;
  if (raw == null || typeof raw !== 'object' || !('type' in raw)) {
    throw new OcpValidationError(mechanismPath, 'conversion_right.conversion_mechanism is required', {
      code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
      receivedValue: raw,
    });
  }
  switch (m.type) {
    case 'CUSTOM_CONVERSION':
      return {
        tag: 'OcfWarrantMechanismCustom',
        value: { custom_conversion_description: m.custom_conversion_description },
      };

    case 'FIXED_PERCENT_OF_CAPITALIZATION_CONVERSION':
      return {
        tag: 'OcfWarrantMechanismPercentCapitalization',
        value: {
          converts_to_percent: normalizePercentageString(m.converts_to_percent, `${mechanismPath}.converts_to_percent`),
          capitalization_definition: optionalText(m.capitalization_definition),
          capitalization_definition_rules: capitalizationRulesToDaml(m.capitalization_definition_rules),
        },
      };

    case 'FIXED_AMOUNT_CONVERSION':
      return {
        tag: 'OcfWarrantMechanismFixedAmount',
        value: {
          converts_to_quantity: normalizeNumericString(m.converts_to_quantity, `${mechanismPath}.converts_to_quantity`),
        },
      };

    case 'VALUATION_BASED_CONVERSION':
      return {
        tag: 'OcfWarrantMechanismValuationBased',
        value: {
          valuation_type: damlEnumConstructorFromInput(
            'OcfValuationBasedFormulaType',
            m.valuation_type,
            `${mechanismPath}.valuation_type`
          ),
          valuation_amount: m.valuation_amount
            ? monetaryToDaml(m.valuation_amount, `${mechanismPath}.valuation_amount`)
            : null,
          capitalization_definition: optionalText(m.capitalization_definition),
          capitalization_definition_rules: capitalizationRulesToDaml(m.capitalization_definition_rules),
        },
      };

    case 'PPS_BASED_CONVERSION': {
      const dpct = m.discount_percentage;
      return {
        tag: 'OcfWarrantMechanismPpsBased',
        value: {
          description: m.description,
          discount: typeof m.discount === 'boolean' ? m.discount : null,
          // OCF admits an empty percentage. It says nothing without a discount, and lacks a number with one.
          discount_percentage:
            dpct == null || (dpct === '' && !m.discount)
              ? null
              : normalizePercentageString(dpct, `${mechanismPath}.discount_percentage`),
          discount_amount: m.discount_amount
            ? monetaryToDaml(m.discount_amount, `${mechanismPath}.discount_amount`)
            : null,
        },
      };
    }

    default: {
      const _exhaustive: never = m;
      throw new OcpParseError(
        `Unknown warrant conversion_mechanism.type: "${(_exhaustive as { type: string }).type}" for WARRANT_CONVERSION_RIGHT`,
        { source: `${mechanismPath}.type`, code: OcpErrorCodes.UNKNOWN_ENUM_VALUE }
      );
    }
  }
}

function ratioMechanismToDaml(
  mech: StockClassConversionRight['conversion_mechanism'],
  mechanismPath: string
): Fairmint.OpenCapTable.Types.Conversion.OcfRatioConversionMechanism {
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
  if (!isOcfEnumValue('OcfRoundingType', rawRounding)) {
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
    rounding_type: damlEnumConstructor('OcfRoundingType', rawRounding, `${mechanismPath}.rounding_type`),
  };
}

/** The two fields every OCF conversion right has beside its mechanism. */
function conversionTargetToDaml(right: ConversionTriggerRight): {
  converts_to_future_round: boolean | null;
  converts_to_stock_class_id: string | null;
} {
  return {
    converts_to_future_round:
      typeof right.converts_to_future_round === 'boolean' ? right.converts_to_future_round : null,
    converts_to_stock_class_id: optionalString(right.converts_to_stock_class_id),
  };
}

/**
 * Convert the conversion right of a trigger. OCF's `ConversionTrigger.conversion_right` is one of the convertible,
 * warrant and stock class rights, on a convertible's triggers as on a warrant's, and the DAML `OcfAnyConversionRight`
 * has a constructor for each. The right's `type` is an optional const in OCF, so a missing one is read from the
 * mechanism; a mechanism several rights share leaves it open, which the OCF schema itself refuses.
 */
export function conversionRightToDaml(
  rawRight: unknown,
  rightPath: string
): Fairmint.OpenCapTable.Types.Conversion.OcfAnyConversionRight {
  if (!isRecord(rawRight)) {
    throw new OcpValidationError(rightPath, 'conversion_right is required for each conversion trigger', {
      code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
      receivedValue: rawRight,
    });
  }
  const right = { ...rawRight, type: resolveConversionRightType(rawRight) } as unknown as ConversionTriggerRight;
  const mechanismPath = `${rightPath}.conversion_mechanism`;

  switch (right.type) {
    case 'CONVERTIBLE_CONVERSION_RIGHT':
      return {
        tag: 'OcfRightConvertible',
        value: {
          conversion_mechanism: convertibleMechanismToDaml(right.conversion_mechanism, mechanismPath),
          ...conversionTargetToDaml(right),
        },
      };
    case 'WARRANT_CONVERSION_RIGHT':
      return {
        tag: 'OcfRightWarrant',
        value: {
          conversion_mechanism: warrantMechanismToDaml(right.conversion_mechanism, mechanismPath),
          ...conversionTargetToDaml(right),
        },
      };
    case 'STOCK_CLASS_CONVERSION_RIGHT': {
      // Runtime guard: protect against invalid data reaching this path (e.g. from untyped JSON)
      const mechanismType: unknown = (right.conversion_mechanism as { type?: unknown } | undefined)?.type;
      if (mechanismType !== 'RATIO_CONVERSION') {
        throw new OcpParseError(
          `Unsupported conversion_mechanism.type "${String(mechanismType)}" for STOCK_CLASS_CONVERSION_RIGHT: only RATIO_CONVERSION is supported`,
          { source: mechanismPath, code: OcpErrorCodes.UNKNOWN_ENUM_VALUE }
        );
      }
      return {
        tag: 'OcfRightStockClass',
        value: {
          conversion_mechanism: ratioMechanismToDaml(right.conversion_mechanism, mechanismPath),
          ...conversionTargetToDaml(right),
        },
      };
    }
    default: {
      const _exhaustive: never = right;
      throw new OcpParseError(`Unknown conversion_right.type: "${(_exhaustive as { type: string }).type}"`, {
        source: `${rightPath}.type`,
        code: OcpErrorCodes.UNKNOWN_ENUM_VALUE,
      });
    }
  }
}
