import { normalizeZeroUuidReferences, ZERO_UUID } from '../../src/utils/zeroUuidNormalization';

describe('normalizeZeroUuidReferences', () => {
  it.each([
    ['TX_STOCK_ISSUANCE', ['stock_plan_id', 'vesting_terms_id']],
    ['TX_EQUITY_COMPENSATION_ISSUANCE', ['stock_class_id', 'stock_plan_id', 'vesting_terms_id']],
    ['TX_PLAN_SECURITY_ISSUANCE', ['stock_class_id', 'stock_plan_id', 'vesting_terms_id']],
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

  it.each([
    ['STOCK_CLASS', 'conversion_rights', (right: object) => right],
    [
      'TX_CONVERTIBLE_ISSUANCE',
      'conversion_triggers',
      (right: object) => ({ trigger_id: 't', conversion_right: right }),
    ],
    ['TX_WARRANT_ISSUANCE', 'exercise_triggers', (right: object) => ({ trigger_id: 't', conversion_right: right })],
  ])('clears the target class of a conversion right on %s', (objectType, field, wrap) => {
    const other = wrap({ converts_to_stock_class_id: 'class-1' });
    const input = {
      object_type: objectType,
      id: 'object-1',
      [field]: [other, wrap({ converts_to_future_round: true, converts_to_stock_class_id: ZERO_UUID }), null],
    };
    const before = structuredClone(input);

    expect(normalizeZeroUuidReferences(input)).toEqual({
      object_type: objectType,
      id: 'object-1',
      [field]: [other, wrap({ converts_to_future_round: true }), null],
    });
    expect(input).toEqual(before);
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

  it('keeps the value in the other fields of a trigger', () => {
    const input = {
      object_type: 'TX_WARRANT_ISSUANCE',
      exercise_triggers: [{ trigger_id: ZERO_UUID, conversion_right: { converts_to_stock_class_id: 'class-1' } }],
    };

    expect(normalizeZeroUuidReferences(input)).toEqual(input);
  });
});
