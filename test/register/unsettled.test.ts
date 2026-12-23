import { CapTableUpdate } from '../../src/functions/OpenCapTable/capTable/update';
import { encodeFields } from '../../src/register/ids';
import { RegisterIndex } from '../../src/register/registerIndex';
import { describeUnsettled, findUnsettled } from '../../src/register/unsettled';
import type { OcfStockHold, OcfStockReissuance, OcfValuation } from '../../src/types/native';
import type { OpenHold, SplitRatio, UpdateOperation, ValuationUnits } from '../../src/types/register';
import {
  baseBook,
  CONTEXT,
  stockAcceptance,
  stockClass,
  stockClassSplit,
  stockIssuance,
  stockState,
  stockTransfer,
  TestBook,
} from './bookFixtures';
import { split } from './registerFixtures';

const SPLIT_DATE = '2024-06-01';
const AFTER = '2024-07-01';
const TWO_FOR_ONE: SplitRatio = { numerator: '2', denominator: '1' };
const THREE_FOR_TWO: SplitRatio = { numerator: '3', denominator: '2' };

/** Records a split and unfreezes its class in one update, with what is done in between. */
function splitUpdate(
  between: UpdateOperation[] = [],
  { ratio = TWO_FOR_ONE, valuations }: { ratio?: SplitRatio; valuations?: ValuationUnits[] } = {}
): UpdateOperation[] {
  return [
    { kind: 'freezeClass', stockClassId: 'CLS-A' },
    {
      kind: 'record',
      type: 'stockClassSplit',
      data: { ...stockClassSplit('SPLIT', 'CLS-A', SPLIT_DATE), split_ratio: ratio },
    },
    ...between,
    { kind: 'unfreezeClass', stockClassId: 'CLS-A', ...(valuations === undefined ? {} : { valuations }) },
  ];
}

const unsettled = (book: TestBook, operations: UpdateOperation[]): string[] =>
  findUnsettled(book.index(), operations).map(describeUnsettled);

const settleIssuance = (issuanceId: string, mode: 'scaled' | 'stated' = 'scaled'): UpdateOperation => ({
  kind: 'splitUnitsIssuance',
  splitId: 'SPLIT',
  issuanceId,
  mode,
});
const settleTransfer = (outputIssuanceIds: string[]): UpdateOperation => ({
  kind: 'splitUnitsEvent',
  splitId: 'SPLIT',
  event: { objectType: 'TX_STOCK_TRANSFER', objectId: 'TR-1' },
  originIssuanceIds: ['ISS-A1'],
  originOffsets: ['0'],
  outputIssuanceIds,
});
const settleState = (securityId: string): UpdateOperation => ({
  kind: 'splitUnitsState',
  splitId: 'SPLIT',
  securityId,
  offset: '0',
});

/** A lot issued after the split's date, before the split is known. */
const lateLot = (): TestBook =>
  baseBook()
    .record('stockIssuance', stockIssuance({ id: 'ISS-N', security_id: 'S-N', date: AFTER }))
    .state(
      stockState({ security_id: 'S-N', origin_transaction_id: 'ISS-N', issue_date: AFTER, last_event_date: AFTER })
    );

describe('findUnsettled', () => {
  it('finds nothing in a book from before the split', () => {
    expect(unsettled(baseBook(), splitUpdate())).toEqual([]);
  });

  it('finds an issuance dated on or after the split, and its lot', () => {
    expect(unsettled(lateLot(), splitUpdate())).toEqual([
      'TX_STOCK_ISSUANCE ISS-N is not settled',
      'the lot of security S-N has not taken the split',
    ]);
    expect(unsettled(lateLot(), splitUpdate([settleIssuance('ISS-N')]))).toEqual([
      'the lot of security S-N has not taken the split',
    ]);
    expect(unsettled(lateLot(), splitUpdate([settleIssuance('ISS-N', 'stated'), settleState('S-N')]))).toEqual([]);
  });

  it('looks at each window apart, and only at what comes before the unfreeze', () => {
    const settle = [settleIssuance('ISS-N'), settleState('S-N')];
    expect(unsettled(lateLot(), [...splitUpdate(), ...settle])).toHaveLength(2);
    expect(unsettled(lateLot(), splitUpdate([...settle, { kind: 'withdrawSplit', stockClassId: 'CLS-A' }]))).toEqual(
      []
    );
    expect(unsettled(lateLot(), [{ kind: 'unfreezeClass', stockClassId: 'CLS-A' }])).toEqual([]);
  });

  it('takes what earlier updates settled from the marks of the ledger', () => {
    const open = (): TestBook =>
      new TestBook()
        .record('stockClass', stockClass('CLS-A'))
        .epoch('CLS-A', {
          frozen: true,
          splits: [split('SPLIT', SPLIT_DATE, '2', '1')],
          split_window: { split_id: 'SPLIT', converted: true },
        })
        .record('stockIssuance', stockIssuance({ date: AFTER }));
    const unfreeze: UpdateOperation[] = [{ kind: 'unfreezeClass', stockClassId: 'CLS-A' }];
    const claim = encodeFields(['TX_STOCK_ISSUANCE', 'ISS-A1', 'SPLIT']);
    const lot = { issue_date: AFTER, last_event_date: AFTER };

    expect(unsettled(open().state(stockState(lot)), unfreeze)).toHaveLength(2);
    expect(
      unsettled(
        open()
          .claim('split_stated', claim)
          .state(stockState({ ...lot, split_epoch: 1 })),
        unfreeze
      )
    ).toEqual([]);
  });

  it('counts no split that the update withdrew', () => {
    const book = new TestBook()
      .record('stockClass', stockClass('CLS-A'))
      .epoch('CLS-A', {
        frozen: true,
        splits: [split('WRONG', SPLIT_DATE, '2', '1')],
        split_window: { split_id: 'WRONG', converted: false },
      })
      .record('stockIssuance', stockIssuance({ date: AFTER }))
      .state(stockState({ issue_date: AFTER, last_event_date: AFTER }));
    const [, record, unfreeze] = splitUpdate();
    if (record === undefined || unfreeze === undefined) throw new Error('no split');
    const withdraw: UpdateOperation = { kind: 'withdrawSplit', stockClassId: 'CLS-A' };
    const settle = [settleIssuance('ISS-A1'), settleState('S-A1')];
    expect(unsettled(book, [withdraw, record, ...settle, unfreeze])).toEqual([]);
  });

  it('finds an event, an acceleration and a hold that carry shares of the class, and no record that carries none', () => {
    const hold: OcfStockHold = {
      object_type: 'TX_STOCK_HOLD',
      id: 'HOLD',
      date: AFTER,
      security_id: 'S-A1',
      hold_type: 'REGISTER_SETTLEMENT',
      reference: 'TRADE',
      reason_text: 'Trade',
      quantity: '1',
    };
    const open: OpenHold = {
      hold_id: 'HOLD',
      hold_type: 'REGISTER_SETTLEMENT',
      reference: 'TRADE',
      date: AFTER,
      split_epoch: 0,
      quantity: '1',
    };
    const book = (): TestBook =>
      baseBook({ last_event_date: AFTER, holds: [open] })
        .record('stockHold', hold)
        .record('stockHold', { ...hold, id: 'STOP', hold_type: 'STOP_TRANSFER', quantity: undefined })
        .record('stockAcceptance', stockAcceptance('ACC', 'S-A1', AFTER))
        .record('vestingAcceleration', {
          object_type: 'TX_VESTING_ACCELERATION',
          id: 'FAST',
          date: AFTER,
          security_id: 'S-A1',
          quantity: '10',
          reason_text: 'Sale',
        })
        .record('stockCancellation', {
          object_type: 'TX_STOCK_CANCELLATION',
          id: 'OTHER-CLASS',
          date: AFTER,
          security_id: 'S-OTHER',
          quantity: '10',
          reason_text: 'Error',
        })
        .record('stockIssuance', stockIssuance({ id: 'ISS-O', security_id: 'S-OTHER', stock_class_id: 'CLS-B' }));
    expect(unsettled(book(), splitUpdate())).toEqual([
      'TX_VESTING_ACCELERATION FAST is not settled',
      'TX_STOCK_HOLD HOLD is not settled',
      'the lot of security S-A1 has not taken the split',
    ]);
    // The lot's open hold is settled with it
    expect(unsettled(book(), splitUpdate([settleState('S-A1')]))).toEqual([
      'TX_VESTING_ACCELERATION FAST is not settled',
    ]);
  });

  describe('of an event dated before the split with issuances after it', () => {
    const transferred = (): TestBook =>
      new TestBook()
        .record('stockClass', stockClass('CLS-A'))
        .epoch('CLS-A')
        .record('stockIssuance', stockIssuance())
        .record('stockTransfer', stockTransfer({ resulting_security_ids: ['S-B1', 'S-B2'] }))
        .record('stockIssuance', stockIssuance({ id: 'ISS-B1', security_id: 'S-B1', date: AFTER, quantity: '101' }))
        .record('stockIssuance', stockIssuance({ id: 'ISS-B2', security_id: 'S-B2', date: AFTER, quantity: '499' }));

    it('asks to settle them through the event', () => {
      const off = (id: string): string => `TX_STOCK_ISSUANCE ${id} is not settled through the event that wrote it`;
      const alone = [settleIssuance('ISS-B1'), settleIssuance('ISS-B2')];
      expect(unsettled(transferred(), splitUpdate(alone))).toEqual([off('ISS-B1'), off('ISS-B2')]);
      expect(unsettled(transferred(), splitUpdate([settleTransfer(['ISS-B1', 'ISS-B2'])]))).toEqual([]);
    });

    it('sees in the marks of the ledger that one was scaled as if nothing came before it', () => {
      // The 101 shares of the first issuance are no multiple of the 2 of 3:2, so the second one follows an offset of 1
      const settledAt = (secondOffset: string, claimed: 'split_scaled' | 'split_stated' = 'split_scaled'): TestBook => {
        const claim = (id: string): string[] => ['TX_STOCK_ISSUANCE', id, 'SPLIT'];
        return new TestBook()
          .record('stockClass', stockClass('CLS-A'))
          .epoch('CLS-A', {
            frozen: true,
            splits: [split('SPLIT', SPLIT_DATE, '3', '2')],
            split_window: { split_id: 'SPLIT', converted: true },
          })
          .record('stockIssuance', stockIssuance())
          .record('stockTransfer', stockTransfer({ resulting_security_ids: ['S-B1', 'S-B2'] }))
          .record('stockIssuance', stockIssuance({ id: 'ISS-B1', security_id: 'S-B1', date: AFTER, quantity: '151.5' }))
          .record('stockIssuance', stockIssuance({ id: 'ISS-B2', security_id: 'S-B2', date: AFTER, quantity: '748.5' }))
          .claim(claimed, encodeFields(claim('ISS-B1')))
          .claim(claimed, encodeFields(claim('ISS-B2')))
          .claim('split_offset', encodeFields([...claim('ISS-B1'), '0.0']))
          .claim('split_offset', encodeFields([...claim('ISS-B2'), secondOffset]));
      };
      const unfreeze: UpdateOperation[] = [{ kind: 'unfreezeClass', stockClassId: 'CLS-A' }];
      const found = (book: TestBook): string[] => findUnsettled(book.index(), unfreeze).map(({ id }) => id);
      expect(found(settledAt('1.0'))).toEqual([]);
      expect(found(settledAt('0.0'))).toEqual(['ISS-B2']);
      expect(found(settledAt('1.0', 'split_stated'))).toEqual(['ISS-B1', 'ISS-B2']);
    });

    it('leaves alone an issuance that is not the event’s, or whose event is settled itself', () => {
      const settledAlone = (book: TestBook): string[] => unsettled(book, splitUpdate([settleIssuance('ISS-B1')]));
      const book = (classId = 'CLS-A'): TestBook =>
        new TestBook()
          .record('stockClass', stockClass('CLS-A'))
          .epoch('CLS-A')
          .record('stockIssuance', stockIssuance({ stock_class_id: classId }))
          .record('stockIssuance', stockIssuance({ id: 'ISS-B1', security_id: 'S-B1', date: AFTER }));
      const reissuance: OcfStockReissuance = {
        object_type: 'TX_STOCK_REISSUANCE',
        id: 'RE-1',
        date: '2024-03-01',
        security_id: 'S-A1',
        resulting_security_ids: ['S-B1'],
      };
      expect(settledAlone(book().record('stockReissuance', reissuance))).toHaveLength(1);
      // It only named the issuance, or its source is of another class
      const named = encodeFields(['TX_STOCK_REISSUANCE', 'RE-1', 'S-B1']);
      expect(settledAlone(book().record('stockReissuance', reissuance).claim('unwritten_output', named))).toEqual([]);
      expect(settledAlone(book('CLS-B').record('stockReissuance', reissuance))).toEqual([]);

      const claimed = new TestBook()
        .record('stockClass', stockClass('CLS-A'))
        .epoch('CLS-A', {
          frozen: true,
          splits: [split('SPLIT', SPLIT_DATE, '3', '2')],
          split_window: { split_id: 'SPLIT', converted: true },
        })
        .record('stockIssuance', stockIssuance({ date: AFTER }))
        .record('stockTransfer', stockTransfer({ date: AFTER }))
        .record('stockIssuance', stockIssuance({ id: 'ISS-B1', security_id: 'S-B1', date: AFTER }))
        .claim('split_stated', encodeFields(['TX_STOCK_ISSUANCE', 'ISS-A1', 'SPLIT']))
        .claim('split_stated', encodeFields(['TX_STOCK_ISSUANCE', 'ISS-B1', 'SPLIT']))
        .claim('split_stated', encodeFields(['TX_STOCK_TRANSFER', 'TR-1', 'SPLIT']));
      expect(unsettled(claimed, [{ kind: 'unfreezeClass', stockClassId: 'CLS-A' }])).toEqual([]);
    });

    it.each([
      ['went to another class', { stock_class_id: 'CLS-B' }, false],
      ['the event only named', {}, true],
    ])('counts nothing before it of what %s', (_name, overrides, isNamedOnly) => {
      const claim = ['TX_STOCK_ISSUANCE', 'ISS-B2', 'SPLIT'];
      const book = new TestBook()
        .record('stockClass', stockClass('CLS-A'))
        .epoch('CLS-A', {
          frozen: true,
          splits: [split('SPLIT', SPLIT_DATE, '3', '2')],
          split_window: { split_id: 'SPLIT', converted: true },
        })
        .record('stockIssuance', stockIssuance())
        .record('stockReissuance', {
          object_type: 'TX_STOCK_REISSUANCE',
          id: 'RE-1',
          date: '2024-03-01',
          security_id: 'S-A1',
          resulting_security_ids: ['S-B1', 'S-B2'],
        })
        .record(
          'stockIssuance',
          stockIssuance({ id: 'ISS-B1', security_id: 'S-B1', date: '2024-02-01', quantity: '101', ...overrides })
        )
        .record('stockIssuance', stockIssuance({ id: 'ISS-B2', security_id: 'S-B2', date: AFTER, quantity: '748.5' }))
        .claim('split_scaled', encodeFields(claim))
        .claim('split_offset', encodeFields([...claim, '0.0']));
      if (isNamedOnly) book.claim('unwritten_output', encodeFields(['TX_STOCK_REISSUANCE', 'RE-1', 'S-B1']));
      expect(unsettled(book, [{ kind: 'unfreezeClass', stockClassId: 'CLS-A' }])).toEqual([]);
    });
  });

  describe('of valuations', () => {
    const valuation = (id: string, amount: string, effective = AFTER): OcfValuation => ({
      object_type: 'VALUATION',
      id,
      stock_class_id: 'CLS-A',
      price_per_share: { amount, currency: 'USD' },
      effective_date: effective,
      valuation_type: '409A',
    });
    const book = (): TestBook =>
      baseBook()
        .record('valuation', valuation('VAL', '10'))
        .record('valuation', valuation('OLD', '9', '2024-05-31'));
    const edit = (amount: string): UpdateOperation => ({
      kind: 'edit',
      type: 'valuation',
      data: valuation('VAL', amount),
    });
    const found = (between: UpdateOperation[], valuations?: ValuationUnits[], ratio = THREE_FOR_TWO): string[] =>
      unsettled(book(), splitUpdate(between, { ratio, ...(valuations === undefined ? {} : { valuations }) }));
    const missing = ['VALUATION VAL is not declared with its price'];
    const scaled: ValuationUnits = { valuationId: 'VAL', mode: 'scaled', priceBefore: '10' };
    const stated: ValuationUnits = { ...scaled, mode: 'stated' };

    it('asks for the units of one that is effective on or after the split', () => {
      expect(found([])).toEqual(missing);
      expect(found([], [stated])).toEqual([]);
      expect(found([{ kind: 'delete', type: 'valuation', objectId: 'VAL' }])).toEqual([]);
    });

    it('checks the price against what was declared', () => {
      expect(found([], [scaled])).toEqual(missing);
      expect(found([edit('6.6666666667')], [scaled])).toEqual([]);
      expect(found([edit('6.6666666667')], [stated])).toEqual(missing);
      expect(found([], [{ ...stated, priceBefore: '11' }])).toEqual(missing);
      expect(found([edit('11')], [{ ...stated, priceBefore: '11' }])).toEqual(missing);
    });

    it('leaves alone one that is written after the split', () => {
      const created: UpdateOperation = { kind: 'record', type: 'valuation', data: valuation('NEW', '5') };
      expect(unsettled(baseBook(), splitUpdate([created]))).toEqual([]);
    });
  });

  it('refuses to judge a book without its records', () => {
    const index = new RegisterIndex({ context: CONTEXT, offset: 1, retainPayloads: false });
    for (const contract of lateLot().index().records()) index.add({ kind: 'record', context: CONTEXT, contract });
    expect(() => findUnsettled(index, splitUpdate())).toThrow('retainPayloads');
  });

  it('refuses to judge a book with contracts it cannot read, but only a window', () => {
    const index = lateLot().index();
    index.addUnreadable({
      contractId: 'cid-unknown',
      templateId: 'pkg:Mod:T',
      packageName: null,
      capTableId: CONTEXT.cap_table_id,
      reason: 'unknown_template',
      message: 'Unknown field',
    });
    expect(() => findUnsettled(index, splitUpdate())).toThrow(/cannot read: cid-unknown: Unknown field/);
    expect(findUnsettled(index, [{ kind: 'unfreezeClass', stockClassId: 'CLS-A' }])).toEqual([]);
  });

  it('stays quick on a large book', () => {
    const count = 20_000;
    const book = baseBook();
    const settle: UpdateOperation[] = [];
    for (let place = 0; place < count; place += 1) {
      const date = place % 2 === 0 ? AFTER : '2024-02-01';
      book
        .record('stockIssuance', stockIssuance({ id: `ISS-${place}`, security_id: `S-${place}`, date }))
        .state(stockState({ security_id: `S-${place}`, origin_transaction_id: `ISS-${place}`, last_event_date: date }));
      if (place % 2 === 0) settle.push(settleIssuance(`ISS-${place}`), settleState(`S-${place}`));
    }
    const index = book.index();
    const start = performance.now();
    expect(findUnsettled(index, splitUpdate())).toHaveLength(count);
    expect(findUnsettled(index, splitUpdate(settle))).toEqual([]);
    // Far above what one pass takes, far below what one per record would
    expect(performance.now() - start).toBeLessThan(5_000);
  });
});

describe('CapTableUpdate', () => {
  const build = (index: RegisterIndex, operations: UpdateOperation[], inputs?: 'given'): void => {
    const update = new CapTableUpdate({
      capTableContractId: 'anchor',
      transferAgent: CONTEXT.transfer_agent,
      index,
      ...(inputs === undefined ? {} : { inputs: { states: [], epochs: [], shards: [], records: [] } }),
    });
    for (const operation of operations) update.operation(operation);
    update.build();
  };

  it.each([undefined, 'given'] as const)('does not unfreeze a class with anything unsettled (inputs %s)', (inputs) => {
    expect(() => build(lateLot().index(), splitUpdate(), inputs)).toThrow(
      expect.objectContaining({
        classification: 'split_not_settled',
        message: expect.stringContaining(
          'Stock class CLS-A stays frozen until split SPLIT is settled: TX_STOCK_ISSUANCE ISS-N is not settled; the lot of security S-N has not taken the split'
        ),
      })
    );
    expect(() => build(lateLot().index(), splitUpdate([settleIssuance('ISS-N'), settleState('S-N')]))).not.toThrow();
  });

  it('names a few of many, and counts the rest', () => {
    const book = baseBook();
    for (let place = 0; place < 1000; place += 1) {
      book.record('stockIssuance', stockIssuance({ id: `ISS-${place}`, security_id: `S-${place}`, date: AFTER }));
    }
    expect(() => build(book.index(), splitUpdate())).toThrow(
      /ISS-0 is not settled;.*ISS-7 is not settled; and 992 more$/
    );
  });
});
