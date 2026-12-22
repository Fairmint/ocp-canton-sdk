import { OcpErrorCodes, OcpValidationError } from '../../../errors';
import { compareDecimalStrings, compareDecimalSum } from '../../../utils/numeric10';
import { isRecord } from '../../../utils/typeConversions';
import type { OcfEntityType } from '../capTable/batchTypes';

/**
 * The limits the v34 contract puts on values the OCF schema allows.
 *
 * The ledger refuses these with an error that names no field, and one refused record fails its whole batch, so the
 * writers refuse them first and name the field. Every rule repeats a template check, or a whole-book check that reads
 * one record only, of the v34 DAML source: nothing here is stricter than the contract, and a contract version that
 * drops a limit should drop it here. Rules the OCF schema or a converter already applies are not repeated.
 */

/** Refuse a schema-valid value that the v34 contract would reject. */
export function v34CannotStore(fieldPath: string, what: string, receivedValue?: unknown): never {
  throw new OcpValidationError(fieldPath, `The v34 contract cannot store ${what}`, {
    code: OcpErrorCodes.OUT_OF_RANGE,
    classification: 'v34_contract_limit',
    receivedValue,
  });
}

/** A check of one present value in a DAML payload. `path` is the OCF path of the value. */
type Check = (value: unknown, path: string) => void;
type DamlRecord = Readonly<Record<string, unknown>>;

const isPresent = (value: unknown): boolean => value !== null && value !== undefined;
const asRecord = (value: unknown): DamlRecord => (isRecord(value) ? value : {});
const asList = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);
const asText = (value: unknown): string => (typeof value === 'string' ? value : '');

/** A date the converters already wrote as midnight UTC, so that text order is date order. Absent is `''`. */
const damlTime = (record: DamlRecord, field: string): string => asText(record[field]);

/** Generated names that clash with a Daml keyword end in an underscore. */
const ocfFieldName = (damlName: string): string => damlName.replace(/_$/, '');

const decimal =
  (accepts: (value: string) => boolean, what: string): Check =>
  (value, path) => {
    if (typeof value === 'string' && !accepts(value)) v34CannotStore(path, what, value);
  };

const positive = decimal((value) => compareDecimalStrings(value, '0') > 0, 'a number at or below 0 here');
const nonNegative = decimal((value) => compareDecimalStrings(value, '0') >= 0, 'a negative number here');
const positivePercent = decimal(
  (value) => compareDecimalStrings(value, '0') > 0 && compareDecimalStrings(value, '1') <= 0,
  'a percentage outside "above 0, up to 1" here'
);
const discountBelowOne = decimal(
  (value) => compareDecimalStrings(value, '0') >= 0 && compareDecimalStrings(value, '1') < 0,
  'a conversion discount outside "0 up to, not including, 1"'
);

const MAX_DAML_INT = 2n ** 63n - 1n;

/** A whole number that the converters wrote from a JavaScript number, so one of 1e21 or more has an exponent. */
const damlInt: Check = (value, path) => {
  if (typeof value !== 'string') return;
  const isStorable = /^-?\d+$/.test(value) && BigInt(value) <= MAX_DAML_INT && BigInt(value) >= -MAX_DAML_INT - 1n;
  if (!isStorable) v34CannotStore(path, 'a whole number that does not fit in 64 bits', value);
};

const allOf =
  (...checks: readonly Check[]): Check =>
  (value, path) => {
    for (const check of checks) check(value, path);
  };

/** Check the named fields that are present. */
const fields =
  (checks: Readonly<Record<string, Check>>): Check =>
  (value, path) => {
    const record = asRecord(value);
    for (const [name, check] of Object.entries(checks)) {
      if (isPresent(record[name])) check(record[name], `${path}.${ocfFieldName(name)}`);
    }
  };

const each =
  (check: Check): Check =>
  (value, path) => {
    asList(value).forEach((item, index) => check(item, `${path}[${index}]`));
  };

const notEmpty: Check = (value, path) => {
  if (asList(value).length === 0) v34CannotStore(path, 'an empty list here', value);
};

/** Check the payload of a DAML variant by its constructor. */
const variant =
  (checks: Readonly<Record<string, Check>>): Check =>
  (value, path) => {
    const { tag, value: payload } = asRecord(value);
    checks[asText(tag)]?.(payload, path);
  };

const monetary = fields({ amount: nonNegative });
const positiveMonetary = fields({ amount: positive });
const ratio = fields({ numerator: positive, denominator: positive });
const initialShares = variant({ OcfInitialSharesNumeric: nonNegative });

/** The country codes the contract knows. The schema allows any two capital letters. */
const COUNTRY_CODES = new Set(
  (
    'AF AX AL DZ AS AD AO AI AQ AG AR AM AW AU AT AZ BS BH BD BB BY BE BZ BJ BM BT BO BQ BA BW BV BR IO BN BG BF BI CV ' +
    'KH CM CA KY CF TD CL CN CX CC CO KM CG CD CK CR CI HR CU CW CY CZ DK DJ DM DO EC EG SV GQ ER EE SZ ET FK FO FJ FI ' +
    'FR GF PF TF GA GM GE DE GH GI GR GL GD GP GU GT GG GN GW GY HT HM VA HN HK HU IS IN ID IR IQ IE IM IL IT JM JP JE ' +
    'JO KZ KE KI KP KR KW KG LA LV LB LS LR LY LI LT LU MO MG MW MY MV ML MT MH MQ MR MU YT MX FM MD MC MN ME MS MA MZ ' +
    'MM NA NR NP NL NC NZ NI NE NG NU NF MK MP NO OM PK PW PS PA PG PY PE PH PN PL PT PR QA RE RO RU RW BL SH KN LC MF ' +
    'PM VC WS SM ST SA SN RS SC SL SG SX SK SI SB SO ZA GS SS ES LK SD SR SJ SE CH SY TW TJ TZ TH TL TG TK TO TT TN TR ' +
    'TM TC TV UG UA AE GB US UM UY UZ VU VE VN VG VI WF EH YE ZM ZW'
  ).split(' ')
);

const country: Check = (value, path) => {
  if (!COUNTRY_CODES.has(asText(value))) v34CannotStore(path, 'a country code outside ISO 3166-1', value);
};
const withCountry = fields({ country });

const reachable: Check = (value, path) => {
  const { phone_numbers, emails } = asRecord(value);
  if (asList(phone_numbers).length === 0 && asList(emails).length === 0) {
    v34CannotStore(path, 'contact details with neither a phone number nor an email', value);
  }
};

const vestingTotalWithin = (quantity: unknown, vestings: unknown, path: string): void => {
  const amounts = asList(vestings).map((vesting) => asText(asRecord(vesting).amount));
  if (typeof quantity === 'string' && compareDecimalSum(amounts, quantity) > 0) {
    v34CannotStore(`${path}.vestings`, `vestings that add up to more than the quantity ${quantity}`);
  }
};

const notBeforeIssuance = (issuance: DamlRecord, field: string, path: string): void => {
  const expiration = damlTime(issuance, field);
  if (expiration !== '' && expiration < damlTime(issuance, 'date')) {
    v34CannotStore(`${path}.${field}`, 'an expiration before the issuance date', expiration);
  }
};

/** Every period must end on or after its start, and before the next one starts. */
const interestRates: Check = (value, path) => {
  const periods = asList(value)
    .map((item, index) => ({
      start: damlTime(asRecord(item), 'accrual_start_date'),
      end: damlTime(asRecord(item), 'accrual_end_date'),
      periodPath: `${path}[${index}]`,
    }))
    .sort((a, b) => a.start.localeCompare(b.start));
  periods.forEach(({ start, end, periodPath }, index) => {
    if (end !== '' && end < start) {
      v34CannotStore(`${periodPath}.accrual_end_date`, 'an interest period that ends before it starts', end);
    }
    const previous = periods[index - 1];
    if (previous && (previous.start >= start || previous.end >= start)) {
      v34CannotStore(`${periodPath}.accrual_start_date`, 'interest periods that share a day', start);
    }
  });
};

const noteOrSafe = fields({
  interest_rates: interestRates,
  conversion_discount: discountBelowOne,
  conversion_valuation_cap: monetary,
  exit_multiple: ratio,
});
const percentOfCapitalization = fields({ converts_to_percent: positivePercent });
const fixedAmount = fields({ converts_to_quantity: positive });

const convertibleRight = fields({
  conversion_mechanism: variant({
    OcfConvMechSAFE: noteOrSafe,
    OcfConvMechNote: noteOrSafe,
    OcfConvMechPercentCapitalization: percentOfCapitalization,
    OcfConvMechFixedAmount: fixedAmount,
  }),
});

const warrantRight = fields({
  conversion_mechanism: variant({
    OcfWarrantMechanismPercentCapitalization: percentOfCapitalization,
    OcfWarrantMechanismFixedAmount: fixedAmount,
    OcfWarrantMechanismPpsBased: fields({ discount_percentage: positivePercent, discount_amount: monetary }),
    OcfWarrantMechanismValuationBased: allOf(fields({ valuation_amount: monetary }), (value, path) => {
      if (!isPresent(asRecord(value).valuation_amount)) {
        v34CannotStore(`${path}.valuation_amount`, 'a warrant valuation without its amount, even an ACTUAL one');
      }
    }),
  }),
});

/** The DAML record keeps the ratio mechanism's fields on the right itself. */
const stockClassRight: Check = (value, path) => {
  fields({ ratio, conversion_price: monetary })(value, `${path}.conversion_mechanism`);
};

const conversionTriggers =
  (right: Check, expiration = ''): Check =>
  (value, path) => {
    const seen = new Set<unknown>();
    asList(value).forEach((item, index) => {
      const triggerPath = `${path}[${index}]`;
      const trigger = asRecord(item);
      if (seen.has(trigger.trigger_id)) {
        v34CannotStore(`${triggerPath}.trigger_id`, 'two triggers with the same id', trigger.trigger_id);
      }
      seen.add(trigger.trigger_id);
      const end = damlTime(trigger, 'end_date');
      if (end !== '' && end < damlTime(trigger, 'start_date')) {
        v34CannotStore(`${triggerPath}.end_date`, 'a trigger range that ends before it starts', end);
      }
      for (const field of ['trigger_date', 'end_date']) {
        const date = damlTime(trigger, field);
        if (expiration !== '' && date > expiration) {
          v34CannotStore(`${triggerPath}.${field}`, 'a trigger date after the warrant expires', date);
        }
      }
      right(trigger.conversion_right, `${triggerPath}.conversion_right`);
    });
  };

const positiveQuantity = fields({ quantity: positive });

const equityCompensationIssuance: Check = (value, path) => {
  // The contract does not limit the quantity itself.
  fields({
    exercise_price: monetary,
    base_price: monetary,
    termination_exercise_windows: each(fields({ period: allOf(damlInt, nonNegative) })),
  })(value, path);
  const issuance = asRecord(value);
  vestingTotalWithin(issuance.quantity, issuance.vestings, path);
  notBeforeIssuance(issuance, 'expiration_date', path);
};

const warrantIssuance: Check = (value, path) => {
  // The contract limits neither the quantity nor the exercise price.
  const issuance = asRecord(value);
  fields({
    purchase_price: monetary,
    exercise_triggers: conversionTriggers(
      variant({
        OcfRightConvertible: convertibleRight,
        OcfRightWarrant: warrantRight,
        OcfRightStockClass: stockClassRight,
      }),
      damlTime(issuance, 'warrant_expiration_date')
    ),
  })(value, path);
  const quantityIsUpperBound =
    issuance.quantity_source === 'OcfQuantityInstrumentFixed' ||
    issuance.quantity_source === 'OcfQuantityInstrumentMax';
  if (quantityIsUpperBound) vestingTotalWithin(issuance.quantity, issuance.vestings, path);
  notBeforeIssuance(issuance, 'warrant_expiration_date', path);
};

const stockIssuance: Check = (value, path) => {
  // The contract does not check cost_basis.
  fields({ quantity: positive, share_price: monetary })(value, path);
  const issuance = asRecord(value);
  vestingTotalWithin(issuance.quantity, issuance.vestings, path);
};

const vestingPeriod = fields({ length_: positive });

const V34_LIMITS: Readonly<Partial<Record<OcfEntityType, Check>>> = {
  convertibleCancellation: fields({ amount: positiveMonetary }),
  convertibleConversion: fields({ quantity_converted: positive, resulting_security_ids: notEmpty }),
  convertibleIssuance: fields({
    investment_amount: monetary,
    seniority: damlInt,
    conversion_triggers: conversionTriggers(convertibleRight),
  }),
  convertibleTransfer: fields({ amount: positiveMonetary }),
  equityCompensationCancellation: positiveQuantity,
  // Unlike the other reductions, an exercise of 0 is stored, and so is one without resulting securities.
  equityCompensationExercise: fields({ quantity: nonNegative }),
  equityCompensationIssuance,
  equityCompensationRelease: fields({ quantity: positive, release_price: monetary, resulting_security_ids: notEmpty }),
  equityCompensationRepricing: fields({ new_exercise_price: monetary }),
  equityCompensationTransfer: positiveQuantity,
  issuer: fields({
    country_of_formation: country,
    address: withCountry,
    tax_ids: each(withCountry),
    initial_shares_authorized: initialShares,
  }),
  issuerAuthorizedSharesAdjustment: fields({ new_shares_authorized: nonNegative }),
  stakeholder: fields({
    addresses: each(withCountry),
    tax_ids: each(withCountry),
    primary_contact: reachable,
    contact_info: reachable,
  }),
  stockCancellation: positiveQuantity,
  stockClass: fields({
    initial_shares_authorized: initialShares,
    votes_per_share: nonNegative,
    seniority: nonNegative,
    par_value: monetary,
    price_per_share: monetary,
    liquidation_preference_multiple: nonNegative,
    participation_cap_multiple: nonNegative,
    conversion_rights: each(stockClassRight),
  }),
  stockClassAuthorizedSharesAdjustment: fields({ new_shares_authorized: nonNegative }),
  stockClassConversionRatioAdjustment: fields({
    new_ratio_conversion_mechanism: fields({ ratio, conversion_price: monetary }),
  }),
  stockClassSplit: fields({ split_ratio: ratio }),
  stockConversion: fields({ quantity_converted: positive, resulting_security_ids: notEmpty }),
  stockIssuance,
  stockPlan: fields({ initial_shares_reserved: nonNegative }),
  stockPlanPoolAdjustment: fields({ shares_reserved: nonNegative }),
  stockPlanReturnToPool: positiveQuantity,
  stockReissuance: fields({ resulting_security_ids: notEmpty }),
  stockRepurchase: fields({ quantity: positive, price: monetary }),
  stockTransfer: positiveQuantity,
  valuation: fields({ price_per_share: monetary }),
  vestingAcceleration: positiveQuantity,
  vestingTerms: fields({
    vesting_conditions: each(
      fields({
        portion: fields({ numerator: nonNegative, denominator: positive }),
        trigger: variant({
          OcfVestingScheduleRelativeTrigger: fields({
            period: variant({ OcfVestingPeriodDays: vestingPeriod, OcfVestingPeriodMonths: vestingPeriod }),
          }),
        }),
      })
    ),
  }),
  warrantCancellation: positiveQuantity,
  warrantExercise: fields({ resulting_security_ids: notEmpty }),
  warrantIssuance,
  warrantTransfer: positiveQuantity,
};

/**
 * The contract refuses an empty text in every field except these: it reads neither a financing's name nor the trigger
 * it keeps inside a stock class conversion right.
 */
const isUncheckedText = (entityType: OcfEntityType, field: string): boolean =>
  field === 'conversion_trigger' || (entityType === 'financing' && field === 'name');

function refuseEmptyText(entityType: OcfEntityType, value: unknown, path: string): void {
  if (value === '') v34CannotStore(path, 'an empty text here', value);
  if (Array.isArray(value)) {
    value.forEach((item, index) => refuseEmptyText(entityType, item, `${path}[${index}]`));
  } else if (isRecord(value)) {
    const isVariant = 'tag' in value;
    for (const [field, item] of Object.entries(value)) {
      if (isUncheckedText(entityType, field)) continue;
      refuseEmptyText(entityType, item, isVariant ? path : `${path}.${ocfFieldName(field)}`);
    }
  }
}

/** Refuse a DAML payload that the v34 contract would reject for a value in this one record, naming the OCF field. */
export function assertV34CanStore(entityType: OcfEntityType, damlData: unknown): void {
  refuseEmptyText(entityType, damlData, entityType);
  V34_LIMITS[entityType]?.(damlData, entityType);
}
