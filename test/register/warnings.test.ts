/** What an update is worth another look for, and how large it is. */

import { reviewUpdate } from '../../src/register/checks';
import { withLotCorrections } from '../../src/register/lotCorrections';
import { estimateRequestSize } from '../../src/register/requestSize';
import { findUpdateWarnings, type UpdateWarningOptions } from '../../src/register/warnings';
import type { OcfStockConsolidation, OcfVestingAcceleration, OcfVestingEvent } from '../../src/types/native';
import type { UpdateOperation } from '../../src/types/register';
import {
  baseBook,
  stakeholder,
  stockAcceptance,
  stockClassSplit,
  stockIssuance,
  stockLot,
  TestBook,
  vestingStart,
  vestingTerms,
} from './bookFixtures';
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
const create = (data: OcfVestingAcceleration): UpdateOperation => ({
  kind: 'create',
  type: 'vestingAcceleration',
  data,
});
const vesting = (...splits: Array<ReturnType<typeof split>>): TestBook =>
  new TestBook()
    .classSplits('CLS-A', splits)
    .record('stockIssuance', stockIssuance({ quantity: '100', vestings: [{ date: '2026-01-01', amount: '100' }] }))
    .lot(
      stockLot({
        quantity: '100',
        vesting: { kind: 'tranches', tranches: [{ date: '2026-01-01', amount: '100' }] },
      })
    );
const kinds = (book: TestBook, operations: UpdateOperation[], options: UpdateWarningOptions = {}): string[] =>
  findUpdateWarnings(book.index(), operations, { today: TODAY, ...options }).map(({ kind }) => kind);

describe('findUpdateWarnings', () => {
  it('has nothing to say about a plain update', () => {
    expect(kinds(baseBook(), [{ kind: 'create', type: 'stakeholder', data: stakeholder('SH-N') }])).toEqual([]);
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

  it('notices a lot that the update leaves behind its records, unless the update states it', () => {
    const book = (): TestBook => vesting().record('vestingAcceleration', acceleration('AC-2', '2024-06-10', '20'));
    const late = [create(acceleration('AC-1', '2024-04-20'))];
    expect(findUpdateWarnings(book().index(), late, { today: TODAY })).toMatchObject([
      {
        kind: 'lot_to_correct',
        operationIndex: null,
        message: expect.stringContaining('withLotCorrections') as string,
      },
    ]);
    expect(kinds(book(), withLotCorrections(book().index(), late))).toEqual([]);
  });

  it('notices a split recorded behind records that the update leaves as they are', () => {
    const recorded: UpdateOperation = {
      kind: 'create',
      type: 'stockClassSplit',
      data: stockClassSplit('SPLIT', 'CLS-A', '2024-01-01'),
    };
    const book = (): TestBook => baseBook().record('stockAcceptance', stockAcceptance('ACC', 'S-A1'));
    expect(kinds(book(), [recorded])).toEqual(['lot_to_correct', 'split_behind_records']);
    const corrected: UpdateOperation = {
      kind: 'edit',
      type: 'stockIssuance',
      data: stockIssuance({ quantity: '1200' }),
    };
    expect(kinds(book(), [recorded, corrected])).toEqual([]);
  });

  it('notices a shared lot that keeps its quantity when one of its events is deleted', () => {
    const lot = (letter: string, quantity: string) =>
      stockIssuance({ id: `ISS-${letter}`, security_id: `S-${letter}`, quantity });
    const book = (): TestBook =>
      new TestBook()
        .classSplits('CLS-A')
        .record('stockIssuance', lot('A', '100'))
        .record('stockConversion', {
          object_type: 'TX_STOCK_CONVERSION',
          id: 'CV',
          date: '2024-01-01',
          security_id: 'S-A',
          quantity_converted: '100',
          resulting_security_ids: ['S-L'],
        })
        .record('stockIssuance', lot('L', '300'))
        .lot(stockLot({ security_id: 'S-L', issuance_id: 'ISS-L', quantity: '300' }));
    const undo: UpdateOperation = { kind: 'delete', type: 'stockConversion', objectId: 'CV' };
    expect(kinds(book(), [undo])).toEqual(['shared_lot']);
    expect(kinds(book(), [undo, { kind: 'edit', type: 'stockIssuance', data: lot('L', '200') }])).toEqual([]);
    expect(kinds(book(), [undo, { kind: 'delete', type: 'stockIssuance', objectId: 'ISS-L' }])).toEqual([]);
  });

  it('notices an acceleration dated past a split that is still to come', () => {
    const book = (): TestBook => vesting(split('SPLIT', '2024-08-01', '2', '1'));
    expect(kinds(book(), [create(acceleration('AC', '2024-09-01'))])).toContain('acceleration_past_split');
    expect(kinds(book(), [create(acceleration('AC', '2024-07-15'))])).toEqual([]);
    expect(kinds(book(), [create(acceleration('AC', '2024-08-15'))], { today: '2024-08-15' })).not.toContain(
      'acceleration_past_split'
    );
  });

  describe('a vested snapshot of a lot on vesting terms', () => {
    const met: OcfVestingEvent = {
      object_type: 'TX_VESTING_EVENT',
      id: 'VE',
      date: '2024-06-15',
      security_id: 'S-A1',
      vesting_condition_id: 'milestone',
    };
    const counted = { as_of: '2024-06-15', vested: '100' };
    const onTerms = (snapshot: typeof counted | null, isMet = true): TestBook => {
      const book = new TestBook()
        .record('vestingTerms', vestingTerms('VT'))
        .classSplits('CLS-A')
        .record('stockIssuance', stockIssuance({ quantity: '100', vesting_terms_id: 'VT' }))
        .record('vestingStart', vestingStart('VS', 'S-A1'))
        .lot(stockLot({ quantity: '100', vesting: { kind: 'on_terms', vesting_terms_id: 'VT' }, snapshot }));
      return isMet ? book.record('vestingEvent', met) : book;
    };
    const remove: UpdateOperation = { kind: 'delete', type: 'vestingEvent', objectId: 'VE' };
    const edit = (fields: Partial<OcfVestingEvent>): UpdateOperation => ({
      kind: 'edit',
      type: 'vestingEvent',
      data: { ...met, ...fields },
    });
    const state = (vested: string, asOf = '2024-07-01'): UpdateOperation => ({
      kind: 'vestingSnapshot',
      securityId: 'S-A1',
      asOf,
      vested,
    });

    it('may count a vesting record that is corrected or deleted', () => {
      expect(kinds(onTerms(counted), [remove])).toEqual(['snapshot_to_review']);
      expect(kinds(onTerms(counted), [edit({ date: '2024-09-01' })])).toEqual(['snapshot_to_review']);
      expect(kinds(onTerms(counted), [{ kind: 'delete', type: 'vestingStart', objectId: 'VS' }])).toEqual([
        'snapshot_to_review',
      ]);
      expect(kinds(onTerms(counted), [edit({ comments: ['Confirmed'] })])).toEqual([]);
      expect(kinds(onTerms(null), [remove])).toEqual([]);
      expect(kinds(onTerms(counted), [remove, state('0')])).toEqual([]);
    });

    it('is of no more than the terms and the records on the lot give', () => {
      expect(kinds(onTerms(null), [state('100')])).toEqual([]);
      expect(kinds(onTerms(null), [state('100', '2024-06-14')])).toEqual(['snapshot_above_terms']);
      expect(kinds(onTerms(null, false), [state('1')])).toEqual(['snapshot_above_terms']);
      expect(kinds(onTerms(null), [remove, state('100')])).toEqual(['snapshot_above_terms']);
      const recorded: UpdateOperation = { kind: 'create', type: 'vestingEvent', data: met };
      expect(kinds(onTerms(null, false), [recorded, state('100')])).toEqual([]);
      const sale = create(acceleration('AC', '2024-06-20', '40'));
      expect(kinds(onTerms(null, false), [sale, state('40')])).toEqual([]);
      expect(kinds(onTerms(null, false), [sale, state('41')])).toEqual(['snapshot_above_terms']);
    });
  });

  it('notices an update above the request size', () => {
    const update: UpdateOperation[] = [{ kind: 'create', type: 'stakeholder', data: stakeholder('SH-N') }];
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
        .lot(stockLot({ security_id: id, issuance_id: `ISS-${id}` }));
    }
    const index = book.index();
    const consolidate = (count: number): UpdateOperation[] => {
      const consolidation: OcfStockConsolidation = {
        object_type: 'TX_STOCK_CONSOLIDATION',
        id: 'CON',
        date: TODAY,
        security_ids: lots.slice(0, count),
        resulting_security_id: 'S-CON',
      };
      const resultingIssuance = stockIssuance({ id: 'ISS-CON', security_id: 'S-CON', date: TODAY });
      return [{ kind: 'create', type: 'stockConsolidation', data: consolidation, outputs: [resultingIssuance] }];
    };
    const [few, many] = [100, 400].map((count) => estimateRequestSize(index, consolidate(count))) as [number, number];
    // On a sandbox a source took about 1,270 bytes
    expect((many - few) / 300).toBeGreaterThan(1_000);
    expect((many - few) / 300).toBeLessThan(1_700);
  });

  it('reads only what the update names, however large the book', () => {
    const index = baseBook().index();
    const lists = [jest.spyOn(index, 'records'), jest.spyOn(index, 'lots'), jest.spyOn(index, 'shards')];
    const size = estimateRequestSize(index, [
      { kind: 'create', type: 'stakeholder', data: stakeholder('SH-N') },
      { kind: 'vestingSnapshot', securityId: 'S-A1', asOf: TODAY, vested: '1' },
    ]);
    expect(size).toBeGreaterThan(6_000);
    for (const list of lists) expect(list).not.toHaveBeenCalled();
  });
});

describe('reviewUpdate', () => {
  it('gives the warnings about what the update writes, and not those of the rest of the book', () => {
    const issued = stockIssuance({
      id: 'ISS-N',
      security_id: 'S-N',
      custom_id: 'CS-N',
      share_price: { amount: '-1', currency: 'USD' },
    });
    const { warnings } = reviewUpdate(baseBook().index(), [{ kind: 'create', type: 'stockIssuance', data: issued }]);
    expect(warnings.map(({ rule }) => rule)).toContain('negative_quantity');
    const plain = reviewUpdate(baseBook().index(), [
      { kind: 'create', type: 'stakeholder', data: stakeholder('SH-N') },
    ]);
    expect(plain).toEqual({ errors: [], warnings: [] });
  });
});
