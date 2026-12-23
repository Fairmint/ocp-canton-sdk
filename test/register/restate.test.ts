/** A lot's state as a record entered late needs it. */

import { accelerationOperations, restateLotAt } from '../../src/register/restate';
import type { OcfStockIssuance, OcfVestingAcceleration } from '../../src/types/native';
import type { RecordedSplit, StockSecurityState } from '../../src/types/register';
import { baseBook, stakeholder, stockClass, stockIssuance, stockState, TestBook } from './bookFixtures';
import { split } from './registerFixtures';

const TWO_FOR_ONE = split('SPLIT', '2024-05-01', '2', '1');

const acceleration = (id: string, date: string, quantity: string): OcfVestingAcceleration => ({
  object_type: 'TX_VESTING_ACCELERATION',
  id,
  date,
  security_id: 'S-A1',
  quantity,
  reason_text: 'Sale',
});

/** A lot of 100 shares that all vest at the start of 2025, but for what the state says. */
const vestingBook = (
  state: Partial<StockSecurityState>,
  splits: RecordedSplit[] = [TWO_FOR_ONE],
  issuance: Partial<OcfStockIssuance> = {}
): TestBook =>
  new TestBook()
    .record('stakeholder', stakeholder('SH-A'))
    .record('stockClass', stockClass('CLS-A'))
    .epoch('CLS-A', { splits })
    .record(
      'stockIssuance',
      stockIssuance({ quantity: '100', vestings: [{ date: '2025-01-01', amount: '100' }], ...issuance })
    )
    .state(stockState({ quantity: '100', ...state }));

describe('accelerationOperations', () => {
  it('writes one that comes in date order alone', () => {
    const first = acceleration('AC-1', '2024-04-20', '10');
    const tranches = [{ date: '2025-01-01', amount: '100' }];
    const book = vestingBook({ vesting: { kind: 'tranches', tranches } });
    expect(accelerationOperations(book.index(), first)).toEqual([
      { kind: 'record', type: 'vestingAcceleration', data: first },
    ]);
  });

  it('states the lot again after one that comes late, before a split and another acceleration', () => {
    const late = acceleration('AC-1', '2024-04-20', '10');
    const book = vestingBook({
      quantity: '200',
      split_epoch: 1,
      last_event_date: '2024-06-10',
      vesting: {
        kind: 'tranches',
        tranches: [
          { date: '2024-06-10', amount: '20' },
          { date: '2025-01-01', amount: '180' },
        ],
      },
    }).record('vestingAcceleration', acceleration('AC-2', '2024-06-10', '20'));
    const operations = accelerationOperations(book.index(), late);
    // Of 200 shares 20 vest in April and 20 more in June. Drawn as it is written, it would take June's
    expect(operations).toEqual([
      { kind: 'record', type: 'vestingAcceleration', data: late },
      {
        kind: 'setState',
        state: expect.objectContaining({
          security_id: 'S-A1',
          last_event_date: '2024-06-10',
          quantity: '200',
          vesting: {
            kind: 'tranches',
            tranches: [
              { date: '2024-04-20', amount: '20' },
              { date: '2024-06-10', amount: '20' },
              { date: '2025-01-01', amount: '160' },
            ],
          },
        }),
      },
    ]);
  });

  it('writes one alone that comes late and leaves the lot as it would have', () => {
    const tranches = [
      { date: '2024-02-01', amount: '10' },
      { date: '2025-01-01', amount: '90' },
    ];
    const book = vestingBook({ vesting: { kind: 'tranches', tranches } }, []).record(
      'vestingAcceleration',
      acceleration('AC-0', '2024-02-01', '10')
    );
    expect(accelerationOperations(book.index(), acceleration('AC-1', '2024-02-01', '5'))).toHaveLength(1);
  });

  it('writes one alone on a lot that has ended or vests by no tranches', () => {
    const late = acceleration('AC-1', '2024-04-20', '10');
    const later = acceleration('AC-2', '2024-06-10', '20');
    expect(accelerationOperations(baseBook().record('vestingAcceleration', later).index(), late)).toHaveLength(1);
    const onTerms = vestingBook({ vesting: { kind: 'on_terms', vesting_terms_id: 'VT' } });
    expect(accelerationOperations(onTerms.record('vestingAcceleration', later).index(), late)).toHaveLength(1);
    const ended = new TestBook().record('stockIssuance', stockIssuance());
    expect(accelerationOperations(ended.index(), late)).toHaveLength(1);
  });
});

describe('restateLotAt', () => {
  const taken: Partial<StockSecurityState> = { quantity: '200', split_epoch: 1, last_event_date: '2024-06-10' };

  it('sets a lot back before the split, with the accelerations up to the date', () => {
    const book = vestingBook({
      ...taken,
      derived_ids: true,
      vesting: { kind: 'tranches', tranches: [{ date: '2024-06-10', amount: '200' }] },
    })
      .record('vestingAcceleration', acceleration('AC-1', '2024-03-01', '30'))
      .record('vestingAcceleration', acceleration('AC-2', '2024-06-10', '140'));
    expect(restateLotAt(book.index(), 'S-A1', '2024-04-01')).toEqual({
      security_id: 'S-A1',
      issue_date: '2024-01-01',
      last_event_date: '2024-04-01',
      origin_transaction_id: 'ISS-A1',
      quantity: '100',
      stakeholder_id: 'SH-A',
      stock_class_id: 'CLS-A',
      vesting: {
        kind: 'tranches',
        tranches: [
          { date: '2024-03-01', amount: '30' },
          { date: '2025-01-01', amount: '70' },
        ],
      },
      snapshot: null,
      accelerated_since_snapshot: null,
      derived_ids: true,
    });
  });

  it('dates a lot no earlier than its issuance, and refuses one issued after the split', () => {
    const issued = (date: string): TestBook => vestingBook({ ...taken, issue_date: date }, [TWO_FOR_ONE], { date });
    expect(restateLotAt(issued('2024-04-15').index(), 'S-A1', '2024-04-01').last_event_date).toBe('2024-04-15');
    expect(() => restateLotAt(issued('2024-05-01').index(), 'S-A1', '2024-04-01')).toThrow('correct one of the dates');
  });

  it('refuses a lot that is on hold, was so after the date, or is gone', () => {
    const hold = {
      hold_id: 'HOLD',
      hold_type: 'STOP_TRANSFER' as const,
      reference: 'CASE',
      date: '2024-03-01',
      split_epoch: 0,
      quantity: null,
    };
    const set = (state: Partial<StockSecurityState>) => () =>
      restateLotAt(vestingBook({ ...taken, ...state }).index(), 'S-A1', '2024-04-01');
    expect(set({ holds: [hold], hold_events_through: '2024-03-01' })).toThrow('is on hold');
    expect(set({ hold_events_through: '2024-04-02' })).toThrow('after 2024-04-01');
    expect(set({ hold_events_through: '2024-04-01' })).not.toThrow();
    expect(() => restateLotAt(new TestBook().index(), 'S-A1', '2024-04-01')).toThrow('not outstanding');
  });

  it('asks for a snapshot on vesting terms in the units of the date', () => {
    const book = (): TestBook =>
      vestingBook({
        ...taken,
        vesting: { kind: 'on_terms', vesting_terms_id: 'VT' },
        snapshot: { as_of: '2024-04-01', vested: '50' },
      });
    expect(() => restateLotAt(book().index(), 'S-A1', '2024-04-01')).toThrow('give the snapshot');
    const snapshot = { as_of: '2024-04-01', vested: '25' };
    expect(restateLotAt(book().index(), 'S-A1', '2024-04-01', { snapshot })).toMatchObject({
      vesting: { kind: 'on_terms', vesting_terms_id: 'VT' },
      snapshot,
    });
  });
});
