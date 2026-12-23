/** What an update is worth another look for, and how large it is. */

import { reviewUpdate } from '../../src/register/checks';
import { estimateRequestSize } from '../../src/register/requestSize';
import { accelerationOperations } from '../../src/register/restate';
import { findUpdateWarnings, type UpdateWarningOptions } from '../../src/register/warnings';
import type { OcfStockConsolidation, OcfVestingAcceleration } from '../../src/types/native';
import type { UpdateOperation } from '../../src/types/register';
import { baseBook, stakeholder, stockClassSplit, stockIssuance, stockState, TestBook } from './bookFixtures';
import { split } from './registerFixtures';

const TODAY = '2024-07-01';
const acceleration = (id: string, date: string, quantity = '10'): OcfVestingAcceleration => ({
  object_type: 'TX_VESTING_ACCELERATION',
  id,
  date,
  security_id: 'S-A1',
  quantity,
  reason_text: 'Sale',
});
const record = (data: OcfVestingAcceleration): UpdateOperation => ({
  kind: 'record',
  type: 'vestingAcceleration',
  data,
});
const vesting = (...splits: Array<ReturnType<typeof split>>): TestBook =>
  new TestBook()
    .epoch('CLS-A', { splits })
    .record('stockIssuance', stockIssuance({ quantity: '100', vestings: [{ date: '2026-01-01', amount: '100' }] }))
    .state(
      stockState({
        quantity: '100',
        vesting: { kind: 'tranches', tranches: [{ date: '2026-01-01', amount: '100' }] },
      })
    );
const kinds = (book: TestBook, operations: UpdateOperation[], options: UpdateWarningOptions = {}): string[] =>
  findUpdateWarnings(book.index(), operations, { today: TODAY, ...options }).map(({ kind }) => kind);

describe('findUpdateWarnings', () => {
  it('has nothing to say about a plain update', () => {
    expect(kinds(baseBook(), [{ kind: 'record', type: 'stakeholder', data: stakeholder('SH-N') }])).toEqual([]);
  });

  it('notices an issuance that moves across a split in the units it had', () => {
    const book = (): TestBook => vesting(split('SPLIT', '2024-06-01', '2', '1'));
    const moved = (quantity: string, date: string): UpdateOperation[] => [
      { kind: 'edit', type: 'stockIssuance', data: stockIssuance({ quantity, date }) },
    ];
    expect(kinds(book(), moved('100', '2024-06-01'))).toEqual(['moved_across_split']);
    expect(kinds(book(), moved('200', '2024-06-01'))).toEqual([]);
    expect(kinds(book(), moved('100', '2024-05-31'))).toEqual([]);
  });

  it('notices a split recorded after one of its day that comes later by ID', () => {
    const recorded = (id: string): UpdateOperation[] => [
      { kind: 'record', type: 'stockClassSplit', data: stockClassSplit(id, 'CLS-A', '2024-06-01') },
    ];
    const book = (): TestBook => vesting(split('M', '2024-06-01', '3', '2'));
    expect(kinds(book(), recorded('A'))).toEqual(['same_day_split_order']);
    expect(kinds(book(), recorded('Z'))).toEqual([]);
  });

  it('notices a late acceleration, unless the lot is stated again', () => {
    const later = acceleration('AC-2', '2024-06-10', '20');
    const book = (): TestBook =>
      new TestBook()
        .epoch('CLS-A')
        .record('stockIssuance', stockIssuance({ quantity: '100', vestings: [{ date: '2024-05-01', amount: '100' }] }))
        .record('vestingAcceleration', later)
        .state(
          stockState({
            quantity: '100',
            vesting: { kind: 'tranches', tranches: [{ date: '2024-06-10', amount: '100' }] },
          })
        );
    const late = acceleration('AC-1', '2024-04-20');
    expect(kinds(book(), [record(late)])).toEqual(['acceleration_out_of_order']);
    expect(kinds(book(), accelerationOperations(book().index(), late))).toEqual([]);
  });

  it('notices an acceleration dated past a split that is still to come', () => {
    const book = (): TestBook => vesting(split('SPLIT', '2024-08-01', '2', '1'));
    expect(kinds(book(), [record(acceleration('AC', '2024-09-01'))])).toContain('acceleration_past_split');
    expect(kinds(book(), [record(acceleration('AC', '2024-07-15'))])).toEqual([]);
    expect(kinds(book(), [record(acceleration('AC', '2024-08-15'))], { today: '2024-08-15' })).not.toContain(
      'acceleration_past_split'
    );
  });

  it('notices an update above the request size', () => {
    const update: UpdateOperation[] = [{ kind: 'record', type: 'stakeholder', data: stakeholder('SH-N') }];
    expect(kinds(baseBook(), update, { maxRequestSize: 1_000 })).toEqual(['request_size']);
  });
});

describe('estimateRequestSize', () => {
  it('grows with what an update writes and with every lot an event names', () => {
    const lots = Array.from({ length: 400 }, (_, place) => `L-${place}`);
    const book = baseBook();
    for (const id of lots) {
      book
        .record('stockIssuance', stockIssuance({ id: `ISS-${id}`, security_id: id }))
        .state(stockState({ security_id: id, origin_transaction_id: `ISS-${id}` }));
    }
    const index = book.index();
    const consolidate = (count: number): UpdateOperation[] => {
      const consolidation: OcfStockConsolidation = {
        object_type: 'TX_STOCK_CONSOLIDATION',
        id: 'CON',
        date: TODAY,
        security_ids: lots.slice(0, count) as [string, ...string[]],
        resulting_security_id: 'S-CON',
      };
      const resultingIssuance = stockIssuance({ id: 'ISS-CON', security_id: 'S-CON', date: TODAY });
      return [{ kind: 'stockConsolidation', consolidation, resultingIssuance }];
    };
    const [few, many] = [100, 400].map((count) => estimateRequestSize(index, consolidate(count))) as [number, number];
    // On a sandbox a source took about 1,270 bytes
    expect((many - few) / 300).toBeGreaterThan(1_000);
    expect((many - few) / 300).toBeLessThan(1_700);
  });
});

describe('reviewUpdate', () => {
  it('gives the warnings about what the update writes, and not those of the rest of the book', () => {
    const reissue = (id: string, source: string): UpdateOperation => ({
      kind: 'stockReissuance',
      reissuance: {
        object_type: 'TX_STOCK_REISSUANCE',
        id,
        date: TODAY,
        security_id: source,
        resulting_security_ids: [source],
      },
      resulting: [],
    });
    const { warnings } = reviewUpdate(baseBook().index(), [reissue('RE', 'S-A1')]);
    expect(warnings.map(({ rule }) => rule)).toContain('result_is_source');
    const plain = reviewUpdate(baseBook().index(), [
      { kind: 'record', type: 'stakeholder', data: stakeholder('SH-N') },
    ]);
    expect(plain).toEqual({ errors: [], warnings: [] });
  });
});
