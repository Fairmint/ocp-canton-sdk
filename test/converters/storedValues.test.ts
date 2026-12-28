/** Readers must read whatever the contract stores, also what the SDK's own writers refuse. */

import type { LedgerJsonApiClient } from '@fairmint/canton-node-sdk';
import * as entityFunctions from '../../src/functions/OpenCapTable';
import { ENTITY_REGISTRY } from '../../src/functions/OpenCapTable/capTable/batchTypes';
import {
  mapOcfObjectTypeToEntityType,
  type OcfEditableEntityType,
} from '../../src/functions/OpenCapTable/capTable/entityTypes';
import { OCF_OBJECT_SCHEMA_PATHS } from '../../src/utils/ocfZodSchemas';
import { normalizeObjectType } from '../../src/utils/planSecurityAliases';
import { isRecord } from '../../src/utils/typeConversions';
import { tryWriteToLedgerData } from '../utils/fixtureRecords';
import { expectConvergentRoundTrip, readFromLedgerData, writeToLedgerData } from '../utils/ledgerRoundTrip';
import { RandomOcfObjects } from '../utils/randomOcfObject';
import { TEST_REGISTER_CONTEXT, TEST_REGISTER_SIGNATORIES } from '../utils/registerEvents';
import { Random } from '../validation/book/randomBook';

const OBJECTS_PER_TYPE = 40;

type Json = Record<string, unknown>;
type Path = ReadonlyArray<string | number>;

/** The texts that the contract does not store empty: identifiers that it resolves, codes, and contact details. */
const NEVER_EMPTY =
  /^(id|security_id|stakeholder_id|issuer_id|balance_security_id|vesting_terms_id|split_transaction_id|md5|currency|country|country_code|country_of_formation|country_subdivision|country_subdivision_of_formation|phone_number|email_address|resulting_security_ids|security_ids|stock_class_ids)$/;
/** These name a record that only some types resolve. */
const EMPTY_IN: Readonly<Record<string, readonly string[]>> = {
  stock_class_id: [],
  stock_plan_id: ['stockIssuance', 'equityCompensationIssuance'],
};
const LARGEST_INT = '9223372036854775807';
const WHOLE_NUMBERS = /^(length_|occurrences|cliff_installment)$/;

/** What to read in place of the text at this path. A few of the numbers are ones that the contract does not store. */
function storableInPlaceOf(entityType: string, path: Path, value: string): string | undefined {
  const field = path.reduce<string>((last, step) => (typeof step === 'string' ? step : last), '');
  if (/^-?\d+(\.\d+)?$/.test(value)) return WHOLE_NUMBERS.test(field) ? undefined : '-1.0000000000';
  if (/^\d{4}-\d\d-\d\d/.test(value) || /^Ocf[A-Z]/.test(value) || field === 'tag') return undefined;
  if (NEVER_EMPTY.test(field)) return undefined;
  const emptyIn = EMPTY_IN[field];
  return emptyIn === undefined || emptyIn.includes(entityType) ? '' : undefined;
}

function replaceTexts(
  value: unknown,
  replace: (path: Path, text: string) => string | undefined,
  path: Path = []
): unknown {
  if (typeof value === 'string') return replace(path, value) ?? value;
  if (Array.isArray(value)) return value.map((item, index) => replaceTexts(item, replace, [...path, index]));
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([name, item]) => [name, replaceTexts(item, replace, [...path, name])])
  );
}

/** The entity's own `get<Entity>AsOcf`, for the types that have one. */
function ownReader(entityType: OcfEditableEntityType): ((ledgerData: unknown) => Promise<unknown>) | undefined {
  const name = `get${entityType.charAt(0).toUpperCase()}${entityType.slice(1)}AsOcf`;
  const read = (entityFunctions as Record<string, unknown>)[name];
  if (typeof read !== 'function') return undefined;
  const { templateId } = ENTITY_REGISTRY[entityType];
  return async (ledgerData) => {
    const createdEvent = {
      contractId: 'contract-1',
      templateId,
      packageName: templateId.split(':')[0]?.replace('#', ''),
      signatories: TEST_REGISTER_SIGNATORIES,
      createArgument: { context: TEST_REGISTER_CONTEXT, ocf_data: ledgerData },
    };
    const getEventsByContractId = jest.fn().mockResolvedValue({ created: { createdEvent } });
    const client = { getEventsByContractId } as unknown as LedgerJsonApiClient;
    return (read as (client: LedgerJsonApiClient, params: { contractId: string }) => Promise<unknown>)(client, {
      contractId: 'contract-1',
    });
  };
}

describe('values that the contract stores', () => {
  const objects = new RandomOcfObjects(new Random(17), 0);
  const objectTypes = Object.keys(OCF_OBJECT_SCHEMA_PATHS) as Array<keyof typeof OCF_OBJECT_SCHEMA_PATHS>;

  test.each(objectTypes)('empty texts and negative numbers of a %s are read', async (objectType) => {
    const entityType = mapOcfObjectTypeToEntityType(normalizeObjectType(objectType));
    const readOwn = ownReader(entityType);
    const refused = new Set<string>();
    let read = 0;
    for (let count = 0; count < OBJECTS_PER_TYPE; count += 1) {
      const written = tryWriteToLedgerData(entityType, objects.make(objectType));
      if (written === undefined) continue;
      const places: Path[] = [];
      replaceTexts(written, (path, text) => {
        if (storableInPlaceOf(entityType, path, text) !== undefined) places.push(path);
        return undefined;
      });
      for (const place of places) {
        const stored = replaceTexts(written, (path, text) =>
          path.join('.') === place.join('.') ? storableInPlaceOf(entityType, path, text) : undefined
        ) as Json;
        const field = place.map((step) => (typeof step === 'number' ? '[]' : step)).join('.');
        try {
          readFromLedgerData(entityType, stored);
        } catch (error) {
          refused.add(`${field}: ${String(error)}`);
        }
        await readOwn?.(stored).catch((error: unknown) => refused.add(`${field}, own reader: ${String(error)}`));
        read += 1;
      }
    }
    expect([...refused]).toEqual([]);
    expect(read).toBeGreaterThan(0);
  });

  const conversionRight = {
    type: 'WARRANT_CONVERSION_RIGHT',
    conversion_mechanism: { type: 'CUSTOM_CONVERSION', custom_conversion_description: 'As agreed' },
  };
  const exercise = {
    object_type: 'TX_WARRANT_EXERCISE',
    id: 'exercise-1',
    date: '2024-01-01',
    security_id: 'warrant-1',
    resulting_security_ids: [],
    trigger_id: '',
  };
  const warrant = {
    object_type: 'TX_WARRANT_ISSUANCE',
    id: 'issuance-1',
    date: '2024-01-01',
    security_id: 'warrant-1',
    custom_id: 'W-1',
    stakeholder_id: 'holder-1',
    security_law_exemptions: [],
    purchase_price: { amount: '1', currency: 'USD' },
    exercise_triggers: [
      { type: 'ELECTIVE_ON_CONDITION', trigger_id: '', trigger_condition: '', conversion_right: conversionRight },
    ],
  };
  const convertible = {
    object_type: 'TX_CONVERTIBLE_ISSUANCE',
    id: 'issuance-1',
    date: '2024-01-01',
    security_id: 'convertible-1',
    custom_id: 'C-1',
    stakeholder_id: 'holder-1',
    security_law_exemptions: [],
    investment_amount: { amount: '1', currency: 'USD' },
    convertible_type: 'SAFE',
    seniority: 1,
    conversion_triggers: [
      {
        type: 'AUTOMATIC_ON_CONDITION',
        trigger_id: '',
        trigger_condition: '',
        conversion_right: {
          type: 'CONVERTIBLE_CONVERSION_RIGHT',
          conversion_mechanism: { type: 'CUSTOM_CONVERSION', custom_conversion_description: 'As agreed' },
        },
      },
    ],
  };

  test.each([
    ['warrantExercise', exercise, { trigger_id: '' }],
    ['warrantIssuance', warrant, { exercise_triggers: [{ trigger_id: '', trigger_condition: '' }] }],
    ['convertibleIssuance', convertible, { conversion_triggers: [{ trigger_id: '', trigger_condition: '' }] }],
  ] as const)('empty trigger texts of a %s are written and read as they are', (entityType, source, expected) => {
    expect(expectConvergentRoundTrip(entityType, source)).toMatchObject(expected);
  });

  test.each([undefined, null, 1])('a trigger_id of %p is refused', (trigger_id) => {
    expect(() => writeToLedgerData('warrantExercise', { ...exercise, trigger_id })).toThrow('trigger_id');
  });

  const vestingTerms = (condition: Json): Json => ({
    id: 'terms-1',
    name: '',
    description: '',
    allocation_type: 'OcfAllocationTypeCumulativeRounding',
    comments: [],
    vesting_conditions: [
      {
        id: 'start',
        description: null,
        portion: null,
        quantity: '1.0000000000',
        trigger: { tag: 'OcfVestingStartTrigger', value: {} },
        next_condition_ids: [],
        ...condition,
      },
    ],
  });

  test.each([
    ['a negative quantity', { quantity: '-1.5000000000' }, { quantity: '-1.5' }],
    ['an empty next condition', { next_condition_ids: [''] }, { next_condition_ids: [''] }],
    [
      'a trigger relative to an empty condition',
      {
        trigger: {
          tag: 'OcfVestingScheduleRelativeTrigger',
          value: {
            relative_to_condition_id: '',
            period: { tag: 'OcfVestingPeriodDays', value: { length_: '1', occurrences: '1', cliff_installment: null } },
          },
        },
      },
      { trigger: { type: 'VESTING_SCHEDULE_RELATIVE', relative_to_condition_id: '' } },
    ],
    [
      'a period of the largest integers',
      {
        trigger: {
          tag: 'OcfVestingScheduleRelativeTrigger',
          value: {
            relative_to_condition_id: 'start',
            period: {
              tag: 'OcfVestingPeriodDays',
              value: { length_: LARGEST_INT, occurrences: LARGEST_INT, cliff_installment: LARGEST_INT },
            },
          },
        },
      },
      {
        trigger: {
          period: {
            type: 'DAYS',
            length: Number(LARGEST_INT),
            occurrences: Number(LARGEST_INT),
            cliff_installment: Number(LARGEST_INT),
          },
        },
      },
    ],
  ])('a vesting condition with %s is read', (_name, stored, expected) => {
    expect(readFromLedgerData('vestingTerms', vestingTerms(stored))).toMatchObject({ vesting_conditions: [expected] });
  });

  test('a negative vesting amount is written and read', () => {
    const source = { ...warrant, vestings: [{ date: '2025-01-01', amount: '1' }] };
    const stored = {
      ...writeToLedgerData('warrantIssuance', source),
      vestings: [{ date: '2025-01-01', amount: '-1.0000000000' }],
    };

    expect(readFromLedgerData('warrantIssuance', stored)).toMatchObject({ vestings: [{ amount: '-1' }] });
    expect(
      writeToLedgerData('warrantIssuance', { ...source, vestings: [{ date: '2025-01-01', amount: '-1' }] })
    ).toMatchObject({ vestings: [{ amount: '-1' }] });
  });
});
