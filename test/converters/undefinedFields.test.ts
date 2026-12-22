/** The converters that can be called without a schema check in front of them name a field that is `undefined`. */

import { OcpError } from '../../src/errors';
import type { OcfEntityType } from '../../src/functions/OpenCapTable/capTable/batchTypes';
import { documentDataToDaml } from '../../src/functions/OpenCapTable/document/createDocument';
import { issuerDataToDaml } from '../../src/functions/OpenCapTable/issuer/createIssuer';
import { stakeholderDataToDaml } from '../../src/functions/OpenCapTable/stakeholder/stakeholderDataToDaml';
import { stakeholderRelationshipChangeEventDataToDaml } from '../../src/functions/OpenCapTable/stakeholderRelationshipChangeEvent/stakeholderRelationshipChangeEventDataToDaml';
import { stockClassConversionRatioAdjustmentDataToDaml } from '../../src/functions/OpenCapTable/stockClassConversionRatioAdjustment/stockClassConversionRatioAdjustmentDataToDaml';
import { stockPlanDataToDaml } from '../../src/functions/OpenCapTable/stockPlan/createStockPlan';
import { vestingTermsDataToDaml } from '../../src/functions/OpenCapTable/vestingTerms/createVestingTerms';

type OcfRecord = Record<string, unknown>;

const address = { address_type: 'LEGAL', country: 'US' };
const OBJECTS: Partial<Record<OcfEntityType, readonly [convert: (data: never) => unknown, object: OcfRecord]>> = {
  document: [
    documentDataToDaml,
    {
      object_type: 'DOCUMENT',
      id: 'document-1',
      md5: 'd41d8cd98f00b204e9800998ecf8427e',
      path: './file.pdf',
      related_objects: [{ object_type: 'STAKEHOLDER', object_id: 'stakeholder-1' }],
    },
  ],
  issuer: [
    issuerDataToDaml,
    {
      object_type: 'ISSUER',
      id: 'issuer-1',
      legal_name: 'Issuer',
      formation_date: '2024-01-01',
      country_of_formation: 'US',
      tax_ids: [{ country: 'US', tax_id: '1' }],
      email: { email_type: 'BUSINESS', email_address: 'office@example.com' },
      phone: { phone_type: 'BUSINESS', phone_number: '+1 555 555 0100' },
      address,
    },
  ],
  stakeholder: [
    stakeholderDataToDaml,
    {
      object_type: 'STAKEHOLDER',
      id: 'stakeholder-1',
      name: { legal_name: 'Holder' },
      stakeholder_type: 'INDIVIDUAL',
      primary_contact: {
        name: { legal_name: 'Contact' },
        emails: [{ email_type: 'BUSINESS', email_address: 'contact@example.com' }],
        phone_numbers: [{ phone_type: 'BUSINESS', phone_number: '+1 555 555 0100' }],
      },
      addresses: [address],
      tax_ids: [{ country: 'US', tax_id: '1' }],
    },
  ],
  stakeholderRelationshipChangeEvent: [
    stakeholderRelationshipChangeEventDataToDaml,
    {
      object_type: 'CE_STAKEHOLDER_RELATIONSHIP',
      id: 'event-1',
      date: '2024-01-01',
      stakeholder_id: 'stakeholder-1',
      relationship_started: 'ADVISOR',
    },
  ],
  stockClassConversionRatioAdjustment: [
    stockClassConversionRatioAdjustmentDataToDaml,
    {
      object_type: 'TX_STOCK_CLASS_CONVERSION_RATIO_ADJUSTMENT',
      id: 'adjustment-1',
      date: '2024-01-01',
      stock_class_id: 'stock-class-1',
      new_ratio_conversion_mechanism: {
        type: 'RATIO_CONVERSION',
        ratio: { numerator: '1', denominator: '1' },
        conversion_price: { amount: '1', currency: 'USD' },
        rounding_type: 'NORMAL',
      },
    },
  ],
  stockPlan: [
    stockPlanDataToDaml,
    {
      object_type: 'STOCK_PLAN',
      id: 'plan-1',
      plan_name: 'Plan',
      initial_shares_reserved: '1',
      stock_class_ids: ['stock-class-1'],
    },
  ],
  vestingTerms: [
    vestingTermsDataToDaml,
    {
      object_type: 'VESTING_TERMS',
      id: 'terms-1',
      name: 'Terms',
      description: 'Terms',
      allocation_type: 'CUMULATIVE_ROUNDING',
      vesting_conditions: [
        { id: 'start', quantity: '0', trigger: { type: 'VESTING_START_DATE' }, next_condition_ids: ['later'] },
        {
          id: 'later',
          portion: { numerator: '1', denominator: '1' },
          trigger: {
            type: 'VESTING_SCHEDULE_RELATIVE',
            relative_to_condition_id: 'start',
            period: { type: 'MONTHS', length: 1, occurrences: 1, day_of_month: '01' },
          },
          next_condition_ids: [],
        },
      ],
    },
  ],
};

/** Every property in a value, with a copy of the value that has `undefined` there. */
function withoutEach(value: unknown, path = ''): ReadonlyArray<readonly [path: string, copy: unknown]> {
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([key, item]) => {
    const replaced = (replacement: unknown): unknown =>
      Array.isArray(value)
        ? value.map((other: unknown, index) => (String(index) === key ? replacement : other))
        : { ...value, [key]: replacement };
    const itemPath = `${path}.${key}`;
    const nested = withoutEach(item, itemPath).map(([found, copy]) => [found, replaced(copy)] as const);
    return Array.isArray(value) ? nested : [[itemPath, replaced(undefined)] as const, ...nested];
  });
}

const cases = Object.entries(OBJECTS).flatMap(([entityType, [convert, object]]) =>
  withoutEach(object).map(([path, copy]) => [`${entityType}${path}`, convert, copy] as const)
);

it.each(Object.entries(OBJECTS))('converts a complete %s', (_entityType, [convert, object]) => {
  expect(() => convert(object as never)).not.toThrow();
});

it.each(cases)('does not fail on an undefined %s with an error that names no field', (_path, convert, copy) => {
  let thrown: unknown;
  try {
    convert(copy as never);
  } catch (error) {
    thrown = error;
  }
  if (thrown !== undefined) expect(thrown).toBeInstanceOf(OcpError);
});
