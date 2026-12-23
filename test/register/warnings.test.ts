/** What an update is worth another look for, and how large it is. */

import { reviewUpdate } from '../../src/register/checks';
import { encodeFields } from '../../src/register/ids';
import { estimateRequestSize } from '../../src/register/requestSize';
import { accelerationOperations, restateLotAfter } from '../../src/register/restate';
import { findUpdateWarnings, type UpdateWarningOptions } from '../../src/register/warnings';
import type { OcfStockConsolidation, OcfVestingAcceleration } from '../../src/types/native';
import type { UpdateOperation } from '../../src/types/register';
import {
  baseBook,
  stakeholder,
  stockClass,
  stockClassSplit,
  stockIssuance,
  stockState,
  TestBook,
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

  describe('about the vesting that an update leaves a lot with', () => {
    const vestings = [
      { date: '2025-01-01', amount: '100' },
      { date: '2026-01-01', amount: '100' },
    ];
    const issuance = stockIssuance({ quantity: '200', vestings });
    const tranches = (...list: Array<[string, string]>) => ({
      kind: 'tranches' as const,
      tranches: list.map(([date, amount]) => ({ date, amount })),
    });
    /** A lot of 200 shares, 50 of the second tranche accelerated to June 2025. */
    const accelerated = (): TestBook =>
      new TestBook()
        .epoch('CLS-A')
        .record('stockIssuance', issuance)
        .record('vestingAcceleration', acceleration('AC-9', '2025-06-01', '50'))
        .state(
          stockState({
            quantity: '200',
            vesting: tranches(['2025-01-01', '100'], ['2025-06-01', '50'], ['2026-01-01', '50']),
          })
        );
    const corrected = (operations: UpdateOperation[]): UpdateOperation[] => [
      ...operations,
      { kind: 'setState', state: restateLotAfter(accelerated().index(), 'S-A1', operations) },
    ];

    it('notices an acceleration or a schedule corrected without the lot', () => {
      const edits: UpdateOperation[] = [
        { kind: 'edit', type: 'vestingAcceleration', data: acceleration('AC-9', '2025-06-01', '5') },
        { kind: 'edit', type: 'vestingAcceleration', data: acceleration('AC-9', '2025-07-01', '50') },
        { kind: 'delete', type: 'vestingAcceleration', objectId: 'AC-9' },
        {
          kind: 'edit',
          type: 'stockIssuance',
          data: { ...issuance, vestings: [{ date: '2035-01-01', amount: '200' }] },
        },
      ];
      for (const edit of edits) {
        expect(kinds(accelerated(), [edit])).toEqual(['vesting_differs']);
        expect(kinds(accelerated(), corrected([edit]))).toEqual([]);
      }
      const comment: UpdateOperation = {
        kind: 'edit',
        type: 'vestingAcceleration',
        data: { ...acceleration('AC-9', '2025-06-01', '50'), comments: ['Checked'] },
      };
      expect(kinds(accelerated(), [comment])).toEqual([]);
    });

    it('notices a state that its records do not give, and passes over one stated by hand before', () => {
      const [state] = corrected([]) as Array<Extract<UpdateOperation, { kind: 'setState' }>>;
      if (state === undefined) throw new Error('no state');
      expect(kinds(accelerated(), [state])).toEqual([]);
      const vested: UpdateOperation = { ...state, state: { ...state.state, vesting: { kind: 'none' } } };
      expect(kinds(accelerated(), [vested])).toEqual(['vesting_differs']);
      const byHand = (): TestBook =>
        new TestBook()
          .epoch('CLS-A')
          .record('stockIssuance', issuance)
          .state(stockState({ quantity: '200', vesting: tranches(['2027-01-01', '200']) }));
      expect(kinds(byHand(), [record(acceleration('AC-1', '2024-06-01'))])).toEqual([]);
    });

    it('notices two late accelerations whose operations were worked out one by one', () => {
      const pair = (first: OcfVestingAcceleration, second: OcfVestingAcceleration): UpdateOperation[] =>
        [first, second].flatMap((one) => accelerationOperations(accelerated().index(), one));
      const lost = pair(acceleration('AC-1', '2025-08-01', '20'), acceleration('AC-2', '2024-07-01', '120'));
      expect(kinds(accelerated(), lost)).toEqual(['vesting_differs']);
      const both = [acceleration('AC-1', '2024-06-01', '70'), acceleration('AC-2', '2024-07-01', '60')] as const;
      expect(kinds(accelerated(), pair(...both))).toEqual(['acceleration_out_of_order']);
      expect(kinds(accelerated(), accelerationOperations(accelerated().index(), both))).toEqual([]);
    });

    it('notices accelerations out of date order within the update, also on a lot it issues', () => {
      const [late, early] = [acceleration('AC-5', '2025-06-01', '50'), acceleration('AC-3', '2024-06-01', '120')];
      const plain = (): TestBook =>
        new TestBook()
          .epoch('CLS-A')
          .record('stockIssuance', issuance)
          .state(stockState({ quantity: '200', vesting: { kind: 'tranches', tranches: vestings } }));
      expect(kinds(plain(), [record(late), record(early)])).toEqual(['acceleration_out_of_order']);
      expect(kinds(plain(), [record(early), record(late)])).toEqual([]);
      const issue: UpdateOperation = { kind: 'record', type: 'stockIssuance', data: issuance };
      const empty = (): TestBook => new TestBook().epoch('CLS-A');
      expect(kinds(empty(), [issue, record(late), record(early)])).toEqual(['acceleration_out_of_order']);
      expect(kinds(empty(), [issue, record(early), record(late)])).toEqual([]);
    });

    it('asks for a new snapshot when an acceleration that one counts is corrected', () => {
      const onTerms = (state: Parameters<typeof stockState>[0]): TestBook =>
        new TestBook()
          .epoch('CLS-A')
          .record('stockIssuance', stockIssuance({ quantity: '200', vesting_terms_id: 'VT' }))
          .record('vestingAcceleration', acceleration('AC-9', '2024-02-01', '50'))
          .state(stockState({ quantity: '200', vesting: { kind: 'on_terms', vesting_terms_id: 'VT' }, ...state }));
      const gone: UpdateOperation[] = [{ kind: 'delete', type: 'vestingAcceleration', objectId: 'AC-9' }];
      expect(kinds(onTerms({ accelerated_since_snapshot: '50' }), gone)).toEqual(['vesting_differs']);
      expect(kinds(onTerms({ snapshot: { as_of: '2024-02-01', vested: '50' } }), gone)).toEqual(['vesting_differs']);
      expect(kinds(onTerms({}), gone)).toEqual([]);
    });
  });

  it('notices a shared lot of another class that keeps its quantity when one of its events is deleted', () => {
    const lot = (letter: string, quantity: string, stockClassId = 'CLS-A') =>
      stockIssuance({ id: `ISS-${letter}`, security_id: `S-${letter}`, quantity, stock_class_id: stockClassId });
    const conversion = (id: string, source: string, quantity: string) => ({
      object_type: 'TX_STOCK_CONVERSION' as const,
      id,
      date: '2024-01-01',
      security_id: source,
      quantity_converted: quantity,
      resulting_security_ids: ['S-L'],
    });
    const shared = (): TestBook =>
      new TestBook()
        .record('stockClass', stockClass('CLS-A'))
        .record('stockClass', stockClass('CLS-B'))
        .epoch('CLS-A')
        .epoch('CLS-B')
        .record('stockIssuance', lot('A', '100'))
        .record('stockIssuance', lot('B', '200'))
        .record('stockConversion', conversion('CV-1', 'S-A', '100'))
        .record('stockConversion', conversion('CV-2', 'S-B', '200'))
        .claim('unwritten_output', encodeFields(['TX_STOCK_CONVERSION', 'CV-2', 'S-L']))
        .record('stockIssuance', lot('L', '300', 'CLS-B'))
        .state(
          stockState({
            security_id: 'S-L',
            origin_transaction_id: 'ISS-L',
            quantity: '300',
            stock_class_id: 'CLS-B',
          })
        );
    const back = (
      letter: string,
      quantity: string,
      stockClassId = 'CLS-A',
      seq: number | null = 1
    ): UpdateOperation => ({
      kind: 'setState',
      state: {
        security_id: `S-${letter}`,
        issue_date: '2024-01-01',
        last_event_date: '2024-01-01',
        origin_transaction_id: `ISS-${letter}`,
        quantity,
        stakeholder_id: 'SH-A',
        stock_class_id: stockClassId,
        vesting: { kind: 'none' },
        snapshot: null,
        accelerated_since_snapshot: null,
        derived_ids: false,
        seq,
      },
    });
    const undo = (id: string, letter: string, quantity: string): UpdateOperation[] => [
      { kind: 'delete', type: 'stockConversion', objectId: id },
      back(letter, quantity),
    ];
    const to = (quantity: string): UpdateOperation[] => [
      { kind: 'edit', type: 'stockIssuance', data: lot('L', quantity, 'CLS-B') },
      back('L', quantity, 'CLS-B', null),
    ];
    // Whichever of the two wrote it
    expect(kinds(shared(), undo('CV-2', 'B', '200'))).toEqual(['shared_lot']);
    expect(kinds(shared(), undo('CV-1', 'A', '100'))).toEqual(['shared_lot']);
    expect(kinds(shared(), [...undo('CV-2', 'B', '200'), ...to('100')])).toEqual([]);
    // Written again with another date, it still has its part
    const again: UpdateOperation = {
      kind: 'stockConversion',
      conversion: conversion('CV-3', 'S-B', '200'),
      resulting: [],
      balance: null,
    };
    expect(kinds(shared(), [...undo('CV-2', 'B', '200'), again])).toEqual([]);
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
        security_ids: lots.slice(0, count),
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

  it('reads only what the update names, however large the book', () => {
    const index = baseBook().index();
    const lists = [jest.spyOn(index, 'records'), jest.spyOn(index, 'states'), jest.spyOn(index, 'shards')];
    const size = estimateRequestSize(index, [
      { kind: 'record', type: 'stakeholder', data: stakeholder('SH-N') },
      { kind: 'endState', securityId: 'S-A1' },
    ]);
    expect(size).toBeGreaterThan(6_000);
    for (const list of lists) expect(list).not.toHaveBeenCalled();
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
