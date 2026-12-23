/** Schema-valid OCF spellings must survive write, read back, and the replication comparison. */

import type { OcfEntityType } from '../../src/functions/OpenCapTable/capTable/entityTypes';
import { ZERO_UUID } from '../../src/utils/zeroUuidNormalization';
import {
  expectConvergentRoundTrip,
  readFromLedgerData,
  replicationEdits,
  writeToLedgerData,
} from '../utils/ledgerRoundTrip';

const stakeholder = {
  object_type: 'STAKEHOLDER',
  id: 'stakeholder-1',
  name: { legal_name: 'Alice Doe' },
  stakeholder_type: 'INDIVIDUAL',
};

const stockIssuance = {
  object_type: 'TX_STOCK_ISSUANCE',
  id: 'stock-issuance-1',
  date: '2024-01-15',
  security_id: 'security-1',
  custom_id: 'CS-1',
  stakeholder_id: 'stakeholder-1',
  stock_class_id: 'stock-class-1',
  security_law_exemptions: [],
  stock_legend_ids: [],
  quantity: '100',
  share_price: { amount: '1', currency: 'USD' },
};

const warrantIssuance = {
  object_type: 'TX_WARRANT_ISSUANCE',
  id: 'warrant-issuance-1',
  date: '2024-01-15',
  security_id: 'security-1',
  custom_id: 'W-1',
  stakeholder_id: 'stakeholder-1',
  security_law_exemptions: [],
  purchase_price: { amount: '1', currency: 'USD' },
};

const warrantWithRight = (conversion_right: Record<string, unknown>) => ({
  ...warrantIssuance,
  exercise_triggers: [{ type: 'ELECTIVE_AT_WILL', trigger_id: 'trigger-1', conversion_right }],
});

const equityCompensationIssuance = {
  object_type: 'TX_EQUITY_COMPENSATION_ISSUANCE',
  id: 'grant-1',
  date: '2024-01-15',
  security_id: 'security-1',
  custom_id: 'O-1',
  stakeholder_id: 'stakeholder-1',
  security_law_exemptions: [],
  compensation_type: 'OPTION',
  quantity: '100',
  exercise_price: { amount: '1', currency: 'USD' },
  expiration_date: null,
  termination_exercise_windows: [],
};

const convertibleIssuance = {
  object_type: 'TX_CONVERTIBLE_ISSUANCE',
  id: 'convertible-issuance-1',
  date: '2024-01-15',
  security_id: 'security-1',
  custom_id: 'CN-1',
  stakeholder_id: 'stakeholder-1',
  security_law_exemptions: [],
  investment_amount: { amount: '1000', currency: 'USD' },
  convertible_type: 'NOTE',
  seniority: 1,
};

const convertibleWithRight = (conversion_right: Record<string, unknown>) => ({
  ...convertibleIssuance,
  conversion_triggers: [{ type: 'ELECTIVE_AT_WILL', trigger_id: 'trigger-1', conversion_right }],
});

const noteMechanism = {
  type: 'CONVERTIBLE_NOTE_CONVERSION',
  interest_rates: [{ rate: '0.05', accrual_start_date: '2024-01-15' }],
  day_count_convention: 'ACTUAL_365',
  interest_payout: 'DEFERRED',
  interest_accrual_period: 'ANNUAL',
  compounding_type: 'SIMPLE',
};

const capitalizationRules = {
  include_outstanding_shares: true,
  include_outstanding_options: true,
  include_outstanding_unissued_options: false,
  include_this_security: false,
  include_other_converting_securities: false,
  include_option_pool_topup_for_promised_options: false,
  include_additional_option_pool_topup: false,
  include_new_money: false,
};

describe('ledger round trip', () => {
  test('an optional property set to undefined is the same as an absent one', () => {
    const source = { ...stockIssuance, consideration_text: undefined, comments: undefined };
    const readBack = expectConvergentRoundTrip('stockIssuance', source);

    expect(readBack).not.toHaveProperty('consideration_text');
    expect(writeToLedgerData('stockIssuance', source)).toEqual(writeToLedgerData('stockIssuance', stockIssuance));
  });

  test('the all-zero UUID is dropped only from the optional references that hold it as a placeholder', () => {
    const readBack = expectConvergentRoundTrip('stockIssuance', {
      ...stockIssuance,
      vesting_terms_id: ZERO_UUID,
      stock_plan_id: ZERO_UUID,
      consideration_text: ZERO_UUID,
      comments: [ZERO_UUID],
    });

    expect(readBack).toMatchObject({ consideration_text: ZERO_UUID, comments: [ZERO_UUID] });
    expect(readBack).not.toHaveProperty('vesting_terms_id');
    expect(readBack).not.toHaveProperty('stock_plan_id');
  });

  test('the all-zero UUID in the optional class of a grant or a conversion right is written as none', () => {
    expect(
      expectConvergentRoundTrip('equityCompensationIssuance', {
        ...equityCompensationIssuance,
        stock_class_id: ZERO_UUID,
      })
    ).not.toHaveProperty('stock_class_id');

    const readRight = (entityType: OcfEntityType, source: Record<string, unknown>, field: string): unknown => {
      const triggers = expectConvergentRoundTrip(entityType, source)[field] as Array<{ conversion_right: unknown }>;
      return triggers[0]?.conversion_right;
    };
    expect(
      readRight(
        'warrantIssuance',
        warrantWithRight({
          type: 'WARRANT_CONVERSION_RIGHT',
          conversion_mechanism: { type: 'FIXED_AMOUNT_CONVERSION', converts_to_quantity: '10' },
          converts_to_stock_class_id: ZERO_UUID,
        }),
        'exercise_triggers'
      )
    ).not.toHaveProperty('converts_to_stock_class_id');
    expect(
      readRight(
        'convertibleIssuance',
        convertibleWithRight({ conversion_mechanism: noteMechanism, converts_to_stock_class_id: ZERO_UUID }),
        'conversion_triggers'
      )
    ).not.toHaveProperty('converts_to_stock_class_id');
  });

  test('a sign, redundant leading zeros and a percentage without its leading zero are spellings of one value', () => {
    expect(
      expectConvergentRoundTrip('stockIssuance', {
        ...stockIssuance,
        quantity: '+100',
        share_price: { amount: `${'0'.repeat(300)}1`, currency: 'USD' },
      })
    ).toMatchObject({ quantity: '100', share_price: { amount: '1', currency: 'USD' } });

    expect(
      expectConvergentRoundTrip(
        'warrantIssuance',
        warrantWithRight({
          type: 'WARRANT_CONVERSION_RIGHT',
          conversion_mechanism: {
            type: 'PPS_BASED_CONVERSION',
            description: 'Discounted price',
            discount: true,
            discount_percentage: '.2',
          },
        })
      )
    ).toMatchObject({
      exercise_triggers: [{ conversion_right: { conversion_mechanism: { discount_percentage: '0.2' } } }],
    });

    expect(
      expectConvergentRoundTrip(
        'convertibleIssuance',
        convertibleWithRight({
          type: 'CONVERTIBLE_CONVERSION_RIGHT',
          conversion_mechanism: {
            ...noteMechanism,
            interest_rates: [{ rate: '.05', accrual_start_date: '2024-01-15' }],
            conversion_discount: '.2',
          },
        })
      )
    ).toMatchObject({
      conversion_triggers: [
        {
          conversion_right: {
            conversion_mechanism: { conversion_discount: '0.2', interest_rates: [{ rate: '0.05' }] },
          },
        },
      ],
    });
  });

  test('ids and text that read as decimals are written exactly, while Numerics are canonicalized', () => {
    const identifiers = {
      id: '10.10',
      security_id: '2.50',
      stakeholder_id: '7.0',
      custom_id: '1.10',
      comments: ['1.0'],
    };
    const source = {
      ...stockIssuance,
      ...identifiers,
      quantity: '100.00',
      cost_basis: { amount: '1.50', currency: 'USD' },
      share_numbers_issued: [{ starting_share_number: '1.0', ending_share_number: '100.00' }],
    };

    expect(expectConvergentRoundTrip('stockIssuance', source)).toMatchObject({
      ...identifiers,
      quantity: '100',
      cost_basis: { amount: '1.5', currency: 'USD' },
      share_numbers_issued: [{ starting_share_number: '1', ending_share_number: '100' }],
    });
  });

  test('a zero-value share number range is dropped by value and does not cause an edit', () => {
    const readBack = expectConvergentRoundTrip('stockIssuance', {
      ...stockIssuance,
      share_numbers_issued: [
        { starting_share_number: '0.0', ending_share_number: '+0' },
        { starting_share_number: '1', ending_share_number: '100' },
      ],
    });

    expect(readBack.share_numbers_issued).toEqual([{ starting_share_number: '1', ending_share_number: '100' }]);
  });

  test.each([
    ['0', '100', 'starting_share_number'],
    ['-1', '100', 'starting_share_number'],
    ['9', '3', 'ending_share_number'],
    ['0', '-1', 'starting_share_number'],
  ])('a share number range %s-%s is refused by its source index', (start, end, field) => {
    expect(() =>
      writeToLedgerData('stockIssuance', {
        ...stockIssuance,
        share_numbers_issued: [
          { starting_share_number: '0', ending_share_number: '0' },
          { starting_share_number: start, ending_share_number: end },
        ],
      })
    ).toThrow(
      expect.objectContaining({
        name: 'OcpValidationError',
        fieldPath: `stockIssuance.share_numbers_issued[1].${field}`,
      })
    );
  });

  test.each([
    ['note', noteMechanism],
    ['SAFE', { type: 'SAFE_CONVERSION', conversion_mfn: false }],
  ])('the exit multiple of a %s is kept', (_name, mechanism) => {
    const exit_multiple = { numerator: '2', denominator: '1' };

    expect(
      expectConvergentRoundTrip(
        'convertibleIssuance',
        convertibleWithRight({
          type: 'CONVERTIBLE_CONVERSION_RIGHT',
          conversion_mechanism: { ...mechanism, exit_multiple },
        })
      )
    ).toMatchObject({ conversion_triggers: [{ conversion_right: { conversion_mechanism: { exit_multiple } } }] });
  });

  test('replication repairs a note whose exit multiple is missing on the ledger', () => {
    const note = (extra: Record<string, unknown>) =>
      convertibleWithRight({
        type: 'CONVERTIBLE_CONVERSION_RIGHT',
        conversion_mechanism: { ...noteMechanism, ...extra },
      });
    const ledgerObject = expectConvergentRoundTrip('convertibleIssuance', note({}));

    expect(
      replicationEdits(
        'convertibleIssuance',
        note({ exit_multiple: { numerator: '2', denominator: '1' } }),
        ledgerObject
      )
    ).toBe(1);
  });

  test('a conversion right without the optional OCF type takes the one its mechanism implies', () => {
    expect(
      expectConvergentRoundTrip('convertibleIssuance', convertibleWithRight({ conversion_mechanism: noteMechanism }))
    ).toMatchObject({ conversion_triggers: [{ conversion_right: { type: 'CONVERTIBLE_CONVERSION_RIGHT' } }] });

    expect(
      expectConvergentRoundTrip(
        'warrantIssuance',
        warrantWithRight({
          conversion_mechanism: {
            type: 'VALUATION_BASED_CONVERSION',
            valuation_type: 'CAP',
            valuation_amount: { amount: '5', currency: 'USD' },
          },
        })
      )
    ).toMatchObject({ exercise_triggers: [{ conversion_right: { type: 'WARRANT_CONVERSION_RIGHT' } }] });

    expect(
      expectConvergentRoundTrip('stockClass', {
        object_type: 'STOCK_CLASS',
        id: 'stock-class-1',
        name: 'Series A',
        class_type: 'PREFERRED',
        default_id_prefix: 'PA-',
        initial_shares_authorized: '100',
        votes_per_share: '1',
        seniority: '1',
        conversion_rights: [
          {
            conversion_mechanism: {
              type: 'RATIO_CONVERSION',
              ratio: { numerator: '2', denominator: '1' },
              conversion_price: { amount: '1', currency: 'USD' },
              rounding_type: 'NORMAL',
            },
            converts_to_stock_class_id: 'stock-class-2',
          },
        ],
      })
    ).toMatchObject({ conversion_rights: [{ type: 'STOCK_CLASS_CONVERSION_RIGHT' }] });
  });

  test('a convertible trigger holding another kind of right names the field and the contract limit', () => {
    expect(() =>
      writeToLedgerData(
        'convertibleIssuance',
        convertibleWithRight({ conversion_mechanism: { type: 'PPS_BASED_CONVERSION', description: 'Next round' } })
      )
    ).toThrow(
      expect.objectContaining({
        name: 'OcpValidationError',
        fieldPath: 'convertibleIssuance.conversion_triggers[0].conversion_right.type',
        classification: 'v34_contract_limit',
      })
    );
  });

  test.each([
    [
      'SAFE',
      {
        type: 'SAFE_CONVERSION',
        conversion_mfn: false,
        conversion_discount: '0.2',
        capitalization_definition: 'Fully diluted',
        capitalization_definition_rules: capitalizationRules,
      },
    ],
    ['note', { ...noteMechanism, conversion_mfn: true }],
    ['custom', { type: 'CUSTOM_CONVERSION', custom_conversion_description: 'As agreed' }],
  ])('a warrant trigger keeps a convertible conversion right with a %s mechanism', (_name, conversion_mechanism) => {
    const conversion_right = {
      type: 'CONVERTIBLE_CONVERSION_RIGHT',
      conversion_mechanism,
      converts_to_future_round: false,
      converts_to_stock_class_id: 'stock-class-1',
    };

    expect(expectConvergentRoundTrip('warrantIssuance', warrantWithRight(conversion_right))).toMatchObject({
      exercise_triggers: [{ conversion_right }],
    });
  });

  test('an omitted warrant share-price discount is written as false', () => {
    expect(
      expectConvergentRoundTrip(
        'warrantIssuance',
        warrantWithRight({
          type: 'WARRANT_CONVERSION_RIGHT',
          conversion_mechanism: { type: 'PPS_BASED_CONVERSION', description: 'Next round' },
        })
      )
    ).toMatchObject({
      exercise_triggers: [{ conversion_right: { conversion_mechanism: { discount: false } } }],
    });
  });

  test('empty trigger texts on a warrant are written as absent, which is all the contract can store', () => {
    const source = warrantWithRight({
      type: 'WARRANT_CONVERSION_RIGHT',
      conversion_mechanism: { type: 'CUSTOM_CONVERSION', custom_conversion_description: 'As agreed' },
    });
    const triggers = source.exercise_triggers.map((trigger) => ({ ...trigger, nickname: '', trigger_description: '' }));

    expectConvergentRoundTrip('warrantIssuance', { ...source, exercise_triggers: triggers });
    expect(writeToLedgerData('warrantIssuance', { ...source, exercise_triggers: triggers })).toMatchObject({
      exercise_triggers: [{ nickname: null, trigger_description: null }],
    });
  });

  test.each([{ emails: [] }, { phone_numbers: [] }, { phone_numbers: [], emails: [] }])(
    'contact details without a phone number or an email (%j) are written as absent and do not cause an edit',
    (contact_info) => {
      const source = { ...stakeholder, contact_info };

      expect(expectConvergentRoundTrip('stakeholder', source)).not.toHaveProperty('contact_info');
      expect(writeToLedgerData('stakeholder', source)).toEqual(writeToLedgerData('stakeholder', stakeholder));
    }
  );

  test('contact details with only one of the two lists filled are kept', () => {
    const emails = [{ email_type: 'OTHER', email_address: 'alice@example.com' }];
    const phone_numbers = [{ phone_type: 'OTHER', phone_number: '+1 555 010 0000' }];

    for (const contact_info of [
      { phone_numbers: [], emails },
      { phone_numbers, emails: [] },
    ]) {
      expect(expectConvergentRoundTrip('stakeholder', { ...stakeholder, contact_info })).toMatchObject({
        contact_info,
      });
    }
  });

  test('relationships are written as given, with a missing legacy one appended', () => {
    expect(
      expectConvergentRoundTrip('stakeholder', {
        ...stakeholder,
        current_relationship: 'FOUNDER',
        current_relationships: ['INVESTOR', 'ADVISOR', 'INVESTOR'],
      })
    ).toMatchObject({ current_relationships: ['INVESTOR', 'ADVISOR', 'INVESTOR', 'FOUNDER'] });

    expect(
      expectConvergentRoundTrip('stakeholder', {
        ...stakeholder,
        current_relationship: 'FOUNDER',
        current_relationships: [],
      })
    ).toMatchObject({ current_relationships: ['FOUNDER'] });
  });

  test('relationships stored sorted and without repeats are not edited, but a missing one is', () => {
    const source = { ...stakeholder, current_relationships: ['INVESTOR', 'ADVISOR', 'INVESTOR'] };

    expect(
      replicationEdits('stakeholder', source, { ...stakeholder, current_relationships: ['ADVISOR', 'INVESTOR'] })
    ).toBe(0);
    expect(replicationEdits('stakeholder', source, { ...stakeholder, current_relationships: ['INVESTOR'] })).toBe(1);
  });

  test.each<[OcfEntityType, Record<string, unknown>]>([
    ['stockIssuance', stockIssuance],
    ['warrantIssuance', { ...warrantIssuance, exercise_triggers: [], quantity: '100' }],
    ['equityCompensationIssuance', equityCompensationIssuance],
  ])('vestings of a %s survive in any order, and only a changed one is an edit', (entityType, issuance) => {
    const first = { date: '2024-02-01', amount: '40.50' };
    const second = { date: '2024-03-01', amount: '9.5' };
    const withVestings = (vestings: unknown) => ({ ...issuance, vestings });

    const ledgerObject = expectConvergentRoundTrip(
      entityType,
      withVestings([second, { date: '2024-04-01', amount: '0' }, first])
    );
    expect(ledgerObject.vestings).toEqual([second, { ...first, amount: '40.5' }]);

    expect(replicationEdits(entityType, withVestings([first, second]), ledgerObject)).toBe(0);
    expect(replicationEdits(entityType, withVestings([first]), ledgerObject)).toBe(1);
    expect(replicationEdits(entityType, withVestings([{ ...first, date: '2025-02-01' }, second]), ledgerObject)).toBe(
      1
    );
    expect(replicationEdits(entityType, issuance, ledgerObject)).toBe(1);
  });

  test('a contradicting option_grant_type is refused, and INTL is stored as a plain option', () => {
    expect(() =>
      writeToLedgerData('equityCompensationIssuance', {
        ...equityCompensationIssuance,
        compensation_type: 'OPTION_ISO',
        option_grant_type: 'NSO',
      })
    ).toThrow('conflicts with compensation_type');

    const readBack = expectConvergentRoundTrip('equityCompensationIssuance', {
      ...equityCompensationIssuance,
      compensation_type: 'OPTION',
      option_grant_type: 'INTL',
    });
    expect(readBack).toMatchObject({ compensation_type: 'OPTION' });
    expect(readBack).not.toHaveProperty('option_grant_type');
  });

  test('the older OCF spellings of a stock plan and of a plan security are written as the canonical ones', () => {
    expect(
      expectConvergentRoundTrip('stockPlan', {
        object_type: 'STOCK_PLAN',
        id: 'stock-plan-1',
        plan_name: 'Plan',
        initial_shares_reserved: '1000',
        stock_class_id: 'stock-class-1',
      })
    ).toMatchObject({ stock_class_ids: ['stock-class-1'] });

    expect(
      expectConvergentRoundTrip('equityCompensationAcceptance', {
        object_type: 'TX_PLAN_SECURITY_ACCEPTANCE',
        id: 'acceptance-1',
        date: '2024-01-15',
        security_id: 'security-1',
      })
    ).toMatchObject({ object_type: 'TX_EQUITY_COMPENSATION_ACCEPTANCE' });
  });

  test('a comment of spaces is kept, and an empty one, which the contract cannot store, does not cause an edit', () => {
    const source = { ...stockIssuance, comments: ['', '   ', 'Board note'] };
    expect(expectConvergentRoundTrip('stockIssuance', source)).toMatchObject({ comments: ['   ', 'Board note'] });

    const ledgerObject = expectConvergentRoundTrip('stockIssuance', stockIssuance);
    expect(replicationEdits('stockIssuance', { ...stockIssuance, comments: ['   '] }, ledgerObject)).toBe(1);
  });

  test('an issuer with a blank subdivision name can be read back', () => {
    const issuer = {
      object_type: 'ISSUER',
      id: 'issuer-1',
      legal_name: 'Acme',
      formation_date: '2024-01-15',
      country_of_formation: 'US',
      country_subdivision_name_of_formation: '  ',
      tax_ids: [],
    };

    expect(readFromLedgerData('issuer', writeToLedgerData('issuer', issuer))).toMatchObject(issuer);
  });
});
