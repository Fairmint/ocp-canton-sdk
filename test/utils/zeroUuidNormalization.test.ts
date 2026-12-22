import { normalizeZeroUuidReferences, ZERO_UUID } from '../../src/utils/zeroUuidNormalization';

describe('normalizeZeroUuidReferences', () => {
  it.each([
    ['TX_STOCK_ISSUANCE', ['stock_plan_id', 'vesting_terms_id']],
    ['TX_EQUITY_COMPENSATION_ISSUANCE', ['stock_plan_id', 'vesting_terms_id']],
    ['TX_PLAN_SECURITY_ISSUANCE', ['stock_plan_id', 'vesting_terms_id']],
    ['TX_WARRANT_ISSUANCE', ['vesting_terms_id']],
    ['TX_STOCK_REISSUANCE', ['split_transaction_id']],
    ['TX_STOCK_TRANSFER', ['balance_security_id']],
  ])('clears the optional references of %s', (objectType, fields) => {
    const placeholders = Object.fromEntries(fields.map((field) => [field, ZERO_UUID]));

    expect(normalizeZeroUuidReferences({ object_type: objectType, id: 'tx-1', ...placeholders })).toEqual({
      object_type: objectType,
      id: 'tx-1',
    });
  });

  it('keeps the value everywhere else', () => {
    const input = {
      object_type: 'TX_STOCK_PLAN_POOL_ADJUSTMENT',
      id: ZERO_UUID,
      stock_plan_id: ZERO_UUID,
      comments: [ZERO_UUID],
      nested: { balance_security_id: ZERO_UUID },
    };

    expect(normalizeZeroUuidReferences(input)).toBe(input);
  });
});
