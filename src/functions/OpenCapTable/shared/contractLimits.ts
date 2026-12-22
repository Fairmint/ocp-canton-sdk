import { OcpErrorCodes, OcpValidationError } from '../../../errors';
import { compareDecimalStrings } from '../../../utils/numeric10';
import { isRecord } from '../../../utils/typeConversions';
import type { OcfEditableEntityType } from '../capTable/entityTypes';

/**
 * The few values the OCF schema allows and the OpenCapTable contract does not store.
 *
 * The ledger refuses these with an error that names no field, and one refused record fails its whole transaction, so
 * the writers refuse them first and name the field. Every rule repeats a check of one record's own values in the DAML
 * source: nothing here is stricter than the contract, and a contract version that drops a limit should drop it here.
 * Rules the OCF schema or a converter already applies are not repeated.
 */

/** Refuse a schema-valid value that the contract would reject. */
function cannotStore(fieldPath: string, what: string, receivedValue?: unknown): never {
  throw new OcpValidationError(fieldPath, `The contract cannot store ${what}`, {
    code: OcpErrorCodes.OUT_OF_RANGE,
    classification: 'contract_limit',
    receivedValue,
  });
}

/** A check of one present value in a DAML payload. `path` is the OCF path of the value. */
type Check = (value: unknown, path: string) => void;

const asRecord = (value: unknown): Readonly<Record<string, unknown>> => (isRecord(value) ? value : {});

/** Generated names that clash with a Daml keyword end in an underscore. */
const ocfFieldName = (damlName: string): string => damlName.replace(/_$/, '');

/** Check the named fields that are present. */
const fields =
  (checks: Readonly<Record<string, Check>>): Check =>
  (value, path) => {
    const record = asRecord(value);
    for (const [name, check] of Object.entries(checks)) {
      const item = record[name];
      if (item !== null && item !== undefined) check(item, `${path}.${ocfFieldName(name)}`);
    }
  };

const each =
  (check: Check): Check =>
  (value, path) => {
    if (Array.isArray(value)) value.forEach((item, index) => check(item, `${path}[${index}]`));
  };

/** Check the payload of a DAML variant, whatever its constructor. */
const variant =
  (check: Check): Check =>
  (value, path) =>
    check(asRecord(value).value, path);

const id: Check = (value, path) => {
  if (value === '') cannotStore(path, 'an empty identifier', value);
};

const decimal =
  (accepts: (value: string) => boolean, what: string): Check =>
  (value, path) => {
    if (typeof value === 'string' && !accepts(value)) cannotStore(path, what, value);
  };

/** A stock event of fewer than no shares would let later events create shares. */
const shares = decimal((value) => compareDecimalStrings(value, '0') >= 0, 'a negative number of shares');
const splitTerm = decimal(
  (value) => compareDecimalStrings(value, '0') > 0,
  'a split ratio term at or below 0: the register divides by the ratio'
);

const MAX_DAML_INT = 2n ** 63n - 1n;

/** A whole number that the converters wrote from a JavaScript number, so one of 1e21 or more has an exponent. */
const wholeNumber: Check = (value, path) => {
  if (typeof value !== 'string') return;
  const fits = /^-?\d+$/.test(value) && BigInt(value) <= MAX_DAML_INT && BigInt(value) >= -MAX_DAML_INT - 1n;
  if (!fits) cannotStore(path, 'a whole number that does not fit in 64 bits', value);
};

const wholeNumberFrom =
  (minimum: bigint): Check =>
  (value, path) => {
    wholeNumber(value, path);
    if (typeof value === 'string' && BigInt(value) < minimum) {
      cannotStore(path, `a whole number below ${minimum} here`, value);
    }
  };

const vestingPeriod = fields({
  length_: wholeNumberFrom(0n),
  occurrences: wholeNumberFrom(1n),
  cliff_installment: wholeNumberFrom(0n),
});

const vestingConditions = each(fields({ id, trigger: variant(fields({ period: variant(vestingPeriod) })) }));

const LIMITS: Readonly<Partial<Record<OcfEditableEntityType, Check>>> = {
  convertibleIssuance: fields({ stakeholder_id: id, seniority: wholeNumber }),
  equityCompensationIssuance: fields({
    stakeholder_id: id,
    termination_exercise_windows: each(fields({ period: wholeNumber })),
  }),
  issuerAuthorizedSharesAdjustment: fields({ issuer_id: id }),
  stakeholderRelationshipChangeEvent: fields({ stakeholder_id: id }),
  stakeholderStatusChangeEvent: fields({ stakeholder_id: id }),
  stockCancellation: fields({ quantity: shares }),
  stockClassAuthorizedSharesAdjustment: fields({ stock_class_id: id }),
  stockClassConversionRatioAdjustment: fields({ stock_class_id: id }),
  stockClassSplit: fields({
    stock_class_id: id,
    split_ratio: fields({ numerator: splitTerm, denominator: splitTerm }),
  }),
  stockConversion: fields({ quantity_converted: shares }),
  stockIssuance: fields({ stakeholder_id: id, stock_class_id: id, quantity: shares }),
  stockPlan: fields({ stock_class_ids: each(id) }),
  stockPlanPoolAdjustment: fields({ stock_plan_id: id }),
  stockPlanReturnToPool: fields({ stock_plan_id: id }),
  stockRepurchase: fields({ quantity: shares }),
  stockTransfer: fields({ quantity: shares }),
  vestingTerms: fields({ vesting_conditions: vestingConditions }),
  warrantIssuance: fields({ stakeholder_id: id }),
};

/** The identifiers every record holds that has them. A return to pool names its security without resolving it. */
const IDENTIFIERS = fields({
  id,
  resulting_security_id: id,
  resulting_security_ids: each(id),
  security_id: id,
  security_ids: each(id),
});
const RETURN_TO_POOL_IDENTIFIERS = fields({ id });

/** Refuse a DAML payload that the contract would reject for a value in this one record, naming the OCF field. */
export function assertContractCanStore(entityType: OcfEditableEntityType, damlData: unknown): void {
  const identifiers = entityType === 'stockPlanReturnToPool' ? RETURN_TO_POOL_IDENTIFIERS : IDENTIFIERS;
  identifiers(damlData, entityType);
  LIMITS[entityType]?.(damlData, entityType);
}
