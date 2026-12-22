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
});
