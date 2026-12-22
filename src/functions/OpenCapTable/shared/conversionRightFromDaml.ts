import { OcpErrorCodes, OcpParseError, OcpValidationError } from '../../../errors';
import type {
  CapitalizationDefinitionRules,
  ConversionTriggerRight,
  ConvertibleConversionMechanism,
  ConvertibleInterestRate,
  ExitMultiple,
  Monetary,
  StockClassConversionRight,
  WarrantConversionMechanism,
} from '../../../types/native';
import { ocfEnumValue } from '../../../utils/damlEnums';
import {
  damlDateToDateString,
  damlMonetaryToNativeWithValidation,
  isRecord,
  normalizeNumericString,
  optionalDamlDateToDateString,
  safeString,
} from '../../../utils/typeConversions';

/** A Daml `Numeric` as OCF carries it: a normalized decimal string (the ledger may hand back a number). */
function numericFromDaml(value: unknown, fieldPath: string): string {
  if (typeof value === 'number') return normalizeNumericString(value.toString(), fieldPath);
  if (typeof value === 'string') return normalizeNumericString(value, fieldPath);
  throw new OcpValidationError(fieldPath, `Must be string or number, got ${typeof value}`, {
    code: OcpErrorCodes.INVALID_TYPE,
    expectedType: 'string | number',
    receivedValue: value,
  });
}

function optionalNumericFromDaml(value: unknown, fieldPath: string): string | undefined {
  return value === null || value === undefined ? undefined : numericFromDaml(value, fieldPath);
}

function optionalMonetaryFromDaml(value: unknown, fieldPath: string): Monetary | undefined {
  if (value === null || value === undefined) return undefined;
  const monetary = damlMonetaryToNativeWithValidation(value, fieldPath);
  if (!monetary) {
    throw new OcpValidationError(fieldPath, `Invalid monetary value for ${fieldPath.split('.').pop() ?? fieldPath}`, {
      code: OcpErrorCodes.INVALID_TYPE,
      receivedValue: value,
    });
  }
  return monetary;
}

function optionalExitMultipleFromDaml(value: unknown, fieldPath: string): ExitMultiple | undefined {
  if (value === null || value === undefined) return undefined;
  if (!isRecord(value)) {
    throw new OcpValidationError(fieldPath, 'Exit multiple must be an object', {
      code: OcpErrorCodes.INVALID_TYPE,
      expectedType: 'object',
      receivedValue: value,
    });
  }
  return {
    numerator: normalizeNumericString(String(value.numerator), `${fieldPath}.numerator`),
    denominator: normalizeNumericString(String(value.denominator), `${fieldPath}.denominator`),
  };
}

/** `OcfCapitalizationDefinitionRules`: all eight flags are required, and so they are in OCF. */
function optionalCapitalizationRulesFromDaml(
  value: unknown,
  fieldPath: string
): CapitalizationDefinitionRules | undefined {
  if (value === null || value === undefined) return undefined;
  if (!isRecord(value)) {
    throw new OcpValidationError(fieldPath, 'Capitalization definition rules must be an object', {
      code: OcpErrorCodes.INVALID_TYPE,
      expectedType: 'object',
      receivedValue: value,
    });
  }
  return {
    include_outstanding_shares: value.include_outstanding_shares === true,
    include_outstanding_options: value.include_outstanding_options === true,
    include_outstanding_unissued_options: value.include_outstanding_unissued_options === true,
    include_this_security: value.include_this_security === true,
    include_other_converting_securities: value.include_other_converting_securities === true,
    include_option_pool_topup_for_promised_options: value.include_option_pool_topup_for_promised_options === true,
    include_additional_option_pool_topup: value.include_additional_option_pool_topup === true,
    include_new_money: value.include_new_money === true,
  };
}

function optionalDescription(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function convertibleMechanismFromDaml(m: unknown, mechanismPath: string): ConvertibleConversionMechanism {
  const mechanismField = (field: string): string => `${mechanismPath}.${field}`;

  if (typeof m === 'string') {
    throw new OcpParseError(`conversion_mechanism missing variant value (got tag '${m}')`, {
      source: mechanismPath,
      code: OcpErrorCodes.SCHEMA_MISMATCH,
    });
  }
  if (!m || typeof m !== 'object') {
    throw new OcpParseError('Unknown conversion_mechanism shape', {
      source: mechanismPath,
      code: OcpErrorCodes.SCHEMA_MISMATCH,
    });
  }

  const mechanism = m as Record<string, unknown>;
  const { tag } = mechanism;
  if (typeof tag !== 'string' || tag.length === 0) {
    throw new OcpValidationError(mechanismField('tag'), 'A non-empty mechanism tag is required', {
      code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
      expectedType: 'non-empty string',
      receivedValue: tag,
    });
  }
  const rawValue = mechanism.value;
  if (!rawValue || typeof rawValue !== 'object' || Array.isArray(rawValue)) {
    throw new OcpValidationError(mechanismField('value'), 'A mechanism value object is required', {
      code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
      expectedType: 'non-null object',
      receivedValue: rawValue,
    });
  }
  const value = rawValue as Record<string, unknown>;

  // The register carries exactly OCF's five convertible conversion mechanisms.
  switch (tag) {
    case 'OcfConvMechSAFE': {
      const timingPath = mechanismField('conversion_timing');
      const timing = safeString(value.conversion_timing, timingPath);
      const conversionDiscount = optionalNumericFromDaml(
        value.conversion_discount,
        mechanismField('conversion_discount')
      );
      const valuationCap = optionalMonetaryFromDaml(
        value.conversion_valuation_cap,
        mechanismField('conversion_valuation_cap')
      );
      const exitMultiple = optionalExitMultipleFromDaml(value.exit_multiple, mechanismField('exit_multiple'));
      const capitalizationDefinition = optionalDescription(value.capitalization_definition);
      const capitalizationRules = optionalCapitalizationRulesFromDaml(
        value.capitalization_definition_rules,
        mechanismField('capitalization_definition_rules')
      );
      return {
        type: 'SAFE_CONVERSION',
        conversion_mfn: Boolean(value.conversion_mfn),
        ...(conversionDiscount !== undefined ? { conversion_discount: conversionDiscount } : {}),
        ...(valuationCap !== undefined ? { conversion_valuation_cap: valuationCap } : {}),
        ...(timing ? { conversion_timing: ocfEnumValue('OcfConversionTimingType', timing, timingPath) } : {}),
        ...(capitalizationDefinition !== undefined ? { capitalization_definition: capitalizationDefinition } : {}),
        ...(capitalizationRules !== undefined ? { capitalization_definition_rules: capitalizationRules } : {}),
        ...(exitMultiple !== undefined ? { exit_multiple: exitMultiple } : {}),
      };
    }
    case 'OcfConvMechPercentCapitalization': {
      const capitalizationDefinition = optionalDescription(value.capitalization_definition);
      const capitalizationRules = optionalCapitalizationRulesFromDaml(
        value.capitalization_definition_rules,
        mechanismField('capitalization_definition_rules')
      );
      return {
        type: 'FIXED_PERCENT_OF_CAPITALIZATION_CONVERSION',
        converts_to_percent: numericFromDaml(value.converts_to_percent, mechanismField('converts_to_percent')),
        ...(capitalizationDefinition !== undefined ? { capitalization_definition: capitalizationDefinition } : {}),
        ...(capitalizationRules !== undefined ? { capitalization_definition_rules: capitalizationRules } : {}),
      };
    }
    case 'OcfConvMechFixedAmount':
      return {
        type: 'FIXED_AMOUNT_CONVERSION',
        converts_to_quantity: numericFromDaml(value.converts_to_quantity, mechanismField('converts_to_quantity')),
      };
    case 'OcfConvMechNote': {
      const rawInterestRates = value.interest_rates;
      if (rawInterestRates === null || rawInterestRates === undefined) {
        throw new OcpValidationError(mechanismField('interest_rates'), 'Interest rates are required for a note', {
          code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
          receivedValue: rawInterestRates,
        });
      }
      if (!Array.isArray(rawInterestRates)) {
        throw new OcpValidationError(mechanismField('interest_rates'), 'Interest rates must be an array', {
          code: OcpErrorCodes.INVALID_TYPE,
          expectedType: 'array',
          receivedValue: rawInterestRates,
        });
      }
      const interestRates = rawInterestRates.map((ir: unknown, interestRateIndex: number): ConvertibleInterestRate => {
        const interestRatePath = `${mechanismPath}.interest_rates[${interestRateIndex}]`;
        if (!isRecord(ir)) {
          throw new OcpValidationError(interestRatePath, 'Interest rate must be an object', {
            code: OcpErrorCodes.INVALID_TYPE,
            expectedType: 'object',
            receivedValue: ir,
          });
        }
        if (ir.rate === undefined || ir.rate === null) {
          throw new OcpValidationError(`${interestRatePath}.rate`, 'Required field is missing', {
            code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
          });
        }
        const accrualEndDate = optionalDamlDateToDateString(
          ir.accrual_end_date,
          `${interestRatePath}.accrual_end_date`
        );
        return {
          rate: numericFromDaml(ir.rate, `${interestRatePath}.rate`),
          accrual_start_date: damlDateToDateString(ir.accrual_start_date, `${interestRatePath}.accrual_start_date`),
          ...(accrualEndDate !== undefined ? { accrual_end_date: accrualEndDate } : {}),
        };
      });
      const requiredEnum = <T extends string>(field: string, read: (constructor: string, path: string) => T): T => {
        const fieldPath = mechanismField(field);
        const constructor = safeString(value[field], fieldPath);
        if (!constructor) {
          throw new OcpValidationError(fieldPath, `${field} is required for a note`, {
            code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
            receivedValue: value[field],
          });
        }
        return read(constructor, fieldPath);
      };
      const conversionDiscount = optionalNumericFromDaml(
        value.conversion_discount,
        mechanismField('conversion_discount')
      );
      const valuationCap = optionalMonetaryFromDaml(
        value.conversion_valuation_cap,
        mechanismField('conversion_valuation_cap')
      );
      const exitMultiple = optionalExitMultipleFromDaml(value.exit_multiple, mechanismField('exit_multiple'));
      const capitalizationDefinition = optionalDescription(value.capitalization_definition);
      const capitalizationRules = optionalCapitalizationRulesFromDaml(
        value.capitalization_definition_rules,
        mechanismField('capitalization_definition_rules')
      );
      return {
        type: 'CONVERTIBLE_NOTE_CONVERSION',
        interest_rates: interestRates,
        day_count_convention: requiredEnum('day_count_convention', (c, path) =>
          ocfEnumValue('OcfDayCountType', c, path)
        ),
        interest_payout: requiredEnum('interest_payout', (c, path) => ocfEnumValue('OcfInterestPayoutType', c, path)),
        interest_accrual_period: requiredEnum('interest_accrual_period', (c, path) =>
          ocfEnumValue('OcfAccrualPeriodType', c, path)
        ),
        compounding_type: requiredEnum('compounding_type', (c, path) => ocfEnumValue('OcfCompoundingType', c, path)),
        ...(conversionDiscount !== undefined ? { conversion_discount: conversionDiscount } : {}),
        ...(valuationCap !== undefined ? { conversion_valuation_cap: valuationCap } : {}),
        ...(capitalizationDefinition !== undefined ? { capitalization_definition: capitalizationDefinition } : {}),
        ...(capitalizationRules !== undefined ? { capitalization_definition_rules: capitalizationRules } : {}),
        ...(exitMultiple !== undefined ? { exit_multiple: exitMultiple } : {}),
        ...(value.conversion_mfn !== null && value.conversion_mfn !== undefined
          ? { conversion_mfn: Boolean(value.conversion_mfn) }
          : {}),
      };
    }
    case 'OcfConvMechCustom': {
      if (typeof value.custom_conversion_description !== 'string') {
        throw new OcpValidationError(
          mechanismField('custom_conversion_description'),
          'Required for CUSTOM_CONVERSION',
          { code: OcpErrorCodes.REQUIRED_FIELD_MISSING }
        );
      }
      return {
        type: 'CUSTOM_CONVERSION',
        custom_conversion_description: value.custom_conversion_description,
      };
    }
    default:
      throw new OcpParseError(`Unknown convertible conversion mechanism tag: ${String(tag)}`, {
        source: mechanismField('tag'),
        code: OcpErrorCodes.UNKNOWN_ENUM_VALUE,
      });
  }
}

function warrantMechanismFromDaml(m: unknown, mechanismPath: string): WarrantConversionMechanism {
  if (!m || typeof m !== 'object') {
    throw new OcpValidationError(mechanismPath, 'Invalid warrant mechanism: expected object', {
      code: OcpErrorCodes.INVALID_TYPE,
      expectedType: 'object',
      receivedValue: m,
    });
  }
  const mObj = m as Record<string, unknown>;
  const tag = typeof mObj.tag === 'string' ? mObj.tag : typeof m === 'string' ? m : '';
  const value =
    'value' in mObj && typeof mObj.value === 'object' && mObj.value ? (mObj.value as Record<string, unknown>) : {};

  switch (tag) {
    case 'OcfWarrantMechanismPercentCapitalization': {
      const capitalizationRules = optionalCapitalizationRulesFromDaml(
        value.capitalization_definition_rules,
        `${mechanismPath}.capitalization_definition_rules`
      );
      return {
        type: 'FIXED_PERCENT_OF_CAPITALIZATION_CONVERSION',
        converts_to_percent: numericFromDaml(value.converts_to_percent, `${mechanismPath}.converts_to_percent`),
        ...(value.capitalization_definition && typeof value.capitalization_definition === 'string'
          ? { capitalization_definition: value.capitalization_definition }
          : {}),
        ...(capitalizationRules ? { capitalization_definition_rules: capitalizationRules } : {}),
      };
    }
    case 'OcfWarrantMechanismFixedAmount':
      return {
        type: 'FIXED_AMOUNT_CONVERSION',
        converts_to_quantity: numericFromDaml(value.converts_to_quantity, `${mechanismPath}.converts_to_quantity`),
      };
    case 'OcfWarrantMechanismValuationBased': {
      const capitalizationRules = optionalCapitalizationRulesFromDaml(
        value.capitalization_definition_rules,
        `${mechanismPath}.capitalization_definition_rules`
      );
      const valuationAmount = optionalMonetaryFromDaml(value.valuation_amount, `${mechanismPath}.valuation_amount`);
      if (typeof value.valuation_type !== 'string' || !value.valuation_type) {
        throw new OcpValidationError(
          `${mechanismPath}.valuation_type`,
          'Warrant valuation_type is required and must be a non-empty string',
          { code: OcpErrorCodes.REQUIRED_FIELD_MISSING, expectedType: 'string', receivedValue: value.valuation_type }
        );
      }
      return {
        type: 'VALUATION_BASED_CONVERSION',
        valuation_type: ocfEnumValue(
          'OcfValuationBasedFormulaType',
          value.valuation_type,
          `${mechanismPath}.valuation_type`
        ),
        ...(valuationAmount ? { valuation_amount: valuationAmount } : {}),
        ...(value.capitalization_definition && typeof value.capitalization_definition === 'string'
          ? { capitalization_definition: value.capitalization_definition }
          : {}),
        ...(capitalizationRules ? { capitalization_definition_rules: capitalizationRules } : {}),
      };
    }
    case 'OcfWarrantMechanismPpsBased': {
      const discountPercentage = optionalNumericFromDaml(
        value.discount_percentage,
        `${mechanismPath}.discount_percentage`
      );
      const discountAmount = optionalMonetaryFromDaml(value.discount_amount, `${mechanismPath}.discount_amount`);
      if (typeof value.description !== 'string') {
        throw new OcpValidationError(
          `${mechanismPath}.description`,
          'Warrant share price mechanism description is required',
          { code: OcpErrorCodes.REQUIRED_FIELD_MISSING, expectedType: 'string', receivedValue: value.description }
        );
      }
      return {
        type: 'PPS_BASED_CONVERSION',
        description: value.description,
        ...(typeof value.discount === 'boolean' ? { discount: value.discount } : {}),
        ...(discountPercentage !== undefined ? { discount_percentage: discountPercentage } : {}),
        ...(discountAmount ? { discount_amount: discountAmount } : {}),
      };
    }
    case 'OcfWarrantMechanismCustom':
      if (typeof value.custom_conversion_description !== 'string') {
        throw new OcpValidationError(
          `${mechanismPath}.custom_conversion_description`,
          'Warrant custom conversion description is required',
          {
            code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
            expectedType: 'string',
            receivedValue: value.custom_conversion_description,
          }
        );
      }
      return {
        type: 'CUSTOM_CONVERSION',
        custom_conversion_description: value.custom_conversion_description,
      };
    default:
      throw new OcpParseError(`Unknown warrant mechanism: ${tag}`, {
        source: `${mechanismPath}.tag`,
        code: OcpErrorCodes.UNKNOWN_ENUM_VALUE,
      });
  }
}

/** A Daml `OcfRatio` (`numerator`, `denominator` Numerics) as the OCF ratio of normalized decimal strings. */
function ratioFromDaml(raw: unknown): { numerator: string; denominator: string } | undefined {
  if (!isRecord(raw)) return undefined;
  const { numerator, denominator } = raw;
  const numStr =
    typeof numerator === 'string' ? numerator : typeof numerator === 'number' ? numerator.toString() : null;
  const denStr =
    typeof denominator === 'string' ? denominator : typeof denominator === 'number' ? denominator.toString() : null;
  if (numStr === null || denStr === null) return undefined;
  return { numerator: normalizeNumericString(numStr), denominator: normalizeNumericString(denStr) };
}

function ratioMechanismFromDaml(
  mechRaw: unknown,
  mechanismPath: string
): StockClassConversionRight['conversion_mechanism'] {
  if (!mechRaw || typeof mechRaw !== 'object' || Array.isArray(mechRaw)) {
    throw new OcpValidationError(mechanismPath, 'OcfRightStockClass requires a ratio conversion mechanism record', {
      code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
      receivedValue: mechRaw,
    });
  }
  const mechanism = mechRaw as Record<string, unknown>;

  const ratio = ratioFromDaml(mechanism.ratio);
  if (!ratio) {
    throw new OcpValidationError(`${mechanismPath}.ratio`, 'OcfRightStockClass with ratio conversion requires ratio', {
      code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
    });
  }

  const conversion_price = damlMonetaryToNativeWithValidation(
    mechanism.conversion_price,
    `${mechanismPath}.conversion_price`
  );
  if (!conversion_price) {
    throw new OcpValidationError(
      `${mechanismPath}.conversion_price`,
      'OcfRightStockClass with ratio conversion requires conversion_price',
      { code: OcpErrorCodes.REQUIRED_FIELD_MISSING }
    );
  }

  const roundingType = ocfEnumValue(
    'OcfRoundingType',
    String(mechanism.rounding_type),
    `${mechanismPath}.rounding_type`
  );
  return { type: 'RATIO_CONVERSION', ratio, conversion_price, rounding_type: roundingType };
}

/** The DAML `OcfAnyConversionRight` of a convertible's or a warrant's trigger as the OCF right it holds. */
export function conversionRightFromDaml(right: unknown, rightPath: string): ConversionTriggerRight {
  if (right === null || right === undefined) {
    throw new OcpValidationError(rightPath, 'A conversion_right is required', {
      code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
      expectedType: 'object with tag and value',
      receivedValue: right,
    });
  }
  if (!isRecord(right)) {
    throw new OcpValidationError(rightPath, 'Invalid conversion_right', {
      code: OcpErrorCodes.SCHEMA_MISMATCH,
      expectedType: 'object with tag and value',
      receivedValue: right,
    });
  }
  const { tag, value } = right;
  if (typeof tag !== 'string' || tag === '' || !isRecord(value)) {
    throw new OcpValidationError(rightPath, 'Invalid conversion_right: missing tag/value', {
      code: OcpErrorCodes.INVALID_TYPE,
      receivedValue: right,
    });
  }

  const mechanismPath = `${rightPath}.conversion_mechanism`;
  const target = {
    ...(typeof value.converts_to_future_round === 'boolean'
      ? { converts_to_future_round: value.converts_to_future_round }
      : {}),
    ...(typeof value.converts_to_stock_class_id === 'string' && value.converts_to_stock_class_id.length > 0
      ? { converts_to_stock_class_id: value.converts_to_stock_class_id }
      : {}),
  };
  switch (tag) {
    case 'OcfRightConvertible':
      return {
        type: 'CONVERTIBLE_CONVERSION_RIGHT',
        conversion_mechanism: convertibleMechanismFromDaml(value.conversion_mechanism, mechanismPath),
        ...target,
      };
    case 'OcfRightWarrant':
      return {
        type: 'WARRANT_CONVERSION_RIGHT',
        conversion_mechanism: warrantMechanismFromDaml(value.conversion_mechanism, mechanismPath),
        ...target,
      };
    case 'OcfRightStockClass':
      return {
        type: 'STOCK_CLASS_CONVERSION_RIGHT',
        conversion_mechanism: ratioMechanismFromDaml(value.conversion_mechanism, mechanismPath),
        ...target,
      };
    default:
      throw new OcpParseError(`Unknown conversion_right tag: "${tag}"`, {
        source: `${rightPath}.tag`,
        code: OcpErrorCodes.UNKNOWN_ENUM_VALUE,
      });
  }
}
