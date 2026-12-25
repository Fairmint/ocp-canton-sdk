/** Which stock lots an update leaves behind their records, and what a `correctLot` states of them. */

import {
  correctLotAfter,
  findLotsToCorrect,
  lotVestingOf,
  withLotCorrections,
} from '../../src/register/lotCorrections';
import type { OcfStockIssuance, OcfVestingAcceleration, Vesting } from '../../src/types/native';
import type { LotVesting, OpenHold, RecordedSplit, StockLotState, UpdateOperation } from '../../src/types/register';
import {
  baseBook,
  stakeholder,
  stockClass,
  stockClassSplit,
  stockIssuance,
  stockLot,
  stockTransfer,
  TestBook,
} from './bookFixtures';
import { split } from './registerFixtures';

const TWO_FOR_ONE = split('SPLIT', '2024-05-01', '2', '1');
const TAKEN: Partial<StockLotState> = {
  quantity: '200',
  splits_applied: [TWO_FOR_ONE],
  last_event_date: '2024-06-10',
};

const tranches = (...list: Array<[string, string]>): { kind: 'tranches'; tranches: Vesting[] } => ({
  kind: 'tranches',
  tranches: list.map(([date, amount]) => ({ date, amount })),
});

const acceleration = (id: string, date: string, quantity: string): OcfVestingAcceleration => ({
  object_type: 'TX_VESTING_ACCELERATION',
  id,
  date,
  security_id: 'S-A1',
  quantity,
  reason_text: 'Sale',
});
const accelerate = (id: string, date: string, quantity: string): UpdateOperation => ({
  kind: 'create',
  type: 'vestingAcceleration',
  data: acceleration(id, date, quantity),
});
const editIssuance = (data: OcfStockIssuance): UpdateOperation => ({ kind: 'edit', type: 'stockIssuance', data });
const recordSplit: UpdateOperation = {
  kind: 'create',
  type: 'stockClassSplit',
  data: stockClassSplit('SPLIT', 'CLS-A', '2024-05-01'),
};

const ISSUANCE = stockIssuance({ quantity: '100', vestings: [{ date: '2025-01-01', amount: '100' }] });

/** A lot of 100 shares that all vest at the start of 2025, but for what the overrides say. */
const vestingBook = (
  lot: Partial<StockLotState> = {},
  splits: RecordedSplit[] = [],
  issuance: Partial<OcfStockIssuance> = {}
): TestBook =>
  new TestBook()
    .record('stakeholder', stakeholder('SH-A'))
    .record('stockClass', stockClass('CLS-A'))
    .classSplits('CLS-A', splits)
    .record('stockIssuance', { ...ISSUANCE, ...issuance })
    .lot(stockLot({ quantity: '100', vesting: tranches(['2025-01-01', '100']), ...lot }));

const found = (book: TestBook, operations: UpdateOperation[]) =>
  findLotsToCorrect(book.index(), operations).map(({ securityId, reason, operationIndex }) => [
    securityId,
    reason,
    operationIndex,
  ]);

const vestingAfter = (book: TestBook, operations: UpdateOperation[]): LotVesting | null =>
  correctLotAfter(book.index(), 'S-A1', operations).lot.vesting;

describe('lotVestingOf', () => {
  it('takes the tranches before the terms, and none as vested', () => {
    expect(lotVestingOf(stockIssuance())).toEqual({ kind: 'none' });
    expect(lotVestingOf(stockIssuance({ vesting_terms_id: 'VT' }))).toEqual({
      kind: 'on_terms',
      vesting_terms_id: 'VT',
    });
    expect(lotVestingOf({ ...ISSUANCE, vesting_terms_id: 'VT' })).toEqual(tranches(['2025-01-01', '100']));
  });
});

describe('findLotsToCorrect', () => {
  it('finds nothing where the ledger brings the lot along by itself', () => {
    expect(found(baseBook(), [{ kind: 'create', type: 'stakeholder', data: stakeholder('SH-N') }])).toEqual([]);
    // Accelerations in date order, a split after the lot's last event, an edit of a lot that vests as issued
    expect(
      found(vestingBook(), [accelerate('AC-1', '2024-03-01', '5'), accelerate('AC-2', '2024-04-01', '5')])
    ).toEqual([]);
    expect(found(vestingBook(), [recordSplit])).toEqual([]);
    expect(found(vestingBook(), [editIssuance({ ...ISSUANCE, quantity: '90' })])).toEqual([]);
  });

  it('finds the open lots of a class that a split lands behind, before the event that ends one', () => {
    const late = (): TestBook => vestingBook({ last_event_date: '2024-06-10' });
    expect(found(late(), [recordSplit])).toEqual([['S-A1', 'splits', 1]]);
    const transfer: UpdateOperation = {
      kind: 'create',
      type: 'stockTransfer',
      data: stockTransfer({ date: '2024-07-01', quantity: '200' }),
      outputs: [stockIssuance({ id: 'ISS-B1', security_id: 'S-B1', date: '2024-07-01', quantity: '200' })],
    };
    expect(found(late(), [recordSplit, transfer])).toEqual([['S-A1', 'splits', 1]]);
    const ended = vestingBook({
      last_event_date: '2024-06-10',
      ended: {
        ended_by: { objectType: 'TX_STOCK_TRANSFER', objectId: 'TR-1' },
        wrote: ['S-B1'],
        accelerated_since: false,
      },
    });
    expect(found(ended, [recordSplit])).toEqual([]);
  });

  it('finds the lots that hold a split that is deleted or corrected', () => {
    const taken = (): TestBook =>
      vestingBook({ ...TAKEN, vesting: tranches(['2025-01-01', '200']) }, [TWO_FOR_ONE]).record(
        'stockClassSplit',
        stockClassSplit('SPLIT', 'CLS-A', '2024-05-01')
      );
    expect(found(taken(), [{ kind: 'delete', type: 'stockClassSplit', objectId: 'SPLIT' }])).toEqual([
      ['S-A1', 'splits', 1],
    ]);
    const edited = (date: string): UpdateOperation => ({
      kind: 'edit',
      type: 'stockClassSplit',
      data: { ...stockClassSplit('SPLIT', 'CLS-A', date), split_ratio: { numerator: '3', denominator: '1' } },
    });
    expect(found(taken(), [edited('2024-05-01')])).toEqual([['S-A1', 'splits', 1]]);
    expect(found(taken(), [edited('2024-07-01')])).toEqual([['S-A1', 'splits', 1]]);
  });

  it('finds a lot whose accelerations are corrected, deleted or out of date order', () => {
    const accelerated = (): TestBook =>
      vestingBook({ vesting: tranches(['2024-06-10', '20'], ['2025-01-01', '80']) }).record(
        'vestingAcceleration',
        acceleration('AC', '2024-06-10', '20')
      );
    const edit = (data: OcfVestingAcceleration): UpdateOperation => ({
      kind: 'edit',
      type: 'vestingAcceleration',
      data,
    });
    for (const operation of [
      edit(acceleration('AC', '2024-06-10', '10')),
      edit(acceleration('AC', '2024-06-11', '20')),
      { kind: 'delete', type: 'vestingAcceleration', objectId: 'AC' } as const,
      accelerate('AC-2', '2024-04-20', '5'),
      editIssuance({ ...ISSUANCE, quantity: '90' }),
    ]) {
      expect(found(accelerated(), [operation])).toEqual([['S-A1', 'vesting', 1]]);
    }
    expect(found(accelerated(), [accelerate('AC-2', '2024-07-01', '5')])).toEqual([]);
    expect(
      found(accelerated(), [edit({ ...acceleration('AC', '2024-06-10', '20.0'), comments: ['Checked'] })])
    ).toEqual([]);
    const { vestings: _, ...vested } = ISSUANCE;
    expect(found(accelerated(), [editIssuance(vested)])).toEqual([]);
  });

  it('finds an ended lot that an acceleration on it is corrected or that an undone event reopens', () => {
    const ended = (accelerated_since: boolean): TestBook =>
      vestingBook({
        vesting: tranches(['2024-06-10', '20'], ['2025-01-01', '80']),
        ended: {
          ended_by: { objectType: 'TX_STOCK_RETRACTION', objectId: 'RT' },
          wrote: [],
          accelerated_since,
        },
      })
        .record('vestingAcceleration', acceleration('AC', '2024-06-10', '20'))
        .record('stockRetraction', {
          object_type: 'TX_STOCK_RETRACTION',
          id: 'RT',
          date: '2024-06-20',
          security_id: 'S-A1',
          reason_text: 'Error',
        });
    const reopen: UpdateOperation = { kind: 'delete', type: 'stockRetraction', objectId: 'RT' };
    expect(found(ended(false), [{ kind: 'delete', type: 'vestingAcceleration', objectId: 'AC' }])).toEqual([
      ['S-A1', 'vesting', 1],
    ]);
    expect(found(ended(false), [accelerate('AC-2', '2024-06-01', '5')])).toEqual([]);
    expect(found(ended(false), [reopen])).toEqual([]);
    expect(found(ended(true), [reopen])).toEqual([['S-A1', 'vesting', 1]]);
    expect(found(ended(false), [accelerate('AC-2', '2024-06-01', '5'), reopen])).toEqual([['S-A1', 'vesting', 2]]);
  });

  it('finds a lot issued in the update after accelerations out of order', () => {
    const issue: UpdateOperation = { kind: 'create', type: 'stockIssuance', data: ISSUANCE };
    const book = (): TestBook => new TestBook().classSplits('CLS-A');
    const [early, late] = [accelerate('AC-1', '2024-04-01', '5'), accelerate('AC-2', '2024-05-01', '5')];
    expect(found(book(), [issue, early, late])).toEqual([]);
    expect(found(book(), [issue, late, early])).toEqual([['S-A1', 'vesting', 3]]);
  });

  it('leaves out a lot that the update corrects already', () => {
    const book = vestingBook({ last_event_date: '2024-06-10' }).index();
    const completed = withLotCorrections(book, [recordSplit]);
    expect(completed.map(({ kind }) => kind)).toEqual(['create', 'correctLot']);
    expect(findLotsToCorrect(book, completed)).toEqual([]);
    expect(withLotCorrections(book, completed)).toEqual(completed);
  });

  it('refuses an index without record data', () => {
    const index = baseBook().index();
    Object.defineProperty(index, 'retainsPayloads', { value: false });
    expect(() => findLotsToCorrect(index, [])).toThrow('read the book with its payloads');
  });
});

describe('correctLotAfter', () => {
  it('replays a late acceleration before a split and another acceleration', () => {
    const book = vestingBook({ ...TAKEN, vesting: tranches(['2024-06-10', '20'], ['2025-01-01', '180']) }, [
      TWO_FOR_ONE,
    ]).record('vestingAcceleration', acceleration('AC-2', '2024-06-10', '20'));
    // Of 200 shares 20 vest in April and 20 more in June
    expect(correctLotAfter(book.index(), 'S-A1', [accelerate('AC-1', '2024-04-20', '10')])).toEqual({
      kind: 'correctLot',
      lot: {
        security_id: 'S-A1',
        last_event_date: '2024-06-10',
        vesting: tranches(['2024-04-20', '20'], ['2024-06-10', '20'], ['2025-01-01', '160']),
        snapshot: null,
      },
    });
  });

  it('replays several accelerations in date order', () => {
    const vestings = [
      { date: '2025-01-01', amount: '100' },
      { date: '2026-01-01', amount: '100' },
    ];
    const book = vestingBook(
      { quantity: '200', vesting: tranches(['2025-01-01', '100'], ['2025-06-01', '50'], ['2026-01-01', '50']) },
      [],
      { quantity: '200', vestings }
    ).record('vestingAcceleration', acceleration('AC-9', '2025-06-01', '50'));
    const operations = [accelerate('AC-1', '2025-08-01', '20'), accelerate('AC-2', '2024-07-01', '120')];
    expect(vestingAfter(book, operations)).toEqual(
      tranches(['2024-07-01', '120'], ['2025-06-01', '50'], ['2025-08-01', '20'], ['2026-01-01', '10'])
    );
  });

  it('replays the records as the update leaves them, and leaves to the issuance what it says alone', () => {
    const accelerated = (): TestBook =>
      vestingBook({ vesting: tranches(['2024-06-01', '15'], ['2025-01-01', '85']) }).record(
        'vestingAcceleration',
        acceleration('AC', '2024-06-01', '15')
      );
    const edit: UpdateOperation = {
      kind: 'edit',
      type: 'vestingAcceleration',
      data: acceleration('AC', '2024-06-01', '40'),
    };
    expect(vestingAfter(accelerated(), [edit])).toEqual(tranches(['2024-06-01', '40'], ['2025-01-01', '60']));
    expect(vestingAfter(accelerated(), [{ kind: 'delete', type: 'vestingAcceleration', objectId: 'AC' }])).toBeNull();
    const moved = {
      ...ISSUANCE,
      date: '2024-02-01',
      quantity: '300',
      vestings: [{ date: '2035-01-01', amount: '300' }],
    };
    expect(correctLotAfter(accelerated().index(), 'S-A1', [editIssuance(moved)]).lot).toMatchObject({
      last_event_date: '2024-02-01',
      vesting: tranches(['2024-06-01', '15'], ['2035-01-01', '285']),
    });
    const { vestings: _, ...vested } = ISSUANCE;
    expect(vestingAfter(accelerated(), [editIssuance(vested)])).toBeNull();
  });

  it('sets a lot back before a split, with the accelerations up to the date', () => {
    const book = vestingBook({ ...TAKEN, vesting: tranches(['2024-06-10', '200']) }, [TWO_FOR_ONE])
      .record('vestingAcceleration', acceleration('AC-1', '2024-03-01', '30'))
      .record('vestingAcceleration', acceleration('AC-2', '2024-06-10', '140'));
    expect(correctLotAfter(book.index(), 'S-A1', [], { date: '2024-04-01' }).lot).toEqual({
      security_id: 'S-A1',
      last_event_date: '2024-04-01',
      vesting: tranches(['2024-03-01', '30'], ['2025-01-01', '70']),
      snapshot: null,
    });
  });

  it('refuses a date before the issuance, a lot on hold that would move, and a security without an issuance', () => {
    const hold: OpenHold = {
      hold_id: 'HOLD',
      hold_type: 'STOP_TRANSFER',
      reference: 'CASE',
      date: '2024-03-01',
      quantity: null,
      void: false,
    };
    const set = (lot: Partial<StockLotState>, date: string) => () =>
      correctLotAfter(vestingBook(lot).index(), 'S-A1', [], { date });
    expect(set({}, '2023-12-31')).toThrow('correct one of the dates first');
    const held = { holds: [hold], hold_events_through: '2024-03-01', last_event_date: '2024-03-01' };
    expect(set(held, '2024-02-01')).toThrow('carries an open hold');
    expect(set(held, '2024-03-01')).not.toThrow();
    expect(() => correctLotAfter(new TestBook().index(), 'S-A1')).toThrow('has no stock issuance on the book');
    const gone: UpdateOperation = { kind: 'delete', type: 'stockIssuance', objectId: 'ISS-A1' };
    expect(() => correctLotAfter(vestingBook().index(), 'S-A1', [gone])).toThrow('has no stock issuance on the book');
  });

  it('asks for a snapshot on vesting terms that fits the date and its units', () => {
    const { vestings: _, ...plain } = ISSUANCE;
    const onTerms = (lot: Partial<StockLotState>): TestBook =>
      new TestBook()
        .classSplits('CLS-A', [TWO_FOR_ONE])
        .record('stockIssuance', { ...plain, vesting_terms_id: 'VT' })
        .lot(stockLot({ quantity: '100', vesting: { kind: 'on_terms', vesting_terms_id: 'VT' }, ...lot }));
    const scaled = onTerms({ ...TAKEN, snapshot: { as_of: '2024-04-01', vested: '50' } }).index();
    expect(() => correctLotAfter(scaled, 'S-A1', [], { date: '2024-04-01' })).toThrow('in the units of other splits');
    const snapshot = { as_of: '2024-04-01', vested: '25' };
    expect(correctLotAfter(scaled, 'S-A1', [], { date: '2024-04-01', snapshot }).lot).toMatchObject({
      vesting: null,
      snapshot,
    });
    const later = onTerms({ last_event_date: '2024-04-20', snapshot: { as_of: '2024-04-20', vested: '40' } }).index();
    expect(() => correctLotAfter(later, 'S-A1', [], { date: '2024-04-10' })).toThrow('as of 2024-04-20, after');
    expect(correctLotAfter(later, 'S-A1').lot.snapshot).toEqual({ as_of: '2024-04-20', vested: '40' });
    expect(correctLotAfter(later, 'S-A1', [], { date: '2024-04-10', snapshot: null }).lot.snapshot).toBeNull();
  });
});

describe('withLotCorrections', () => {
  it('states a lot before the event that ends it, and the others at the end', () => {
    const book = vestingBook({ last_event_date: '2024-06-10' })
      .record('stockIssuance', stockIssuance({ id: 'ISS-A2', security_id: 'S-A2' }))
      .lot(stockLot({ security_id: 'S-A2', issuance_id: 'ISS-A2', last_event_date: '2024-06-10' }))
      .index();
    const cancel: UpdateOperation = {
      kind: 'create',
      type: 'stockCancellation',
      data: {
        object_type: 'TX_STOCK_CANCELLATION',
        id: 'CX',
        date: '2024-07-01',
        security_id: 'S-A1',
        quantity: '200',
        reason_text: 'Error',
      },
    };
    const completed = withLotCorrections(book, [recordSplit, cancel]);
    expect(completed).toMatchObject([
      recordSplit,
      { kind: 'correctLot', lot: { security_id: 'S-A1' } },
      cancel,
      { kind: 'correctLot', lot: { security_id: 'S-A2' } },
    ]);
  });

  it('takes the snapshots that the caller gives', () => {
    const book = new TestBook()
      .classSplits('CLS-A')
      .record('stockIssuance', stockIssuance({ quantity: '100', vesting_terms_id: 'VT' }))
      .lot(
        stockLot({
          quantity: '100',
          last_event_date: '2024-06-10',
          vesting: { kind: 'on_terms', vesting_terms_id: 'VT' },
          snapshot: { as_of: '2024-06-10', vested: '40' },
        })
      )
      .index();
    expect(() => withLotCorrections(book, [recordSplit])).toThrow('give the snapshot');
    const snapshot = { as_of: '2024-06-10', vested: '80' };
    expect(withLotCorrections(book, [recordSplit], new Map([['S-A1', snapshot]]))[1]).toMatchObject({
      lot: { snapshot },
    });
  });
});
