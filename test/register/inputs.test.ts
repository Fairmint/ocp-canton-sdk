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
  nonStockSecurity,
  objectShard,
  stakeholder,
  stockAcceptance,
  stockClass,
  stockClassSplit,
  stockIssuance,
  stockLot,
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
  kind: 'create',
  type: 'stockTransfer',
  data: stockTransfer({ quantity: '100', balance_security_id: 'S-A2' }),
  outputs: [
    stockIssuance({ id: 'ISS-B1', security_id: 'S-B1', stakeholder_id: 'SH-B', date: '2024-03-01', quantity: '100' }),
    stockIssuance({ id: 'ISS-A2', security_id: 'S-A2', date: '2024-03-01', quantity: '500' }),
  ],
};
const TRANSFER_KEY = { objectType: 'TX_STOCK_TRANSFER', objectId: 'TR-1' } as const;

/** The book after {@link TRANSFER}. */
const transferredBook = (): TestBook =>
  baseBook({ ended: { ended_by: TRANSFER_KEY, wrote: ['S-B1', 'S-A2'], accelerated_since: false } })
    .record('stockTransfer', stockTransfer({ quantity: '100', balance_security_id: 'S-A2' }))
    .record('stockIssuance', stockIssuance({ id: 'ISS-B1', security_id: 'S-B1', quantity: '100' }))
    .lot(stockLot({ security_id: 'S-B1', issuance_id: 'ISS-B1', quantity: '100', written_by: TRANSFER_KEY }))
    .record('stockIssuance', stockIssuance({ id: 'ISS-A2', security_id: 'S-A2', quantity: '500' }))
    .lot(stockLot({ security_id: 'S-A2', issuance_id: 'ISS-A2', quantity: '500', written_by: TRANSFER_KEY }));

describe('resolveUpdateInputs: new records', () => {
  it('gives an issuance its class’s splits, the records it names and the shards of the IDs it claims', () => {
    const { inputs, missing } = resolveUpdateInputs(baseBook().index(), [
      { kind: 'create', type: 'stockIssuance', data: stockIssuance({ id: 'ISS-A2', security_id: 'S-A2' }) },
    ]);

    expect(missing).toEqual([]);
    expect(inputs.lots).toEqual([]);
    expect(inputs.classSplits).toEqual(['splits-CLS-A']);
    expect(recordIds(inputs.records)).toEqual(['cid-CLS-A', 'cid-SH-A']);
    expect(sorted(inputs.shards)).toEqual(
      sorted([objectShard('TX_STOCK_ISSUANCE', 'ISS-A2'), initialShardOf('security', 'S-A2')])
    );
  });

  it('needs no input for what the update creates, in either order', () => {
    const { inputs, missing } = resolveUpdateInputs(new TestBook().index(), [
      {
        kind: 'create',
        type: 'stockIssuance',
        data: stockIssuance({ id: 'ISS-N', security_id: 'S-N', stakeholder_id: 'SH-N', stock_class_id: 'CLS-N' }),
      },
      { kind: 'create', type: 'stakeholder', data: stakeholder('SH-N') },
      { kind: 'create', type: 'stockClass', data: stockClass('CLS-N') },
      { kind: 'create', type: 'stockAcceptance', data: stockAcceptance('ACC-N', 'S-N') },
    ]);
    expect(missing).toEqual([]);
    expect(inputs).toMatchObject({ lots: [], nonStock: [], classSplits: [], records: [] });
  });

  it('names what neither the book nor the update holds, once, at the operation that needs it', () => {
    const { missing } = resolveUpdateInputs(new TestBook().index(), [
      { kind: 'create', type: 'stakeholder', data: stakeholder('SH-N') },
      { kind: 'create', type: 'stockIssuance', data: stockIssuance() },
    ]);
    expect(missing.map(describeMissingInput)).toEqual([
      'operation 1 needs stakeholder SH-A',
      'operation 1 needs stockClass CLS-A',
      'operation 1 needs stock class CLS-A',
    ]);
  });

  it('gives a transfer its source’s lot, and claims every output', () => {
    const { inputs, missing } = resolveUpdateInputs(baseBook().index(), [TRANSFER]);

    expect(missing).toEqual([]);
    expect(inputs.lots).toEqual(['lot-S-A1']);
    expect(inputs.classSplits).toEqual(['splits-CLS-A']);
    expect(recordIds(inputs.records)).toEqual(['cid-CLS-A', 'cid-SH-A', 'cid-SH-B']);
    expect(sorted(inputs.shards)).toEqual(
      sorted([
        objectShard('TX_STOCK_TRANSFER', 'TR-1'),
        objectShard('TX_STOCK_ISSUANCE', 'ISS-B1'),
        objectShard('TX_STOCK_ISSUANCE', 'ISS-A2'),
        initialShardOf('security', 'S-B1'),
        initialShardOf('security', 'S-A2'),
      ])
    );
  });

  it('gives the lots that an event names without writing them', () => {
    const cancellation = (balance: string): UpdateOperation => ({
      kind: 'create',
      type: 'stockCancellation',
      data: {
        object_type: 'TX_STOCK_CANCELLATION',
        id: 'CX-1',
        date: '2024-03-01',
        security_id: 'S-A1',
        quantity: '100',
        reason_text: 'Repriced',
        balance_security_id: balance,
      },
    });
    const { inputs, missing } = resolveUpdateInputs(
      baseBook()
        .record('stockIssuance', stockIssuance({ id: 'ISS-A2', security_id: 'S-A2' }))
        .lot(stockLot({ security_id: 'S-A2', issuance_id: 'ISS-A2' }))
        .index(),
      [cancellation('S-A2')]
    );
    expect(missing).toEqual([]);
    expect(sorted(inputs.lots)).toEqual(['lot-S-A1', 'lot-S-A2']);
    expect(resolveUpdateInputs(baseBook().index(), [cancellation('S-GONE')]).missing).toEqual([
      { kind: 'security', operationIndex: 0, id: 'S-GONE' },
    ]);
  });

  it('gives a record on a security its contract, of a lot or of another instrument', () => {
    const index = baseBook()
      .record('warrantIssuance', warrantIssuance('WAR', 'S-W1'))
      .nonStock(nonStockSecurity())
      .index();
    const accept = (type: 'stockAcceptance' | 'warrantAcceptance', securityId: string): UpdateOperation => ({
      kind: 'create',
      type,
      data: {
        object_type: type === 'stockAcceptance' ? 'TX_STOCK_ACCEPTANCE' : 'TX_WARRANT_ACCEPTANCE',
        id: 'ACC',
        date: '2024-02-01',
        security_id: securityId,
      } as never,
    });
    expect(resolveUpdateInputs(index, [accept('stockAcceptance', 'S-A1')]).inputs).toMatchObject({
      lots: ['lot-S-A1'],
      nonStock: [],
      classSplits: [],
      records: [],
    });
    expect(resolveUpdateInputs(index, [accept('warrantAcceptance', 'S-W1')]).inputs).toMatchObject({
      lots: [],
      nonStock: ['non-stock-S-W1'],
      records: [],
    });
    expect(resolveUpdateInputs(index, [accept('stockAcceptance', 'S-X')]).missing).toMatchObject([
      { kind: 'security', id: 'S-X' },
    ]);
  });

  it('gives a vesting start the issuance and the vesting terms that have its condition', () => {
    const index = baseBook().index();
    const start: UpdateOperation = { kind: 'create', type: 'vestingStart', data: vestingStart('VS', 'S-NEW') };
    const issuance = (vestingTermsId: string): UpdateOperation => ({
      kind: 'create',
      type: 'stockIssuance',
      data: { ...stockIssuance({ id: 'ISS-NEW', security_id: 'S-NEW' }), vesting_terms_id: vestingTermsId },
    });
    expect(resolveUpdateInputs(index, [start, issuance('VT-NONE')]).missing).toMatchObject([
      { kind: 'record', entityType: 'vestingTerms', id: 'VT-NONE' },
    ]);
    // The all-zero UUID stands for no reference
    expect(resolveUpdateInputs(index, [start, issuance('00000000-0000-0000-0000-000000000000')]).missing).toEqual([]);
    const onLedger = resolveUpdateInputs(index, [
      { kind: 'create', type: 'vestingStart', data: vestingStart('VS', 'S-A1') },
    ]).inputs;
    expect(onLedger.records.map(({ entityType }) => entityType)).toContain('stockIssuance');
  });

  it('gives an edited vesting start its vesting terms only when it names another condition', () => {
    const start = { ...vestingStart('VS', 'S-A1'), comments: ['before'] };
    const index = baseBook().record('vestingStart', start).index();
    const typesFor = (data: typeof start): string[] =>
      resolveUpdateInputs(index, [{ kind: 'edit', type: 'vestingStart', data }]).inputs.records.map(
        ({ entityType }) => entityType
      );
    expect(typesFor({ ...start, comments: ['after'] })).toEqual(['vestingStart']);
    expect(typesFor({ ...start, vesting_condition_id: 'other' })).toContain('stockIssuance');
  });

  it('gives the definitions that a write names', () => {
    const index = baseBook().index();
    const missingOf = (operation: UpdateOperation): Array<string | undefined> =>
      resolveUpdateInputs(index, [operation]).missing.map(({ entityType, id }) => `${entityType} ${id}`);
    expect(
      missingOf({
        kind: 'create',
        type: 'stockIssuance',
        data: {
          ...stockIssuance({ id: 'ISS-NEW', security_id: 'S-NEW' }),
          stock_legend_ids: ['L-1'],
          stock_plan_id: 'P-1',
        },
      })
    ).toEqual(['stockLegendTemplate L-1', 'stockPlan P-1']);
    expect(
      missingOf({
        kind: 'create',
        type: 'valuation',
        data: {
          object_type: 'VALUATION',
          id: 'VAL',
          stock_class_id: 'CLS-NONE',
          price_per_share: { amount: '1', currency: 'USD' },
          effective_date: '2024-01-01',
          valuation_type: '409A',
        },
      })
    ).toEqual(['stockClass CLS-NONE']);
    const triggered = warrantIssuance('WAR', 'S-W1');
    expect(
      missingOf({
        kind: 'create',
        type: 'warrantIssuance',
        data: {
          ...triggered,
          exercise_triggers: [
            {
              type: 'ELECTIVE_AT_WILL',
              trigger_id: 'T',
              conversion_right: {
                type: 'WARRANT_CONVERSION_RIGHT',
                conversion_mechanism: { type: 'CUSTOM_CONVERSION', custom_conversion_description: 'As agreed' },
                converts_to_stock_class_id: 'CLS-NONE',
              },
            },
          ],
        },
      })
    ).toEqual(['stockClass CLS-NONE']);
  });

  it('gives an acceleration and a snapshot the splits that their lot reads', () => {
    const index = baseBook().index();
    const operations: UpdateOperation[] = [
      {
        kind: 'create',
        type: 'vestingAcceleration',
        data: {
          object_type: 'TX_VESTING_ACCELERATION',
          id: 'AC',
          date: '2024-02-01',
          security_id: 'S-A1',
          quantity: '10',
          reason_text: 'Sale',
        },
      },
      { kind: 'vestingSnapshot', securityId: 'S-A1', asOf: '2024-02-01', vested: '10' },
    ];
    for (const operation of operations) {
      const { inputs } = resolveUpdateInputs(index, [operation]);
      expect(inputs).toMatchObject({ lots: ['lot-S-A1'], classSplits: ['splits-CLS-A'] });
    }
  });

  it('gives a split its class’s splits', () => {
    const { inputs, missing } = resolveUpdateInputs(baseBook().index(), [
      { kind: 'create', type: 'stockClassSplit', data: stockClassSplit('SPLIT', 'CLS-A', '2024-06-01') },
    ]);
    expect(missing).toEqual([]);
    expect(inputs).toMatchObject({
      lots: [],
      classSplits: ['splits-CLS-A'],
      shards: [objectShard('TX_STOCK_CLASS_SPLIT', 'SPLIT')],
    });
  });
});

describe('resolveUpdateInputs: corrections', () => {
  it('gives an edited issuance its record, its lot, and what the edit names anew', () => {
    const edit = (overrides: Parameters<typeof stockIssuance>[0]) =>
      resolveUpdateInputs(baseBook().index(), [
        { kind: 'edit', type: 'stockIssuance', data: stockIssuance(overrides) },
      ]);
    const moved = edit({ stakeholder_id: 'SH-B' });
    expect(moved.missing).toEqual([]);
    expect(moved.inputs).toMatchObject({ lots: ['lot-S-A1'], classSplits: [], shards: [] });
    expect(recordIds(moved.inputs.records)).toEqual(['cid-ISS-A1', 'cid-SH-B']);
    expect(edit({ quantity: '700' }).inputs).toMatchObject({ lots: ['lot-S-A1'], classSplits: ['splits-CLS-A'] });
    // A comment touches the record alone
    expect(edit({ comments: ['Checked'] }).inputs).toMatchObject({ lots: [], classSplits: [], shards: [] });
  });

  it('gives an edited issuance the event that wrote it, with its sources and other outputs', () => {
    const { inputs, missing } = resolveUpdateInputs(transferredBook().index(), [
      {
        kind: 'edit',
        type: 'stockIssuance',
        data: stockIssuance({ id: 'ISS-B1', security_id: 'S-B1', quantity: '90' }),
      },
    ]);
    expect(missing).toEqual([]);
    expect(sorted(inputs.lots)).toEqual(['lot-S-A1', 'lot-S-A2', 'lot-S-B1']);
    expect(recordIds(inputs.records)).toEqual(['cid-ISS-A2', 'cid-ISS-B1', 'cid-TR-1']);
  });

  it('gives a deleted event its source, what it wrote and the claim it gives up', () => {
    const { inputs, missing } = resolveUpdateInputs(transferredBook().index(), [
      { kind: 'delete', type: 'stockTransfer', objectId: 'TR-1' },
      { kind: 'delete', type: 'stockIssuance', objectId: 'ISS-B1' },
      { kind: 'delete', type: 'stockIssuance', objectId: 'ISS-A2' },
    ]);
    expect(missing).toEqual([]);
    expect(sorted(inputs.lots)).toEqual(['lot-S-A1', 'lot-S-A2', 'lot-S-B1']);
    expect(recordIds(inputs.records)).toEqual(['cid-ISS-A2', 'cid-ISS-B1', 'cid-TR-1']);
    expect(inputs.shards).toContain(objectShard('TX_STOCK_TRANSFER', 'TR-1'));
    expect(inputs.shards).toContain(initialShardOf('security', 'S-B1'));
  });

  it('gives the other events that result in a shared lot when the event that wrote it is deleted', () => {
    const reissuance = (id: string, source: string) => ({
      object_type: 'TX_STOCK_REISSUANCE' as const,
      id,
      date: '2024-03-01',
      security_id: source,
      resulting_security_ids: ['S-SHARED'],
    });
    const key = (objectId: string) => ({ objectType: 'TX_STOCK_REISSUANCE', objectId }) as const;
    const ended = (id: string, wrote: string[]) => ({ ended: { ended_by: key(id), wrote, accelerated_since: false } });
    const shared = (): TestBook =>
      baseBook(ended('RE-1', ['S-SHARED']))
        .record('stockIssuance', stockIssuance({ id: 'ISS-A2', security_id: 'S-A2' }))
        .lot(stockLot({ security_id: 'S-A2', issuance_id: 'ISS-A2', ...ended('RE-2', []) }))
        .record('stockIssuance', stockIssuance({ id: 'ISS-SHARED', security_id: 'S-SHARED' }))
        .lot(
          stockLot({
            security_id: 'S-SHARED',
            issuance_id: 'ISS-SHARED',
            written_by: key('RE-1'),
            also_from: [key('RE-2')],
          })
        )
        .record('stockReissuance', reissuance('RE-1', 'S-A1'))
        .record('stockReissuance', reissuance('RE-2', 'S-A2'));
    const deletion = (id: string) => ({ kind: 'delete' as const, type: 'stockReissuance' as const, objectId: id });

    const { inputs } = resolveUpdateInputs(shared().index(), [deletion('RE-1')]);
    expect(recordIds(inputs.records)).toEqual(['cid-RE-1', 'cid-RE-2']);
    expect(sorted(inputs.lots)).toEqual(['lot-S-A1', 'lot-S-A2', 'lot-S-SHARED']);
    // One that goes too, or a lot that goes with its event, needs none of them
    const both = resolveUpdateInputs(shared().index(), [deletion('RE-1'), deletion('RE-2')]);
    expect(recordIds(both.inputs.records)).toEqual(['cid-RE-1', 'cid-RE-2']);
    const lotToo = resolveUpdateInputs(shared().index(), [
      deletion('RE-1'),
      { kind: 'delete', type: 'stockIssuance', objectId: 'ISS-SHARED' },
    ]);
    expect(recordIds(lotToo.inputs.records)).toEqual(['cid-ISS-SHARED', 'cid-RE-1']);
  });

  it('gives every transfer that shares a lot, with all it ended and results in, when one of them is checked', () => {
    const key = (objectId: string) => ({ objectType: 'TX_STOCK_TRANSFER', objectId }) as const;
    const into = (id: string, source: string, results: string[]) =>
      stockTransfer({ id, security_id: source, resulting_security_ids: results });
    const lot = (letter: string, overrides: Parameters<typeof stockLot>[0] = {}) =>
      stockLot({ security_id: `S-${letter}`, issuance_id: `ISS-${letter}`, ...overrides });
    const ended = (id: string, wrote: string[]) => ({ ended: { ended_by: key(id), wrote, accelerated_since: false } });
    // T-1 and T-2 share S-N, and T-2 and T-3 share S-M
    const shared = (): TestBook => {
      const book = baseBook(ended('T-1', ['S-N']));
      for (const letter of ['B', 'C', 'D', 'N', 'M', 'Z']) {
        book.record('stockIssuance', stockIssuance({ id: `ISS-${letter}`, security_id: `S-${letter}` }));
      }
      return book
        .lot(lot('B', ended('T-2', ['S-M'])))
        .lot(lot('C', ended('T-3', [])))
        .lot(lot('D'))
        .lot(lot('N', { written_by: key('T-1'), also_from: [key('T-2')] }))
        .lot(lot('M', { written_by: key('T-2'), also_from: [key('T-3')] }))
        .lot(lot('Z'))
        .record('stockTransfer', into('T-1', 'S-A1', ['S-N']))
        .record('stockTransfer', into('T-2', 'S-B', ['S-N', 'S-M']))
        .record('stockTransfer', into('T-3', 'S-C', ['S-M']));
    };
    const all = {
      lots: ['lot-S-A1', 'lot-S-B', 'lot-S-C', 'lot-S-M', 'lot-S-N'],
      records: ['cid-ISS-M', 'cid-ISS-N', 'cid-T-1', 'cid-T-2', 'cid-T-3'],
    };
    const given = (operation: UpdateOperation) => {
      const { inputs, missing } = resolveUpdateInputs(shared().index(), [operation]);
      expect(missing).toEqual([]);
      return { lots: sorted(inputs.lots), records: recordIds(inputs.records) };
    };
    // An issuance or a transfer that is corrected, one that is deleted, and one that joins
    const issuance = stockIssuance({ id: 'ISS-M', security_id: 'S-M', quantity: '1' });
    expect(given({ kind: 'edit', type: 'stockIssuance', data: issuance })).toEqual(all);
    expect(
      given({ kind: 'edit', type: 'stockTransfer', data: { ...into('T-1', 'S-A1', ['S-N']), quantity: '1' } })
    ).toEqual(all);
    expect(given({ kind: 'delete', type: 'stockTransfer', objectId: 'T-3' })).toEqual(all);
    expect(given({ kind: 'create', type: 'stockTransfer', data: into('T-4', 'S-D', ['S-N']) })).toEqual({
      ...all,
      lots: sorted([...all.lots, 'lot-S-D']),
    });
  });

  it('gives a transfer into a lot that a conversion wrote the conversion, which says whether it is its balance', () => {
    const conversion = { objectType: 'TX_STOCK_CONVERSION', objectId: 'C-1' } as const;
    const { inputs, missing } = resolveUpdateInputs(
      baseBook({ ended: { ended_by: conversion, wrote: ['S-N'], accelerated_since: false } })
        .record('stockIssuance', stockIssuance({ id: 'ISS-B', security_id: 'S-B' }))
        .lot(stockLot({ security_id: 'S-B', issuance_id: 'ISS-B' }))
        .record('stockIssuance', stockIssuance({ id: 'ISS-N', security_id: 'S-N' }))
        .lot(stockLot({ security_id: 'S-N', issuance_id: 'ISS-N', written_by: conversion }))
        .record('stockConversion', {
          object_type: 'TX_STOCK_CONVERSION',
          id: 'C-1',
          date: '2024-03-01',
          security_id: 'S-A1',
          quantity_converted: '100',
          resulting_security_ids: ['S-N'],
        })
        .index(),
      [
        {
          kind: 'create',
          type: 'stockTransfer',
          data: stockTransfer({ id: 'T-1', security_id: 'S-B', resulting_security_ids: ['S-N'] }),
        },
      ]
    );
    expect(missing).toEqual([]);
    expect(recordIds(inputs.records)).toEqual(['cid-C-1', 'cid-ISS-N']);
    expect(sorted(inputs.lots)).toEqual(['lot-S-B', 'lot-S-N']);
  });

  it('gives a corrected lot its issuance, its splits and the event that ended it', () => {
    const correct: UpdateOperation = {
      kind: 'correctLot',
      lot: { security_id: 'S-A1', last_event_date: '2024-01-01', vesting: null, snapshot: null },
    };
    const open = resolveUpdateInputs(baseBook().index(), [correct]);
    expect(open.missing).toEqual([]);
    expect(open.inputs).toMatchObject({ lots: ['lot-S-A1'], classSplits: ['splits-CLS-A'] });
    expect(recordIds(open.inputs.records)).toEqual(['cid-ISS-A1']);
    const ended = resolveUpdateInputs(transferredBook().index(), [correct]);
    expect(recordIds(ended.inputs.records)).toEqual(['cid-ISS-A1', 'cid-ISS-A2', 'cid-ISS-B1', 'cid-TR-1']);
  });

  it('gives a corrected split its class’s splits', () => {
    const index = new TestBook()
      .record('stockClass', stockClass('CLS-A'))
      .classSplits('CLS-A', [split('SPLIT', '2025-01-10', '2', '1')])
      .record('stockClassSplit', stockClassSplit('SPLIT', 'CLS-A', '2025-01-10'))
      .index();
    const operations: UpdateOperation[] = [
      { kind: 'edit', type: 'stockClassSplit', data: stockClassSplit('SPLIT', 'CLS-A', '2025-01-11') },
      { kind: 'delete', type: 'stockClassSplit', objectId: 'SPLIT' },
    ];
    for (const operation of operations) {
      const { inputs, missing } = resolveUpdateInputs(index, [operation]);
      expect(missing).toEqual([]);
      expect(inputs.classSplits).toEqual(['splits-CLS-A']);
      expect(recordIds(inputs.records)).toEqual(['cid-SPLIT']);
    }
  });

  it('gives a wide event’s outputs once, however many of them the update corrects', () => {
    const outputs = Array.from({ length: 3_000 }, (_, place) => `S-B${place}`);
    const book = baseBook({ ended: { ended_by: TRANSFER_KEY, wrote: outputs, accelerated_since: false } }).record(
      'stockTransfer',
      stockTransfer({ resulting_security_ids: outputs })
    );
    for (const id of outputs) {
      book
        .record('stockIssuance', stockIssuance({ id: `ISS-${id}`, security_id: id }))
        .lot(stockLot({ security_id: id, issuance_id: `ISS-${id}`, written_by: TRANSFER_KEY }));
    }
    const index = book.index();
    const started = performance.now();
    const { inputs, missing } = resolveUpdateInputs(
      index,
      outputs.map((id) => ({
        kind: 'edit',
        type: 'stockIssuance',
        data: stockIssuance({ id: `ISS-${id}`, security_id: id, quantity: '2' }),
      }))
    );
    // Each output for each edit again would be nine million lookups
    expect(performance.now() - started).toBeLessThan(5_000);
    expect(inputs.records).toHaveLength(outputs.length + 1);
    expect(missing).toEqual([]);
  });

  it('releases a deleted record’s claim', () => {
    const { inputs } = resolveUpdateInputs(baseBook().index(), [
      { kind: 'delete', type: 'stakeholder', objectId: 'SH-B' },
    ]);
    expect(recordIds(inputs.records)).toEqual(['cid-SH-B']);
    expect(inputs.shards).toEqual([objectShard('STAKEHOLDER', 'SH-B')]);
  });

  it('names a shard to split by its prefix', () => {
    const index = baseBook().index();
    expect(resolveUpdateInputs(index, [{ kind: 'splitShard', prefix: '00000000' }]).inputs.shards).toEqual([
      'shard-00000000',
    ]);
    expect(resolveUpdateInputs(index, [{ kind: 'splitShard', prefix: '000000000' }]).missing).toEqual([
      { kind: 'shard', operationIndex: 0, id: '000000000' },
    ]);
  });
});

describe('the inputs of holds and settlements', () => {
  it('gives each lot and its class’s splits, and claims only a new buyer', () => {
    const index = baseBook().index();
    const lots = { lots: ['lot-S-A1'], nonStock: [], classSplits: ['splits-CLS-A'], records: [] };
    expect(resolvePlaceHoldsInputs(index, [{ security_id: 'S-A1' }])).toEqual({
      inputs: { ...lots, shards: [] },
      missing: [],
    });
    expect(resolveCancelHoldsInputs(index, [{ security_id: 'S-A1' }]).inputs).toEqual({ ...lots, shards: [] });
    expect(resolveCancelHoldsInputs(index, [{ security_id: 'S-X' }]).missing).toEqual([
      { kind: 'security', operationIndex: 0, id: 'S-X' },
    ]);
    const settled = [{ kind: 'release' as const, hold: { security_id: 'S-A1', hold_id: 'H-1' } }];
    const buyer = { kind: 'new' as const, stakeholder: stakeholder('SH-NEW') };
    expect(resolveSettleInputs(index, buyer, settled as never).inputs).toEqual({
      ...lots,
      shards: [objectShard('STAKEHOLDER', 'SH-NEW')],
    });
  });
});
