/** Schema-valid OCF spellings must survive write, read back, and the replication comparison. */

import { ZERO_UUID } from '../../src/utils/zeroUuidNormalization';
import { expectConvergentRoundTrip, writeToLedgerData } from '../utils/ledgerRoundTrip';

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
});
