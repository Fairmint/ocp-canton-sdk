import { encodeFields, objectClaimId } from '../../src/register/ids';
import {
  describeMissingInput,
  resolveCancelHoldsInputs,
  resolvePlaceHoldsInputs,
  resolveSettleInputs,
  resolveUpdateInputs,
} from '../../src/register/inputs';
import type { UpdateOperation } from '../../src/types/register';
import {
  baseBook,
  initialShardOf,
  objectShard,
  stakeholder,
  stockAcceptance,
  stockClass,
  stockClassSplit,
  stockIssuance,
  stockState,
  stockTransfer,
  TestBook,
  vestingStart,
  warrantIssuance,
} from './bookFixtures';
import { split } from './registerFixtures';

function sorted(ids: Iterable<string>): string[] {
  return [...new Set(ids)].sort();
}

function recordIds(records: ReadonlyArray<{ contractId: string }>): string[] {
  return sorted(records.map((record) => record.contractId));
}

const TRANSFER: UpdateOperation = {
  kind: 'stockTransfer',
  transfer: stockTransfer({ quantity: '100', balance_security_id: 'S-A2' }),
  resulting: [
    stockIssuance({ id: 'ISS-B1', security_id: 'S-B1', stakeholder_id: 'SH-B', date: '2024-03-01', quantity: '100' }),
  ],
  balance: stockIssuance({ id: 'ISS-A2', security_id: 'S-A2', date: '2024-03-01', quantity: '500' }),
};

describe('resolveUpdateInputs: new records', () => {
  it('gives an issuance its class epoch, the records it names and the shards of the IDs it claims', () => {
    const { inputs, missing } = resolveUpdateInputs(baseBook().index(), [
      { kind: 'record', type: 'stockIssuance', data: stockIssuance({ id: 'ISS-A2', security_id: 'S-A2' }) },
    ]);

    expect(missing).toEqual([]);
    expect(inputs.states).toEqual([]);
    expect(inputs.epochs).toEqual(['epoch-CLS-A']);
    expect(recordIds(inputs.records)).toEqual(['cid-CLS-A', 'cid-SH-A']);
    expect(sorted(inputs.shards)).toEqual(
      sorted([objectShard('TX_STOCK_ISSUANCE', 'ISS-A2'), initialShardOf('security', 'S-A2')])
    );
  });

  it('needs no input for what the update creates, in either order', () => {
    const { inputs, missing } = resolveUpdateInputs(new TestBook().index(), [
      {
        kind: 'record',
        type: 'stockIssuance',
        data: stockIssuance({ id: 'ISS-N', security_id: 'S-N', stakeholder_id: 'SH-N', stock_class_id: 'CLS-N' }),
      },
      { kind: 'record', type: 'stakeholder', data: stakeholder('SH-N') },
      { kind: 'record', type: 'stockClass', data: stockClass('CLS-N') },
      { kind: 'record', type: 'stockAcceptance', data: stockAcceptance('ACC-N', 'S-N') },
    ]);
    expect(missing).toEqual([]);
    expect(inputs).toMatchObject({ states: [], epochs: [], records: [] });
  });

  it('names what neither the book nor the update holds, once, at the operation that needs it', () => {
    const { missing } = resolveUpdateInputs(new TestBook().index(), [
      { kind: 'record', type: 'stakeholder', data: stakeholder('SH-N') },
      { kind: 'record', type: 'stockIssuance', data: stockIssuance() },
    ]);
    expect(missing.map(describeMissingInput)).toEqual([
      'operation 1 needs stakeholder SH-A',
      'operation 1 needs stockClass CLS-A',
      'operation 1 needs stock class CLS-A',
    ]);
  });

  it('gives a transfer its source’s state, and claims every output and the mark of what it wrote', () => {
    const { inputs, missing } = resolveUpdateInputs(baseBook().index(), [TRANSFER]);

    expect(missing).toEqual([]);
    expect(inputs.states).toEqual(['state-S-A1']);
    expect(inputs.epochs).toEqual(['epoch-CLS-A']);
    expect(recordIds(inputs.records)).toEqual(['cid-CLS-A', 'cid-SH-A', 'cid-SH-B']);
    expect(sorted(inputs.shards)).toEqual(
      sorted([
        objectShard('TX_STOCK_TRANSFER', 'TR-1'),
        objectShard('TX_STOCK_ISSUANCE', 'ISS-B1'),
        objectShard('TX_STOCK_ISSUANCE', 'ISS-A2'),
        initialShardOf('security', 'S-B1'),
        initialShardOf('security', 'S-A2'),
        initialShardOf('written_output', 'S-B1'),
        initialShardOf('written_output', 'S-A2'),
      ])
    );
  });

  it('marks how a lot that was ever held ended, at the seq the update leaves it at', () => {
    const book = baseBook({ seq: 3, hold_events_through: '2024-02-10' }).index();
    const { inputs } = resolveUpdateInputs(book, [
      { kind: 'record', type: 'stockAcceptance', data: stockAcceptance('ACC-1', 'S-A1') },
      TRANSFER,
    ]);
    for (const seq of ['4', '5']) {
      expect(inputs.shards).toContain(initialShardOf('hold_history_end', encodeFields(['S-A1', seq, '2024-02-10'])));
    }
  });

  it('marks a balance the event names without writing it', () => {
    const { inputs, missing } = resolveUpdateInputs(baseBook().index(), [
      {
        kind: 'stockCancellation',
        cancellation: {
          object_type: 'TX_STOCK_CANCELLATION',
          id: 'CX-1',
          date: '2024-03-01',
          security_id: 'S-A1',
          quantity: '100',
          reason_text: 'Repriced',
          balance_security_id: 'S-GONE',
        },
        balance: null,
      },
    ]);
    expect(missing).toEqual([]);
    expect(inputs.shards).toContain(
      initialShardOf('unwritten_balance', objectClaimId({ objectType: 'TX_STOCK_CANCELLATION', objectId: 'CX-1' }))
    );
  });

  it('writes a vesting record on a lot through its state, on a warrant through its issuance', () => {
    const index = baseBook().record('warrantIssuance', warrantIssuance('WI-1', 'W-1')).index();
    const onLot = resolveUpdateInputs(index, [
      { kind: 'record', type: 'vestingStart', data: vestingStart('VS-1', 'S-A1') },
    ]);
    expect(onLot.inputs).toMatchObject({ states: ['state-S-A1'], epochs: ['epoch-CLS-A'], records: [] });
    const onWarrant = resolveUpdateInputs(index, [
      { kind: 'record', type: 'vestingStart', data: vestingStart('VS-2', 'W-1') },
    ]);
    expect(onWarrant.inputs.states).toEqual([]);
    expect(recordIds(onWarrant.inputs.records)).toEqual(['cid-WI-1']);
  });

  it('shows what became of an ended lot to a record on it', () => {
    const index = new TestBook()
      .record('stakeholder', stakeholder('SH-A'))
      .record('stockClass', stockClass('CLS-A'))
      .epoch('CLS-A')
      .record('stockIssuance', stockIssuance())
      .record('stockTransfer', stockTransfer())
      .record('stockIssuance', stockIssuance({ id: 'ISS-B1', security_id: 'S-B1', date: '2024-03-01' }))
      .state(stockState({ security_id: 'S-B1', origin_transaction_id: 'ISS-B1' }))
      .index();
    const { inputs, missing } = resolveUpdateInputs(index, [
      { kind: 'record', type: 'stockAcceptance', data: stockAcceptance('ACC-1', 'S-A1') },
    ]);
    expect(missing).toEqual([]);
    expect(inputs.states).toEqual([]);
    expect(recordIds(inputs.records)).toEqual(['cid-ISS-A1', 'cid-ISS-B1', 'cid-TR-1']);
  });
});

describe('resolveUpdateInputs: corrections', () => {
  it('gives an edited issuance its record, its lot, its epoch and the marks on its security', () => {
    const { inputs, missing } = resolveUpdateInputs(baseBook().index(), [
      { kind: 'edit', type: 'stockIssuance', data: stockIssuance({ stakeholder_id: 'SH-B' }) },
    ]);
    expect(missing).toEqual([]);
    expect(inputs.states).toEqual(['state-S-A1']);
    expect(recordIds(inputs.records)).toEqual(['cid-CLS-A', 'cid-ISS-A1', 'cid-SH-B']);
    for (const mark of ['hold_history', 'settlement_history', 'written_output', 'retired_output'] as const) {
      expect(inputs.shards).toContain(initialShardOf(mark, 'S-A1'));
    }
  });

  it('gives the mark of another event that results in a shared lot, when the event that wrote it is deleted', () => {
    const reissuance = (id: string, source: string) => ({
      object_type: 'TX_STOCK_REISSUANCE' as const,
      id,
      date: '2024-03-01',
      security_id: source,
      resulting_security_ids: ['S-SHARED'],
    });
    const mark = (id: string) => encodeFields(['TX_STOCK_REISSUANCE', id, 'S-SHARED']);
    const shared = () =>
      baseBook()
        .record('stockIssuance', stockIssuance({ id: 'ISS-A2', security_id: 'S-A2' }))
        .record('stockIssuance', stockIssuance({ id: 'ISS-A3', security_id: 'S-A3' }))
        .record('stockIssuance', stockIssuance({ id: 'ISS-SHARED', security_id: 'S-SHARED' }))
        .record('stockReissuance', reissuance('RE-1', 'S-A1'))
        .record('stockReissuance', reissuance('RE-2', 'S-A2'))
        .record('stockReissuance', reissuance('RE-3', 'S-A3'))
        .claim('written_output', 'S-SHARED')
        .claim('unwritten_output', mark('RE-2'))
        .claim('unwritten_output', mark('RE-3'))
        .index();
    const deletion = (id: string) => ({ kind: 'delete' as const, type: 'stockReissuance' as const, objectId: id });

    const { inputs } = resolveUpdateInputs(shared(), [deletion('RE-1')]);
    expect(recordIds(inputs.records)).toEqual(['cid-ISS-A1', 'cid-ISS-SHARED', 'cid-RE-1', 'cid-RE-2']);
    expect(inputs.shards).toContain(initialShardOf('unwritten_output', mark('RE-2')));
    // One that goes too shows nothing
    const both = resolveUpdateInputs(shared(), [deletion('RE-1'), deletion('RE-2')]);
    expect(recordIds(both.inputs.records)).toContain('cid-RE-3');
    // The events that only name the lot say nothing about its own deletion
    const lot = resolveUpdateInputs(shared(), [{ kind: 'delete', type: 'stockIssuance', objectId: 'ISS-SHARED' }]);
    expect(recordIds(lot.inputs.records)).toEqual(['cid-ISS-A1', 'cid-ISS-SHARED', 'cid-RE-1']);
    expect(lot.inputs.shards).toContain(initialShardOf('retired_output', 'S-SHARED'));
  });

  it('gives a wide event’s outputs once, however many of them the update corrects', () => {
    const outputs = Array.from({ length: 3_000 }, (_, place) => `S-B${place}`);
    const book = baseBook().record('stockTransfer', stockTransfer({ resulting_security_ids: outputs }));
    for (const id of outputs) book.record('stockIssuance', stockIssuance({ id: `ISS-${id}`, security_id: id }));
    const index = book.index();
    const started = performance.now();
    const { inputs, missing } = resolveUpdateInputs(
      index,
      outputs.map((id) => ({ kind: 'delete', type: 'stockIssuance', objectId: `ISS-${id}` }))
    );
    // Each output of each deletion again would be nine million claims to hash
    expect(performance.now() - started).toBeLessThan(5_000);
    expect(inputs.records).toHaveLength(outputs.length + 2);
    expect(missing).toEqual([]);
  });

  it('releases a deleted record’s claim', () => {
    const { inputs } = resolveUpdateInputs(baseBook().index(), [
      { kind: 'delete', type: 'stakeholder', objectId: 'SH-B' },
    ]);
    expect(recordIds(inputs.records)).toEqual(['cid-SH-B']);
    expect(inputs.shards).toEqual([objectShard('STAKEHOLDER', 'SH-B')]);
  });

  it('finds a lot that the update recreates, for the event that ends it again', () => {
    const recreate: UpdateOperation = {
      kind: 'setState',
      state: {
        security_id: 'S-A1',
        seq: 3,
        hold_events_through: '2024-02-10',
        issue_date: '2024-01-01',
        last_event_date: '2024-02-10',
        origin_transaction_id: 'ISS-A1',
        quantity: '600',
        stakeholder_id: 'SH-A',
        stock_class_id: 'CLS-A',
        vesting: { kind: 'none' },
        snapshot: null,
        accelerated_since_snapshot: null,
        derived_ids: false,
      },
    };
    const ended = (): TestBook =>
      new TestBook()
        .record('stakeholder', stakeholder('SH-A'))
        .record('stakeholder', stakeholder('SH-B'))
        .record('stockClass', stockClass('CLS-A'))
        .epoch('CLS-A')
        .record('stockIssuance', stockIssuance());
    const { inputs, missing } = resolveUpdateInputs(ended().index(), [recreate, TRANSFER]);
    expect(missing).toEqual([]);
    expect(inputs.states).toEqual([]);
    expect(inputs.epochs).toEqual(['epoch-CLS-A']);
    expect(inputs.shards).toContain(initialShardOf('hold_history_end', encodeFields(['S-A1', '4', '2024-02-10'])));
    // Before the lot is there again, nothing ends it
    expect(resolveUpdateInputs(ended().index(), [TRANSFER, recreate]).missing).toMatchObject([
      { kind: 'state', id: 'S-A1', operationIndex: 0 },
    ]);
  });

  it('gives a withdrawn split its record, found through the class’s open window', () => {
    const index = new TestBook()
      .record('stockClass', stockClass('CLS-A'))
      .epoch('CLS-A', {
        frozen: true,
        splits: [split('SPLIT-1', '2025-01-10', '2', '1')],
        split_window: { split_id: 'SPLIT-1', converted: false },
      })
      .record('stockClassSplit', stockClassSplit('SPLIT-1', 'CLS-A', '2025-01-10'))
      .index();
    const { inputs, missing } = resolveUpdateInputs(index, [{ kind: 'withdrawSplit', stockClassId: 'CLS-A' }]);
    expect(missing).toEqual([]);
    expect(inputs.epochs).toEqual(['epoch-CLS-A']);
    expect(recordIds(inputs.records)).toEqual(['cid-SPLIT-1']);
    expect(inputs.shards).toEqual([objectShard('TX_STOCK_CLASS_SPLIT', 'SPLIT-1')]);
  });

  it('settles a lot’s units with its state, its origin and the split’s claims and offset mark', () => {
    const index = new TestBook()
      .record('stakeholder', stakeholder('SH-A'))
      .record('stockClass', stockClass('CLS-A'))
      .epoch('CLS-A', {
        frozen: true,
        splits: [split('SPLIT-1', '2024-01-01', '2', '3')],
        split_window: { split_id: 'SPLIT-1', converted: false },
      })
      .record('stockIssuance', stockIssuance())
      .state(stockState())
      .index();
    const { inputs, missing } = resolveUpdateInputs(index, [
      { kind: 'splitUnitsState', splitId: 'SPLIT-1', securityId: 'S-A1', offset: '100' },
    ]);
    expect(missing).toEqual([]);
    expect(inputs.states).toEqual(['state-S-A1']);
    const claim = ['TX_STOCK_ISSUANCE', 'ISS-A1', 'SPLIT-1'];
    expect(sorted(inputs.shards)).toEqual(
      sorted([
        initialShardOf('split_scaled', encodeFields(claim)),
        initialShardOf('split_stated', encodeFields(claim)),
        initialShardOf('split_offset', encodeFields([...claim, '1.0'])),
      ])
    );
  });

  it('settles an event for a split that the same update records', () => {
    const transfer = stockTransfer({ balance_security_id: 'S-B2' });
    const output = (id: string, securityId: string, quantity: string) =>
      stockIssuance({ id, security_id: securityId, quantity });
    const index = baseBook()
      .record('stockTransfer', transfer)
      .record('stockIssuance', output('ISS-B1', 'S-B1', '400'))
      .record('stockIssuance', output('ISS-B2', 'S-B2', '600'))
      .index();
    const recorded = stockClassSplit('SPLIT-1', 'CLS-A', '2024-01-01');
    const { inputs } = resolveUpdateInputs(index, [
      { kind: 'freezeClass', stockClassId: 'CLS-A' },
      {
        kind: 'record',
        type: 'stockClassSplit',
        data: { ...recorded, split_ratio: { numerator: '2', denominator: '1000' } },
      },
      {
        kind: 'splitUnitsEvent',
        splitId: 'SPLIT-1',
        event: { objectType: 'TX_STOCK_TRANSFER', objectId: transfer.id },
        originIssuanceIds: ['ISS-A1'],
        originOffsets: ['0'],
        outputIssuanceIds: ['ISS-B1', 'ISS-B2'],
      },
    ]);
    // The balance is scaled after the 400 shares of the first output
    expect(inputs.shards).toContain(
      initialShardOf('split_offset', encodeFields(['TX_STOCK_ISSUANCE', 'ISS-B2', 'SPLIT-1', '400.0']))
    );
  });

  it('shows the ledger the event that wrote an issuance settled on its own, which it then refuses', () => {
    const index = baseBook()
      .record('stockTransfer', stockTransfer({ balance_security_id: 'S-B1' }))
      .record('stockIssuance', stockIssuance({ id: 'ISS-B1', security_id: 'S-B1' }))
      .index();
    const { inputs } = resolveUpdateInputs(index, [
      { kind: 'splitUnitsIssuance', splitId: 'SPLIT-1', issuanceId: 'ISS-B1', mode: 'scaled' },
    ]);
    expect(recordIds(inputs.records)).toEqual(['cid-ISS-A1', 'cid-ISS-B1', 'cid-TR-1']);
    expect(inputs.shards).toContain(initialShardOf('unwritten_balance', encodeFields(['TX_STOCK_TRANSFER', 'TR-1'])));
  });

  it('names a shard to pre-split by its prefix', () => {
    const index = baseBook().index();
    expect(resolveUpdateInputs(index, [{ kind: 'preSplitShard', prefix: '00000000' }]).inputs.shards).toEqual([
      'shard-00000000',
    ]);
    expect(resolveUpdateInputs(index, [{ kind: 'preSplitShard', prefix: '000000000' }]).missing).toEqual([
      { kind: 'shard', operationIndex: 0, id: '000000000' },
    ]);
  });

  describe('the epochs of every class around a corrected issuance', () => {
    const lot = (letter: string, stockClassId: string) =>
      stockIssuance({ id: `ISS-${letter}`, security_id: `S-${letter}`, stock_class_id: stockClassId });
    const classes = (...ids: string[]): TestBook =>
      ids.reduce(
        (book, id) => book.record('stockClass', stockClass(id)).epoch(id),
        new TestBook().record('stakeholder', stakeholder('SH-A'))
      );
    const epochs = (book: TestBook, operations: UpdateOperation[]): string[] => {
      const { inputs, missing } = resolveUpdateInputs(book.index(), operations);
      expect(missing).toEqual([]);
      return sorted(inputs.epochs);
    };

    it('gives those of the sources and results of an event that wrote a deleted lot and stays', () => {
      const converted = (): TestBook =>
        classes('CLS-A', 'CLS-B', 'CLS-C')
          .record('stockIssuance', lot('A', 'CLS-A'))
          .record('stockConversion', {
            object_type: 'TX_STOCK_CONVERSION',
            id: 'CONV',
            date: '2024-01-01',
            security_id: 'S-A',
            quantity_converted: '600',
            resulting_security_ids: ['S-B', 'S-C'],
          })
          .record('stockIssuance', lot('B', 'CLS-B'))
          .record('stockIssuance', lot('C', 'CLS-C'))
          .state(stockState({ security_id: 'S-B', origin_transaction_id: 'ISS-B', stock_class_id: 'CLS-B' }))
          .state(stockState({ security_id: 'S-C', origin_transaction_id: 'ISS-C', stock_class_id: 'CLS-C' }))
          .claim('written_output', 'S-B');
      expect(
        epochs(converted(), [
          { kind: 'endState', securityId: 'S-B' },
          { kind: 'delete', type: 'stockIssuance', objectId: 'ISS-B' },
        ])
      ).toEqual(['epoch-CLS-A', 'epoch-CLS-B', 'epoch-CLS-C']);
    });

    it('gives that of what a consolidation made of a lot that changes class', () => {
      const consolidated = (): TestBook =>
        classes('CLS-A', 'CLS-B', 'CLS-C')
          .record('stockIssuance', lot('A', 'CLS-A'))
          .record('stockIssuance', lot('B', 'CLS-B'))
          .record('stockConsolidation', {
            object_type: 'TX_STOCK_CONSOLIDATION',
            id: 'CON',
            date: '2024-01-01',
            security_ids: ['S-A', 'S-B'],
            resulting_security_id: 'S-R',
          })
          .record('stockIssuance', lot('R', 'CLS-B'))
          .state(stockState({ security_id: 'S-R', origin_transaction_id: 'ISS-R', stock_class_id: 'CLS-B' }));
      const moved = (stockClassId: string): UpdateOperation[] => [
        { kind: 'edit', type: 'stockIssuance', data: { ...lot('A', stockClassId), comments: ['Corrected'] } },
      ];
      expect(epochs(consolidated(), moved('CLS-C'))).toEqual(['epoch-CLS-A', 'epoch-CLS-B', 'epoch-CLS-C']);
      expect(epochs(consolidated(), moved('CLS-A'))).toEqual(['epoch-CLS-A']);
    });
  });
});

describe('the inputs of holds and settlements', () => {
  it('marks a lot’s first hold, and its class’s first settlement hold', () => {
    const placed = resolvePlaceHoldsInputs(baseBook().index(), 'REGISTER_SETTLEMENT', [{ security_id: 'S-A1' }]);
    expect(placed.missing).toEqual([]);
    expect(placed.inputs.states).toEqual(['state-S-A1']);
    expect(sorted(placed.inputs.shards)).toEqual(
      sorted([
        initialShardOf('hold_history', 'S-A1'),
        initialShardOf('settlement_history', 'S-A1'),
        initialShardOf('class_settlement_history', 'CLS-A'),
      ])
    );
    const held = baseBook({ hold_events_through: '2024-02-01', settlement_history: true }).index();
    expect(resolvePlaceHoldsInputs(held, 'REGISTER_SETTLEMENT', [{ security_id: 'S-A1' }]).inputs.shards).toEqual([]);
  });

  it('cancels and settles through each lot’s state, claiming only a new buyer', () => {
    const index = baseBook().index();
    expect(resolveCancelHoldsInputs(index, [{ security_id: 'S-A1' }]).inputs).toMatchObject({
      states: ['state-S-A1'],
      epochs: ['epoch-CLS-A'],
      shards: [],
    });
    expect(resolveCancelHoldsInputs(index, [{ security_id: 'S-X' }]).missing).toEqual([
      { kind: 'state', operationIndex: 0, id: 'S-X' },
    ]);
    const lots = [{ kind: 'release' as const, hold: { security_id: 'S-A1', hold_id: 'H-1' } }];
    const buyer = { kind: 'new' as const, stakeholder: stakeholder('SH-NEW') };
    expect(resolveSettleInputs(index, buyer, lots as never).inputs.shards).toEqual([
      objectShard('STAKEHOLDER', 'SH-NEW'),
    ]);
  });
});
