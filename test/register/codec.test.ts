import { admitContract } from '../../src/register/admission';
import { CONTEXT, lotEvent } from './registerLedgerFixtures';

function admittedLot(payload: Parameters<typeof lotEvent>[1]) {
  const result = admitContract(lotEvent('cid-lot', payload), { requireView: true });
  if (!result.ok) throw new Error(result.rejection.message);
  if (result.contract.kind !== 'lot') throw new Error(`not a lot: ${result.contract.kind}`);
  return result.contract.contract.lot;
}

function rejection(payload: Parameters<typeof lotEvent>[1]) {
  const result = admitContract(lotEvent('cid-lot', payload), { requireView: true });
  if (result.ok) throw new Error('admitted');
  return result.rejection;
}

describe('StockLot to native', () => {
  it('converts tranches, a delivery and canonical decimals', () => {
    const lot = admittedLot({
      vesting: {
        tag: 'LotVestingTranches',
        value: [
          { date: '2024-06-01', amount: '2500000.0000000000' },
          { date: '2025-06-01', amount: '2500000.0000000000' },
        ],
      },
      holds: [],
      delivery: { reference: 'settlement-1', seller_stakeholder_id: 'SH-S', transfer_id: 'TR-1' },
    });

    expect(lot).toMatchObject({
      context: CONTEXT,
      quantity: '5000000',
      seq: 1,
      vesting: {
        kind: 'tranches',
        tranches: [
          { date: '2024-06-01', amount: '2500000' },
          { date: '2025-06-01', amount: '2500000' },
        ],
      },
      holds: [],
      delivery: { reference: 'settlement-1', seller_stakeholder_id: 'SH-S', transfer_id: 'TR-1' },
      snapshot: null,
      hold_events_through: '2024-02-01',
      settlement_history: true,
    });
  });

  it('converts vesting on terms with a snapshot, and a stop', () => {
    const lot = admittedLot({
      vesting: { tag: 'LotVestingOnTerms', value: 'VT-1' },
      snapshot: { as_of: '2024-01-31', vested: '1000.5000000000' },
      holds: [
        {
          hold_id: 'stop-1',
          hold_type: 'OcfHoldTypeStopTransfer',
          reference: 'court-order-1',
          date: '2024-01-31',
          quantity: null,
          void: false,
        },
      ],
    });

    expect(lot.vesting).toEqual({ kind: 'on_terms', vesting_terms_id: 'VT-1' });
    expect(lot.snapshot).toEqual({ as_of: '2024-01-31', vested: '1000.5' });
    expect(lot.holds).toEqual([
      {
        hold_id: 'stop-1',
        hold_type: 'STOP_TRANSFER',
        reference: 'court-order-1',
        date: '2024-01-31',
        quantity: null,
        void: false,
      },
    ]);
  });

  it.each<[string, Parameters<typeof lotEvent>[1]]>([
    ['an Int that is not one', { seq: '1.5' }],
    ['an Int beyond a safe integer', { seq: '9007199254740993' }],
    ['a date that is not a Daml Date', { last_event_date: '2024-02-01T00:00:00Z' }],
    [
      'an unknown hold type',
      {
        holds: [
          {
            hold_id: 'h',
            hold_type: 'OcfHoldTypePledge',
            reference: 'r',
            date: '2024-01-31',
            quantity: null,
            void: false,
          },
        ],
      },
    ],
    ['an unknown vesting constructor', { vesting: { tag: 'LotVestingSometimes', value: {} } }],
  ])('rejects a lot with %s as an invalid payload', (_case, payload) => {
    expect(rejection(payload)).toMatchObject({ contractId: 'cid-lot', reason: 'invalid_payload' });
  });

  it('names the field that does not decode', () => {
    expect(rejection({ seq: '1.5' }).message).toContain('createArgument.seq');
  });
});
