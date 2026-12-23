/** The settlement of a split's window, planned with everything that would stop it. */

import { encodeFields, objectClaimId } from '../../src/register/ids';
import { resolveUpdateInputs } from '../../src/register/inputs';
import { planSettlement, type SettlementOptions } from '../../src/register/settlement';
import { findUnsettled } from '../../src/register/unsettled';
import type {
  OcfStockClassSplit,
  OcfStockConsolidation,
  OcfStockConversion,
  OcfStockHold,
  OcfStockIssuance,
  OcfStockReissuance,
  OcfStockTransfer,
} from '../../src/types/native';
import type { OpenHold, SplitRatio, StockSecurityState, UpdateOperation } from '../../src/types/register';
import {
  stakeholder,
  stockClass,
  stockClassSplit,
  stockIssuance,
  stockState,
  stockTransfer,
  TestBook,
} from './bookFixtures';
import { split } from './registerFixtures';

const BEFORE = '2024-03-01';
const SPLIT_DATE = '2024-06-01';
const AFTER = '2024-07-01';
const THREE_FOR_TWO: SplitRatio = { numerator: '3', denominator: '2' };

const splitOf = (ratio: SplitRatio = { numerator: '2', denominator: '1' }): OcfStockClassSplit => ({
  ...stockClassSplit('SPLIT', 'CLS-A', SPLIT_DATE),
  split_ratio: ratio,
});

const emptyBook = (splits: Parameters<TestBook['epoch']>[1] = {}): TestBook =>
  new TestBook()
    .record('stakeholder', stakeholder('SH-A'))
    .record('stockClass', stockClass('CLS-A'))
    .record('stockClass', stockClass('CLS-B'))
    .epoch('CLS-A', splits)
    .epoch('CLS-B');

const lot = (letter: string, date: string, overrides: Partial<OcfStockIssuance> = {}): OcfStockIssuance =>
  stockIssuance({ id: `ISS-${letter}`, security_id: `S-${letter}`, date, quantity: '100', ...overrides });
const live = (letter: string, date: string, overrides: Partial<StockSecurityState> = {}): StockSecurityState =>
  stockState({
    security_id: `S-${letter}`,
    origin_transaction_id: `ISS-${letter}`,
    issue_date: date,
    last_event_date: date,
    quantity: '100',
    ...overrides,
  });
const transfer = (overrides: Partial<OcfStockTransfer> = {}): OcfStockTransfer =>
  stockTransfer({ security_id: 'S-A', quantity: '100', resulting_security_ids: ['S-B'], date: AFTER, ...overrides });
const cancellation = (date: string, overrides: { quantity?: string; balance_security_id?: string } = {}) => ({
  object_type: 'TX_STOCK_CANCELLATION' as const,
  id: 'CAN',
  date,
  security_id: 'S-A',
  quantity: '100',
  reason_text: 'Error',
  ...overrides,
});
const reissuance = (id: string, source: string, results: string[], date: string): OcfStockReissuance => ({
  object_type: 'TX_STOCK_REISSUANCE',
  id,
  date,
  security_id: source,
  resulting_security_ids: results,
});
const consolidation = (sources: [string, ...string[]], date: string): OcfStockConsolidation => ({
  object_type: 'TX_STOCK_CONSOLIDATION',
  id: 'CON',
  date,
  security_ids: sources,
  resulting_security_id: 'S-C',
});

const plan = (book: TestBook, ratio?: SplitRatio, options: SettlementOptions = {}) =>
  planSettlement(book.index(), splitOf(ratio), { today: '2024-12-31', ...options });
const problems = (book: TestBook, ratio?: SplitRatio, options?: SettlementOptions): string[] =>
  plan(book, ratio, options).problems.map(({ kind, id }) => `${kind} ${id}`);

/** The planned operations, after checking that they leave the window nothing to settle and miss no input. */
function settled(book: TestBook, ratio?: SplitRatio, options: SettlementOptions = {}): UpdateOperation[] {
  const index = book.index();
  const planned = planSettlement(index, splitOf(ratio), { today: '2024-12-31', ...options });
  expect(planned.problems).toEqual([]);
  const update: UpdateOperation[] = [
    { kind: 'freezeClass', stockClassId: 'CLS-A' },
    { kind: 'record', type: 'stockClassSplit', data: splitOf(ratio) },
    ...planned.operations,
    { kind: 'unfreezeClass', stockClassId: 'CLS-A' },
  ];
  expect(findUnsettled(index, update)).toEqual([]);
  expect(resolveUpdateInputs(index, update).missing).toEqual([]);
  return planned.operations;
}

describe('planSettlement', () => {
  it('has nothing to settle in a book that ends before the split', () => {
    expect(settled(emptyBook().record('stockIssuance', lot('A', BEFORE)).state(live('A', BEFORE)))).toEqual([]);
  });

  it('settles a lineage from its root, events in order and lots last', () => {
    const book = emptyBook()
      // Recorded out of order, as a correction leaves them
      .record(
        'stockTransfer',
        transfer({ id: 'TR-2', security_id: 'S-B', resulting_security_ids: ['S-C'], quantity: '61' }),
        'c1',
        2
      )
      .record('stockTransfer', transfer({ id: 'TR-1', quantity: '61', balance_security_id: 'S-REST' }), 'c2', 3)
      .record('stockIssuance', lot('A', AFTER))
      .record('stockIssuance', lot('B', AFTER, { quantity: '61' }))
      .record('stockIssuance', lot('C', AFTER, { quantity: '61' }))
      .record('stockIssuance', lot('REST', AFTER, { quantity: '39' }))
      .state(live('C', AFTER))
      .state(live('REST', AFTER, { quantity: '39' }));
    const event = (id: string, origin: string, offset: string, outputs: string[]): UpdateOperation => ({
      kind: 'splitUnitsEvent',
      splitId: 'SPLIT',
      event: { objectType: 'TX_STOCK_TRANSFER', objectId: id },
      originIssuanceIds: [origin],
      originOffsets: [offset],
      outputIssuanceIds: outputs,
    });
    expect(settled(book, THREE_FOR_TWO, { scaled: ['ISS-A'] })).toEqual([
      { kind: 'splitUnitsIssuance', splitId: 'SPLIT', issuanceId: 'ISS-A', mode: 'scaled' },
      event('TR-1', 'ISS-A', '0', ['ISS-B', 'ISS-REST']),
      event('TR-2', 'ISS-B', '0', ['ISS-C']),
      { kind: 'splitUnitsState', splitId: 'SPLIT', securityId: 'S-C', offset: '0' },
      // 61 shares go before the balance, an odd number under a ratio of halves
      { kind: 'splitUnitsState', splitId: 'SPLIT', securityId: 'S-REST', offset: '1' },
    ]);
  });

  it('takes a root as stated in shares after the split, unless told otherwise', () => {
    const book = (): TestBook => emptyBook().record('stockIssuance', lot('A', AFTER)).state(live('A', AFTER));
    expect(settled(book())).toMatchObject([{ mode: 'stated' }, { offset: '0' }]);
    expect(settled(book(), undefined, { scaled: ['ISS-A'] })).toMatchObject([{ mode: 'scaled' }, { offset: '0' }]);
  });

  it('says so when an ID in `scaled` leaves its shares as stated', () => {
    const book = (): TestBook =>
      emptyBook()
        .record('stockIssuance', lot('A', AFTER))
        .record('stockTransfer', transfer())
        .record('stockIssuance', lot('B', AFTER))
        .record('stockIssuance', lot('E', BEFORE))
        .record('stockIssuance', lot('P', AFTER, { stock_class_id: 'CLS-B' }))
        .state(live('B', AFTER))
        .state(live('E', BEFORE));
    const unused = (...scaled: string[]): string[] => problems(book(), undefined, { scaled });
    expect(unused('ISS-A')).toEqual([]);
    expect(unused('ISS-TYPO')).toEqual(['scaled_unused ISS-TYPO']);
    expect(unused('S-A')).toEqual(['scaled_unused S-A']);
    expect(plan(book(), undefined, { scaled: ['S-A'] }).problems[0]?.message).toContain('ISS-A');
    expect(unused('ISS-P')).toEqual(['scaled_unused ISS-P']);
    // A result follows its source
    expect(unused('ISS-B')).toEqual(['scaled_unused ISS-B']);
    expect(plan(book(), undefined, { scaled: ['ISS-B'] }).problems[0]?.message).toContain('ISS-A');
    expect(unused('ISS-A', 'ISS-B')).toEqual([]);
    // One dated before the split is in those shares anyway
    expect(unused('ISS-E')).toEqual([]);
  });

  it('names the event of another class that wrote a root', () => {
    const conversion: OcfStockConversion = {
      object_type: 'TX_STOCK_CONVERSION',
      id: 'CONV',
      date: AFTER,
      security_id: 'S-P',
      quantity_converted: '100',
      resulting_security_ids: ['S-A'],
    };
    const book = emptyBook()
      .record('stockIssuance', lot('P', BEFORE, { stock_class_id: 'CLS-B' }))
      .record('stockConversion', conversion)
      .record('stockIssuance', lot('A', AFTER))
      .state(live('A', AFTER));
    expect(settled(book)).toMatchObject([
      {
        issuanceId: 'ISS-A',
        writtenBy: { event: { objectType: 'TX_STOCK_CONVERSION', objectId: 'CONV' }, sourceSeq: 0 },
      },
      { kind: 'splitUnitsState' },
    ]);
  });

  it('settles a closed hold on its own and an open one with its lot', () => {
    const hold = (id: string): OcfStockHold => ({
      object_type: 'TX_STOCK_HOLD',
      id,
      date: AFTER,
      security_id: 'S-A',
      hold_type: 'REGISTER_SETTLEMENT',
      reference: id,
      reason_text: 'Trade',
      quantity: '10',
    });
    const open: OpenHold = {
      hold_id: 'OPEN',
      hold_type: 'REGISTER_SETTLEMENT',
      reference: 'OPEN',
      date: AFTER,
      split_epoch: 0,
      quantity: '10',
    };
    const book = emptyBook()
      .record('stockIssuance', lot('A', BEFORE))
      .record('stockHold', hold('CLOSED'))
      .record('stockHold', hold('OPEN'))
      .state(live('A', BEFORE, { last_event_date: AFTER, holds: [open], hold_events_through: AFTER }));
    expect(settled(book)).toEqual([
      { kind: 'splitUnitsHold', splitId: 'SPLIT', holdId: 'CLOSED', originIssuanceId: 'ISS-A', originOffset: '0' },
      { kind: 'splitUnitsState', splitId: 'SPLIT', securityId: 'S-A', offset: '0' },
    ]);
  });

  describe('stops at', () => {
    it('a scaled issuance with share numbers', () => {
      const numbered = lot('A', AFTER, {
        share_numbers_issued: [{ starting_share_number: '1', ending_share_number: '100' }],
      });
      const book = (): TestBook => emptyBook().record('stockIssuance', numbered).state(live('A', AFTER));
      expect(problems(book(), undefined, { scaled: ['ISS-A'] })).toEqual(['share_numbers ISS-A']);
      expect(problems(book())).toEqual([]);
    });

    it('a transfer into another class', () => {
      const book = emptyBook()
        .record('stockIssuance', lot('A', BEFORE))
        .record('stockTransfer', transfer())
        .record('stockIssuance', lot('B', AFTER, { stock_class_id: 'CLS-B' }));
      expect(problems(book)).toEqual(['crosses_classes TR-1']);
    });

    it('a consolidation of lots in different units, or of different classes', () => {
      const book = (second: OcfStockIssuance): TestBook =>
        emptyBook()
          .record('stockIssuance', lot('A', BEFORE))
          .record('stockIssuance', second)
          .record('stockConsolidation', consolidation(['S-A', 'S-B'], AFTER))
          .record('stockIssuance', lot('C', AFTER, { quantity: '200' }))
          .state(live('C', AFTER, { quantity: '200' }));
      expect(problems(book(lot('B', AFTER)))).toEqual(['mixed_units CON']);
      expect(problems(book(lot('B', AFTER)), undefined, { scaled: ['ISS-B'] })).toEqual([]);
      expect(problems(book(lot('B', BEFORE, { stock_class_id: 'CLS-B' })))).toEqual(['mixed_classes CON']);
      // Settled apart, the two would round to less than their sum
      expect(problems(book(lot('B', BEFORE)), THREE_FOR_TWO)).toEqual(['floors_apart CON']);
      expect(problems(book(lot('B', BEFORE)))).toEqual([]);
    });

    it('an event and a lot it wrote on two sides of the split', () => {
      const stated = emptyBook()
        .record('stockIssuance', lot('A', AFTER))
        .record('stockTransfer', transfer())
        .record('stockIssuance', lot('B', BEFORE));
      expect(problems(stated)).toEqual(['dated_across TR-1']);
      const scaled = (): TestBook =>
        emptyBook()
          .record('stockIssuance', lot('A', BEFORE))
          .record('stockTransfer', transfer({ quantity: '60', balance_security_id: 'S-REST' }))
          .record('stockIssuance', lot('B', BEFORE, { quantity: '60' }))
          .record('stockIssuance', lot('REST', AFTER, { quantity: '40' }));
      expect(problems(scaled())).toEqual([]);
      expect(problems(scaled(), THREE_FOR_TWO)).toEqual(['floors_apart TR-1']);
    });

    it('a balance dated after a split that its event came before, when it would round', () => {
      const book = (): TestBook =>
        emptyBook()
          .record('stockIssuance', lot('A', BEFORE))
          .record('stockCancellation', cancellation(BEFORE, { quantity: '60', balance_security_id: 'S-B' }))
          .record('stockIssuance', lot('B', AFTER, { quantity: '40' }))
          .state(live('B', AFTER, { quantity: '40' }));
      expect(problems(book(), THREE_FOR_TWO)).toEqual(['floors_apart CAN']);
      expect(problems(book())).toEqual([]);
    });

    it('a record dated before the split on a lot issued after it', () => {
      const ended = (date: string): TestBook =>
        emptyBook().record('stockIssuance', lot('A', AFTER)).record('stockCancellation', cancellation(date));
      expect(problems(ended(BEFORE))).toEqual(['earlier_event CAN']);
      expect(problems(ended(BEFORE), undefined, { scaled: ['ISS-A'] })).toEqual([]);
      const accelerated = (vestings: OcfStockIssuance['vestings']): TestBook =>
        emptyBook()
          .record('stockIssuance', lot('A', AFTER, { vestings }))
          .state(live('A', AFTER))
          .record('vestingAcceleration', {
            object_type: 'TX_VESTING_ACCELERATION',
            id: 'ACCEL',
            date: BEFORE,
            security_id: 'S-A',
            quantity: '10',
            reason_text: 'Sale',
          });
      expect(problems(accelerated([{ date: '2025-01-01', amount: '100' }]))).toEqual(['earlier_event ACCEL']);
      expect(problems(accelerated([]))).toEqual([]);
    });

    it('a lot that events in different units share, which the register does not see', () => {
      const named = (id: string): string => encodeFields(['TX_STOCK_REISSUANCE', id, 'S-S']);
      const book = (secondDate: string, sharedDate = AFTER): TestBook =>
        emptyBook()
          .record('stockIssuance', lot('A', BEFORE))
          .record('stockIssuance', lot('B', secondDate))
          .record('stockReissuance', reissuance('RE-1', 'S-A', ['S-S'], AFTER))
          .record('stockReissuance', reissuance('RE-2', 'S-B', ['S-S'], AFTER))
          .record('stockIssuance', lot('S', sharedDate, { quantity: '200' }))
          .state(live('S', AFTER, { quantity: '200' }))
          .claim('unwritten_output', named('RE-2'));
      expect(problems(book(AFTER))).toEqual(['shared_lot_units RE-2']);
      expect(problems(book(BEFORE))).toEqual([]);
      expect(problems(book(AFTER), undefined, { scaled: ['ISS-B'] })).toEqual([]);
      // Dated before the split, with a source in shares after it, into a lot it only named
      const early = emptyBook()
        .record('stockIssuance', lot('A', AFTER))
        .record('stockIssuance', lot('S', BEFORE, { quantity: '200' }))
        .record('stockReissuance', reissuance('RE-1', 'S-A', ['S-S'], BEFORE))
        .claim('unwritten_output', named('RE-1'));
      expect(problems(early)).toEqual(['earlier_event RE-1', 'shared_lot_units RE-1']);
    });

    it('what the split would round to nothing', () => {
      const reverse: SplitRatio = { numerator: '0.0000000001', denominator: '1' };
      const small = (overrides: Partial<OcfStockIssuance>): TestBook =>
        emptyBook().record('stockIssuance', lot('A', AFTER, overrides));
      const scaled = { scaled: ['ISS-A'] };
      expect(problems(small({ quantity: '0.5' }), reverse, scaled)).toEqual(['floors_to_zero ISS-A']);
      const vestings = [{ date: '2025-01-01', amount: '0.5' }];
      expect(problems(small({ vestings }), reverse, scaled)).toEqual(['floors_to_zero ISS-A']);
      // A schedule that vests nothing has nothing to lose
      expect(problems(small({ vestings: [{ date: '2025-01-01', amount: '0' }] }), reverse, scaled)).toEqual([]);
    });

    it('tranches beyond what the ledger holds once scaled', () => {
      const vestings = [{ date: '2025-01-01', amount: `9${'0'.repeat(27)}` }];
      const book = (): TestBook => emptyBook().record('stockIssuance', lot('A', AFTER, { vestings }));
      expect(problems(book(), undefined, { scaled: ['ISS-A'] })).toEqual(['too_large ISS-A']);
      expect(problems(book())).toEqual([]);
      const outstanding = book().state(live('A', AFTER, { vesting: { kind: 'tranches', tranches: vestings } }));
      expect(problems(outstanding, undefined, { scaled: ['ISS-A'] })).toEqual(['too_large ISS-A', 'too_large S-A']);
    });

    it('a later split recorded first, unless the two commute', () => {
      const later = (numerator: string, denominator: string) => ({
        splits: [split('LATER', '2024-06-15', numerator, denominator)],
      });
      const book = (ratio: [string, string], price = '1'): TestBook =>
        emptyBook(later(...ratio))
          .record('stockIssuance', lot('A', AFTER, { share_price: { amount: price, currency: 'USD' } }))
          .state(live('A', AFTER, { split_epoch: 1 }));
      const scaled = { scaled: ['ISS-A'] };
      expect(problems(book(['3', '2']), undefined, scaled)).toEqual([
        'out_of_date_order ISS-A',
        'out_of_date_order S-A',
      ]);
      // Whole ratios commute for shares, and for prices only when they are alike
      expect(problems(book(['3', '1']), undefined, scaled)).toEqual(['out_of_date_order ISS-A']);
      expect(problems(book(['3', '1'], '0'), undefined, scaled)).toEqual([]);
      expect(problems(book(['2', '1']), undefined, scaled)).toEqual([]);
      expect(problems(book(['3', '2']))).toEqual([]);
    });

    it('a written lot without an issuance, and passes over one an event only named', () => {
      const book = (): TestBook =>
        emptyBook()
          .record('stockIssuance', lot('A', BEFORE))
          .record('stockTransfer', transfer({ quantity: '100', balance_security_id: 'S-REST' }))
          .record('stockIssuance', lot('B', AFTER))
          .state(live('B', AFTER));
      expect(problems(book())).toEqual(['output_without_issuance TR-1']);
      const marked = book().claim(
        'unwritten_balance',
        objectClaimId({ objectType: 'TX_STOCK_TRANSFER', objectId: 'TR-1' })
      );
      expect(problems(marked)).toEqual([]);
    });

    it('an event that did not take what its source held', () => {
      const book = (rest: string): TestBook =>
        emptyBook()
          .record('stockIssuance', lot('A', BEFORE))
          .record('stockTransfer', transfer({ quantity: '60', balance_security_id: 'S-REST' }))
          .record('stockIssuance', lot('B', AFTER, { quantity: '60' }))
          .record('stockIssuance', lot('REST', AFTER, { quantity: rest }));
      expect(problems(book('40'))).toEqual([]);
      expect(problems(book('50'))).toEqual(['unbalanced_event TR-1']);
      const whole = emptyBook()
        .record('stockIssuance', lot('A', BEFORE))
        .record('stockCancellation', cancellation(AFTER, { quantity: '90' }));
      expect(problems(whole)).toEqual(['unbalanced_event CAN']);
      // Between the lot and the event another split of the class counts
      const across = emptyBook({ splits: [split('EARLY', '2024-04-01', '3', '1')] })
        .record('stockIssuance', lot('A', BEFORE))
        .record('stockCancellation', cancellation(AFTER, { quantity: '300' }));
      expect(problems(across)).toEqual([]);
    });

    it('a hold that a transfer drew across the split, and one a future split would void', () => {
      const hold: OcfStockHold = {
        object_type: 'TX_STOCK_HOLD',
        id: 'HOLD',
        date: BEFORE,
        security_id: 'S-A',
        hold_type: 'REGISTER_SETTLEMENT',
        reference: 'TRADE',
        reason_text: 'Trade',
        quantity: '100',
      };
      const drawn = (): TestBook =>
        emptyBook()
          .record('stockIssuance', lot('A', BEFORE))
          .record('stockHold', hold)
          .record('stockTransfer', transfer())
          .record('stockIssuance', lot('B', AFTER))
          .state(live('B', AFTER));
      expect(problems(drawn())).toEqual(['hold_drawn_after HOLD']);
      const canceled = drawn().record('stockHoldCancellation', {
        object_type: 'TX_STOCK_HOLD_CANCELLATION',
        id: 'HOLD-END',
        date: BEFORE,
        hold_id: 'HOLD',
        security_id: 'S-A',
        reason_text: 'Not executed',
      });
      expect(problems(canceled)).toEqual([]);
      const open: OpenHold = {
        hold_id: 'HOLD',
        hold_type: 'REGISTER_SETTLEMENT',
        reference: 'TRADE',
        date: BEFORE,
        split_epoch: 0,
        quantity: '100',
      };
      const held = (): TestBook =>
        emptyBook()
          .record('stockIssuance', lot('A', BEFORE))
          .record('stockHold', hold)
          .state(live('A', BEFORE, { last_event_date: AFTER, holds: [open], hold_events_through: BEFORE }));
      expect(problems(held(), undefined, { today: '2024-05-31' })).toEqual(['hold_would_void S-A']);
      expect(problems(held(), undefined, { today: SPLIT_DATE })).toEqual([]);
    });

    it('an event too wide for one update', () => {
      const sources = Array.from({ length: 60 }, (_, place) => `W${place}`);
      const ids = sources.map((source) => `S-${source}`) as [string, ...string[]];
      const book = (): TestBook => {
        const wide = emptyBook()
          .record('stockConsolidation', consolidation(ids, AFTER))
          .record('stockIssuance', lot('C', AFTER, { quantity: '6000' }))
          .state(live('C', AFTER, { quantity: '6000' }));
        for (const source of sources) wide.record('stockIssuance', lot(source, BEFORE));
        return wide;
      };
      expect(problems(book())).toEqual([]);
      expect(problems(book(), undefined, { maxRequestSize: 50_000 })).toEqual(['event_too_wide CON']);
    });

    it('a lot that misses another split', () => {
      const book = emptyBook({ splits: [split('EARLY', '2024-04-01', '2', '1')] })
        .record('stockIssuance', lot('A', BEFORE))
        .state(live('A', BEFORE, { last_event_date: AFTER, split_epoch: 0 }));
      expect(problems(book)).toEqual(['state_not_current S-A']);
    });
  });

  it('plans only a window that is still to be settled', () => {
    const recorded = (converted: boolean | null): TestBook =>
      emptyBook({
        splits: [split('SPLIT', SPLIT_DATE, '2', '1')],
        frozen: true,
        ...(converted === null ? {} : { split_window: { split_id: 'SPLIT', converted } }),
      })
        .record('stockIssuance', lot('A', AFTER))
        .state(live('A', AFTER));
    expect(plan(recorded(false)).operations).toHaveLength(2);
    expect(() => plan(recorded(true))).toThrow('settled for split SPLIT already');
    expect(() => plan(recorded(null))).toThrow('window of split SPLIT is closed');
    expect(() => planSettlement(new TestBook().index(), splitOf())).toThrow('no stock class CLS-A');
  });

  it('stays quick on a large book with a long lineage', () => {
    const count = 10_000;
    const book = emptyBook().record('stockIssuance', lot('0', BEFORE));
    // Written newest first, so that every event waits for the one before it
    for (let place = count; place > 0; place -= 1) {
      const [from, to] = [`S-${place - 1}`, `S-${place}`];
      book
        .record('stockTransfer', transfer({ id: `TR-${place}`, security_id: from, resulting_security_ids: [to] }))
        .record('stockIssuance', lot(`${place}`, AFTER));
    }
    book.state(live(`${count}`, AFTER));
    const index = book.index();
    const started = performance.now();
    const { operations, problems: found } = planSettlement(index, splitOf(THREE_FOR_TWO), { today: AFTER });
    expect(performance.now() - started).toBeLessThan(5_000);
    expect(found).toEqual([]);
    expect(operations).toHaveLength(count + 1);
    expect(operations[0]).toMatchObject({ event: { objectId: 'TR-1' } });
  });

  it('neither lists the book for each event nor reads an event for each of its lots', () => {
    const effort = (events: number, legs: number): { lists: number; reads: number } => {
      const book = emptyBook();
      let reads = 0;
      for (let event = 0; event < events; event += 1) {
        const letters = Array.from({ length: legs }, (_, leg) => `${event}-${leg}`);
        const results = letters.map((letter) => `S-${letter}`);
        const data = transfer({ id: `TR-${event}`, security_id: `S-${event}`, quantity: `${legs}` });
        Object.defineProperty(data, 'resulting_security_ids', {
          enumerable: true,
          get: () => {
            reads += 1;
            return results;
          },
        });
        book.record('stockIssuance', lot(`${event}`, AFTER, { quantity: `${legs}` })).record('stockTransfer', data);
        for (const letter of letters) {
          book
            .record('stockIssuance', lot(letter, AFTER, { quantity: '1' }))
            .state(live(letter, AFTER, { quantity: '1' }));
        }
      }
      const index = book.index();
      const spies = [jest.spyOn(index, 'records'), jest.spyOn(index, 'states'), jest.spyOn(index, 'shards')];
      reads = 0;
      expect(planSettlement(index, splitOf(), { today: AFTER }).problems).toEqual([]);
      return { lists: spies.reduce((calls, { mock }) => calls + mock.calls.length, 0), reads };
    };
    const [few, more, wider] = [effort(2, 60), effort(8, 60), effort(2, 240)];
    expect(more.lists).toBe(few.lists);
    expect(more.reads).toBe(4 * few.reads);
    expect(wider).toEqual(few);
  });
});
