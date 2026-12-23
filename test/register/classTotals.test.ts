/** Whether a class holds the shares its records give after a correction. */

import { compareClassTotals, findClassTotalChanges } from '../../src/register/classTotals';
import { encodeFields } from '../../src/register/ids';
import { findUpdateWarnings } from '../../src/register/warnings';
import type { OcfStockIssuance, OcfStockTransfer } from '../../src/types/native';
import type { StateRestatement, StockSecurityState, UpdateOperation } from '../../src/types/register';
import { stockClass, stockClassSplit, stockIssuance, stockState, stockTransfer, TestBook } from './bookFixtures';
import { split } from './registerFixtures';

const DAY = '2024-01-01';

const lot = (letter: string, quantity: string, overrides: Partial<OcfStockIssuance> = {}): OcfStockIssuance =>
  stockIssuance({ id: `ISS-${letter}`, security_id: `S-${letter}`, quantity, ...overrides });
const live = (letter: string, quantity: string, overrides: Partial<StockSecurityState> = {}): StockSecurityState =>
  stockState({ security_id: `S-${letter}`, origin_transaction_id: `ISS-${letter}`, quantity, ...overrides });
const transfer = (id: string, from: string, to: string[], quantity: string): OcfStockTransfer =>
  stockTransfer({
    id,
    date: DAY,
    security_id: `S-${from}`,
    resulting_security_ids: to.map((letter) => `S-${letter}`),
    quantity,
  });
const book = (): TestBook => new TestBook().record('stockClass', stockClass('CLS-A')).epoch('CLS-A');

const drop = (
  type: 'stockTransfer' | 'stockCancellation' | 'stockReissuance' | 'stockIssuance' | 'stockConversion',
  objectId: string
) => ({ kind: 'delete', type, objectId }) as const;
const end = (letter: string): UpdateOperation => ({ kind: 'endState', securityId: `S-${letter}` });
const set = (letter: string, quantity: string, overrides: Partial<StateRestatement> = {}): UpdateOperation => ({
  kind: 'setState',
  state: {
    security_id: `S-${letter}`,
    issue_date: DAY,
    last_event_date: DAY,
    origin_transaction_id: `ISS-${letter}`,
    quantity,
    stakeholder_id: 'SH-A',
    stock_class_id: 'CLS-A',
    vesting: { kind: 'none' },
    snapshot: null,
    accelerated_since_snapshot: null,
    derived_ids: false,
    ...overrides,
  },
});
const back = (letter: string, quantity: string): UpdateOperation => set(letter, quantity, { seq: 1 });

describe('findClassTotalChanges', () => {
  const changes = (of: TestBook, operations: UpdateOperation[]) => findClassTotalChanges(of.index(), operations);

  it('finds nothing in an event that is undone whole', () => {
    const transferred = book()
      .record('stockIssuance', lot('A', '1000'))
      .record('stockTransfer', transfer('TR-1', 'A', ['B'], '1000'))
      .record('stockIssuance', lot('B', '1000'))
      .state(live('B', '1000'));
    const undo = [drop('stockTransfer', 'TR-1'), back('A', '1000'), end('B'), drop('stockIssuance', 'ISS-B')];
    expect(changes(transferred, undo)).toEqual([]);

    const canceled = (): TestBook =>
      book()
        .record('stockIssuance', lot('A', '1000'))
        .record('stockCancellation', {
          object_type: 'TX_STOCK_CANCELLATION',
          id: 'CAN',
          date: DAY,
          security_id: 'S-A',
          quantity: '400',
          balance_security_id: 'S-B',
          reason_text: 'Error',
        })
        .record('stockIssuance', lot('B', '600'))
        .state(live('B', '600'));
    const gone = [end('B'), drop('stockIssuance', 'ISS-B')];
    expect(changes(canceled(), [drop('stockCancellation', 'CAN'), back('A', '1000'), ...gone])).toEqual([]);
    // Everything goes, or only what is left of the lot stays
    expect(changes(canceled(), [drop('stockCancellation', 'CAN'), drop('stockIssuance', 'ISS-A'), ...gone])).toEqual(
      []
    );
    expect(changes(canceled(), [drop('stockCancellation', 'CAN'), drop('stockIssuance', 'ISS-A')])).toEqual([]);
  });

  it('finds shares that an earlier correction kept in a lot further on', () => {
    // A went to B, and B to C and D. An earlier correction deleted the second transfer and B, and kept C
    const later = book()
      .record('stockIssuance', lot('A', '1000'))
      .record('stockTransfer', transfer('TR-1', 'A', ['B'], '1000'))
      .record('stockIssuance', lot('C', '400'))
      .state(live('C', '400'));
    expect(changes(later, [drop('stockTransfer', 'TR-1'), back('A', '1000')])).toEqual([
      { stockClassId: 'CLS-A', expected: '400', actual: '1400' },
    ]);
  });

  it('wants the quantity of a shared lot corrected with the deletion of one of its events', () => {
    const reissuance = (id: string, from: string) => ({
      object_type: 'TX_STOCK_REISSUANCE' as const,
      id,
      date: DAY,
      security_id: `S-${from}`,
      resulting_security_ids: ['S-S'],
    });
    const shared = (): TestBook =>
      book()
        .record('stockIssuance', lot('A', '100'))
        .record('stockIssuance', lot('B', '200'))
        .record('stockReissuance', reissuance('RE-1', 'A'))
        .record('stockReissuance', reissuance('RE-2', 'B'))
        .record('stockIssuance', lot('S', '300'))
        .state(live('S', '300'))
        .claim('unwritten_output', encodeFields(['TX_STOCK_REISSUANCE', 'RE-2', 'S-S']));
    const undo = [drop('stockReissuance', 'RE-1'), back('A', '100')];
    expect(changes(shared(), undo)).toEqual([{ stockClassId: 'CLS-A', expected: '300', actual: '400' }]);
    const corrected: UpdateOperation[] = [
      ...undo,
      { kind: 'edit', type: 'stockIssuance', data: lot('S', '200') },
      set('S', '200'),
    ];
    expect(changes(shared(), corrected)).toEqual([]);
    // The one that only named the lot is no different
    const second = [drop('stockReissuance', 'RE-2'), back('B', '200')];
    expect(changes(shared(), second)).toEqual([{ stockClassId: 'CLS-A', expected: '300', actual: '500' }]);
  });

  it('compares in the shares after the last split, and takes what is written again as it is', () => {
    const taken = { split_epoch: 1, last_event_date: '2024-07-01' };
    const splitBook = new TestBook()
      .record('stockClass', stockClass('CLS-A'))
      .epoch('CLS-A', { splits: [split('SPLIT', '2024-06-01', '3', '2')] })
      .record('stockIssuance', lot('A', '101'))
      .record('stockTransfer', transfer('TR-1', 'A', ['B', 'C'], '101'))
      .record('stockIssuance', lot('B', '50.5'))
      .record('stockIssuance', lot('C', '50.5'))
      .state(live('B', '75.75', taken))
      .state(live('C', '50.5'));
    const undone = [
      drop('stockTransfer', 'TR-1'),
      back('A', '101'),
      end('B'),
      drop('stockIssuance', 'ISS-B'),
      end('C'),
      drop('stockIssuance', 'ISS-C'),
    ];
    const again: UpdateOperation = {
      kind: 'stockTransfer',
      transfer: { ...transfer('TR-2', 'A', ['D'], '101'), date: '2024-05-01' },
      resulting: [lot('D', '101')],
      balance: null,
    };
    expect(changes(splitBook, [...undone, again])).toEqual([]);
  });

  it('keeps quiet about the class of a conversion whose part of a shared lot it does not know', () => {
    const conversion = (id: string, from: string) => ({
      object_type: 'TX_STOCK_CONVERSION' as const,
      id,
      date: DAY,
      security_id: `S-${from}`,
      quantity_converted: '100',
      resulting_security_ids: ['S-S'],
    });
    const other = { stock_class_id: 'CLS-P' };
    const converted = book()
      .record('stockClass', stockClass('CLS-P'))
      .epoch('CLS-P')
      .record('stockIssuance', lot('A', '100', other))
      .record('stockIssuance', lot('B', '100', other))
      .record('stockConversion', conversion('CO-1', 'A'))
      .record('stockConversion', conversion('CO-2', 'B'))
      .record('stockIssuance', lot('S', '500'))
      .state(live('S', '500'))
      .claim('unwritten_output', encodeFields(['TX_STOCK_CONVERSION', 'CO-2', 'S-S']));
    expect(changes(converted, [drop('stockConversion', 'CO-1'), set('A', '100', { seq: 1, ...other })])).toEqual([]);
  });

  it('accounts for a conversion within one class', () => {
    const converted = book()
      .record('stockIssuance', lot('A', '100'))
      .record('stockConversion', {
        object_type: 'TX_STOCK_CONVERSION',
        id: 'CO',
        date: DAY,
        security_id: 'S-A',
        quantity_converted: '60',
        balance_security_id: 'S-B',
        resulting_security_ids: ['S-L'],
      })
      .record('stockIssuance', lot('L', '60'))
      .record('stockIssuance', lot('B', '40'))
      .state(live('L', '60'))
      .state(live('B', '40'))
      .index();
    const gone = (letter: string) => [end(letter), drop('stockIssuance', `ISS-${letter}`)];
    const undo = [drop('stockConversion', 'CO'), back('A', '100'), ...gone('L')];
    expect(findClassTotalChanges(converted, [...undo, ...gone('B')])).toEqual([]);
    expect(findClassTotalChanges(converted, undo)).toEqual([{ stockClassId: 'CLS-A', expected: '100', actual: '140' }]);
  });

  it('takes the new quantity of a lot that conversions share as given, and still sees the rest of its class', () => {
    const other = { stock_class_id: 'CLS-P' };
    const named = (type: string, id: string): string => encodeFields([type, id, 'S-S']);
    const event = (id: string, from: string) => ({
      id,
      date: DAY,
      security_id: `S-${from}`,
      resulting_security_ids: ['S-S'],
    });
    const shared = (): TestBook =>
      book()
        .record('stockClass', stockClass('CLS-P'))
        .epoch('CLS-P')
        .record('stockIssuance', lot('A', '100', other))
        .record('stockIssuance', lot('B', '200', other))
        .record('stockIssuance', lot('C', '30', other))
        .record('stockConversion', {
          object_type: 'TX_STOCK_CONVERSION',
          quantity_converted: '100',
          ...event('CO', 'A'),
        })
        .record('stockReissuance', { object_type: 'TX_STOCK_REISSUANCE', ...event('RE-1', 'B') })
        .record('stockReissuance', { object_type: 'TX_STOCK_REISSUANCE', ...event('RE-2', 'C') })
        .claim('unwritten_output', named('TX_STOCK_REISSUANCE', 'RE-1'))
        .claim('unwritten_output', named('TX_STOCK_REISSUANCE', 'RE-2'))
        .record('stockIssuance', lot('S', '330'))
        .record('stockIssuance', lot('X', '7'))
        .state(live('S', '330'))
        .state(live('X', '7'));
    const undo = [
      drop('stockReissuance', 'RE-1'),
      set('B', '200', { seq: 1, ...other }),
      drop('stockReissuance', 'RE-2'),
      set('C', '30', { seq: 1, ...other }),
      { kind: 'edit', type: 'stockIssuance', data: lot('S', '100') } as const,
      set('S', '100'),
    ];
    expect(changes(shared(), undo)).toEqual([]);
    // The state of a lot beside it moved without its record
    expect(changes(shared(), [...undo, set('X', '9')])).toEqual([
      { stockClassId: 'CLS-A', expected: '107', actual: '109' },
    ]);
  });

  it('keeps a shared lot whole when all its events go with their sources', () => {
    const reissuance = (id: string, from: string) => ({
      object_type: 'TX_STOCK_REISSUANCE' as const,
      id,
      date: DAY,
      security_id: `S-${from}`,
      resulting_security_ids: ['S-S'],
    });
    const shared = book()
      .record('stockIssuance', lot('A', '100'))
      .record('stockIssuance', lot('B', '200'))
      .record('stockReissuance', reissuance('RE-1', 'A'))
      .record('stockReissuance', reissuance('RE-2', 'B'))
      .record('stockIssuance', lot('S', '300'))
      .state(live('S', '300'))
      .claim('unwritten_output', encodeFields(['TX_STOCK_REISSUANCE', 'RE-2', 'S-S']));
    const collapsed = ['A', 'B'].map((letter) => drop('stockIssuance', `ISS-${letter}`));
    expect(changes(shared, [drop('stockReissuance', 'RE-1'), drop('stockReissuance', 'RE-2'), ...collapsed])).toEqual(
      []
    );
  });

  it('reads an event as often whether it has few or many results', () => {
    const reads = (legs: number): number => {
      const letters = Array.from({ length: legs }, (_, place) => `L${place}`);
      const results = letters.map((letter) => `S-${letter}`);
      const event = transfer('TR-1', 'A', letters, `${legs}`);
      let count = 0;
      Object.defineProperty(event, 'resulting_security_ids', {
        enumerable: true,
        get: () => {
          count += 1;
          return results;
        },
      });
      const wide = book()
        .record('stockIssuance', lot('A', `${legs}`))
        .record('stockTransfer', event);
      for (const letter of letters) wide.record('stockIssuance', lot(letter, '1')).state(live(letter, '1'));
      const index = wide.index();
      count = 0;
      const undo = [
        drop('stockTransfer', 'TR-1'),
        back('A', `${legs}`),
        ...letters.flatMap((letter) => [end(letter), drop('stockIssuance', `ISS-${letter}`)]),
      ];
      expect(findUpdateWarnings(index, undo)).toEqual([]);
      return count;
    };
    expect(reads(300)).toBe(reads(30));
  });

  it('looks at nothing but the deletion of an event', () => {
    const plain = (): TestBook => book().record('stockIssuance', lot('A', '100')).state(live('A', '100'));
    expect(changes(plain(), [end('A'), drop('stockIssuance', 'ISS-A')])).toEqual([]);
    expect(changes(plain(), [set('A', '90')])).toEqual([]);
  });
});

describe('compareClassTotals', () => {
  const source = [
    lot('A', '1000'),
    transfer('TR-1', 'A', ['B', 'C'], '1000'),
    lot('B', '600'),
    lot('C', '400'),
    stockClassSplit('SPLIT', 'CLS-A', '2024-06-01'),
  ];

  it('compares a book with the lots its source leaves outstanding, through the splits of each', () => {
    const splits = { splits: [split('SPLIT', '2024-06-01', '2', '1')] };
    const matching = (): TestBook =>
      new TestBook().record('stockClass', stockClass('CLS-A')).epoch('CLS-A', splits).state(live('B', '600'));
    expect(
      compareClassTotals(
        matching()
          .state(live('C', '800', { last_event_date: '2024-07-01', split_epoch: 1 }))
          .index(),
        source
      )
    ).toEqual([]);
    expect(compareClassTotals(matching().index(), source)).toEqual([
      { stockClassId: 'CLS-A', expected: '2000', actual: '1200' },
    ]);
  });

  it('lists a class that only one of the two has shares in', () => {
    expect(compareClassTotals(book().index(), source)).toEqual([
      { stockClassId: 'CLS-A', expected: '2000', actual: '0' },
    ]);
    expect(compareClassTotals(book().state(live('A', '5')).index(), [])).toEqual([
      { stockClassId: 'CLS-A', expected: '0', actual: '5' },
    ]);
  });
});
