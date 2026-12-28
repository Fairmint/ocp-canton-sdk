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

/** Check every one of several things about a value. */
const all =
  (...checks: readonly Check[]): Check =>
  (value, path) =>
    checks.forEach((check) => check(value, path));

/** Check a record that the payload holds as it is or as the content of a variant. */
const content =
  (check: Check): Check =>
  (value, path) => {
    const record = asRecord(value);
    check('tag' in record && 'value' in record ? record.value : value, path);
  };

/** Refuse a period that ends before the day it starts. The payload's dates sort as text. */
const period =
  (start: string, end: string, what: string): Check =>
  (value, path) => {
    const { [start]: from, [end]: to } = asRecord(value);
    if (typeof from === 'string' && typeof to === 'string' && to < from) {
      cannotStore(`${path}.${end}`, `${what} that ends before it starts`, to);
    }
  };

const quotient = fields({
  denominator: decimal((value) => compareDecimalStrings(value, '0') !== 0, 'a fraction over zero'),
});

const conversionRight = content(
  fields({
    conversion_mechanism: content(
      fields({
        ratio: quotient,
        exit_multiple: quotient,
        interest_rates: each(period('accrual_start_date', 'accrual_end_date', 'an interest period')),
      })
    ),
  })
);

const uniqueTriggerIds: Check = (value, path) => {
  const seen = new Set<unknown>();
  if (!Array.isArray(value)) return;
  value.forEach((trigger, index) => {
    const { trigger_id: triggerId } = asRecord(trigger);
    if (seen.has(triggerId)) cannotStore(`${path}[${index}].trigger_id`, 'two triggers with one ID', triggerId);
    seen.add(triggerId);
  });
};

const conversionTriggers = all(
  uniqueTriggerIds,
  each(all(fields({ conversion_right: conversionRight }), period('start_date', 'end_date', 'a range')))
);

/** OCF: a right "from one Stock Class into another Stock Class". */
const convertsIntoAnother: Check = (value, path) => {
  const { id: classId, conversion_rights: rights } = asRecord(value);
  if (!Array.isArray(rights)) return;
  rights.forEach((right, index) => {
    if (asRecord(right).converts_to_stock_class_id === classId) {
      cannotStore(
        `${path}.conversion_rights[${index}].converts_to_stock_class_id`,
        'a class that converts into itself',
        classId
      );
    }
  });
};

/** Why a document's path is not one inside a ZIP archive, or its URI none; `undefined` for a good one. */
export function documentLocationProblem(field: 'path' | 'uri', value: string): string | undefined {
  if (field === 'path') {
    return /^(?:$|[/\\]|[A-Za-z]:[/\\])/.test(value) ? 'a path that is empty or not relative' : undefined;
  }
  return /^[A-Za-z][A-Za-z0-9+.-]*:/.test(value) ? undefined : 'a URI without a scheme';
}

const documentLocation =
  (field: 'path' | 'uri'): Check =>
  (value, path) => {
    const problem = typeof value === 'string' ? documentLocationProblem(field, value) : undefined;
    if (problem !== undefined) cannotStore(path, problem, value);
  };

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

const vestingConditions = each(
  fields({ id, portion: quotient, trigger: variant(fields({ period: variant(vestingPeriod) })) })
);

/** OCF counts shares from 1 and includes both ends of a range, and a number names one share. */
const shareNumbers: Check = (value, path) => {
  if (!Array.isArray(value)) return;
  const ranges = value.map((range, index) => {
    const { starting_share_number: start, ending_share_number: end } = asRecord(range);
    for (const [name, number] of Object.entries({ starting_share_number: start, ending_share_number: end })) {
      if (typeof number !== 'string' || !/^[1-9]\d*$/.test(number)) {
        cannotStore(`${path}[${index}].${name}`, 'a share number that is not a whole number of at least 1', number);
      }
    }
    const [from, to] = [BigInt(start as string), BigInt(end as string)];
    if (to < from) cannotStore(`${path}[${index}].ending_share_number`, 'a range that ends before it starts', end);
    return { from, to, index };
  });
  ranges.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
  ranges.forEach(({ from, index }, i) => {
    const before = ranges[i - 1];
    if (before !== undefined && from <= before.to) {
      cannotStore(`${path}[${index}]`, 'ranges of share numbers that overlap', String(from));
    }
  });
};

const LIMITS: Readonly<Partial<Record<OcfEditableEntityType, Check>>> = {
  convertibleIssuance: fields({ stakeholder_id: id, seniority: wholeNumber, conversion_triggers: conversionTriggers }),
  document: fields({ path: documentLocation('path'), uri: documentLocation('uri') }),
  equityCompensationIssuance: fields({
    stakeholder_id: id,
    termination_exercise_windows: each(fields({ period: wholeNumber })),
  }),
  issuerAuthorizedSharesAdjustment: fields({ issuer_id: id }),
  stakeholderRelationshipChangeEvent: fields({ stakeholder_id: id }),
  stakeholderStatusChangeEvent: fields({ stakeholder_id: id }),
  stockCancellation: fields({ quantity: shares }),
  stockClass: all(fields({ conversion_rights: each(conversionRight) }), convertsIntoAnother),
  stockClassAuthorizedSharesAdjustment: fields({ stock_class_id: id }),
  stockClassConversionRatioAdjustment: fields({
    stock_class_id: id,
    new_ratio_conversion_mechanism: fields({ ratio: quotient }),
  }),
  stockClassSplit: fields({
    stock_class_id: id,
    split_ratio: fields({ numerator: splitTerm, denominator: splitTerm }),
  }),
  stockConversion: fields({ quantity_converted: shares }),
  stockIssuance: fields({
    stakeholder_id: id,
    stock_class_id: id,
    stock_legend_ids: each(id),
    share_numbers_issued: shareNumbers,
    quantity: shares,
  }),
  stockPlan: fields({ stock_class_ids: each(id) }),
  stockPlanPoolAdjustment: fields({ stock_plan_id: id }),
  stockPlanReturnToPool: fields({ stock_plan_id: id }),
  stockRepurchase: fields({ quantity: shares }),
  stockTransfer: fields({ quantity: shares }),
  valuation: fields({ stock_class_id: id }),
  vestingTerms: fields({ vesting_conditions: vestingConditions }),
  warrantIssuance: fields({ stakeholder_id: id, exercise_triggers: conversionTriggers }),
};

/** The identifiers every record holds that has them. */
const IDENTIFIERS = fields({
  id,
  resulting_security_id: id,
  resulting_security_ids: each(id),
  security_id: id,
  security_ids: each(id),
});

/** Refuse a DAML payload that the contract would reject for a value in this one record, naming the OCF field. */
export function assertContractCanStore(entityType: OcfEditableEntityType, damlData: unknown): void {
  IDENTIFIERS(damlData, entityType);
  LIMITS[entityType]?.(damlData, entityType);
}
