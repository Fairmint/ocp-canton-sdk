import { planBook } from '../../src/register/plan';
import type { OcfStockIssuance } from '../../src/types/native';
import type { UpdateOperation } from '../../src/types/register';
import {
  document,
  financing,
  stakeholder,
  stockAcceptance,
  stockClass,
  stockClassSplit,
  stockIssuance,
  stockPlan,
  stockTransfer,
  vestingStart,
  vestingTerms,
  warrantIssuance,
} from './bookFixtures';

const ISSUER = {
  object_type: 'ISSUER',
  id: 'ISSUER-1',
  legal_name: 'Example Corp',
  formation_date: '2020-01-01',
  country_of_formation: 'US',
  tax_ids: [],
};

function lot(id: string, securityId: string, date: string, quantity = '600'): OcfStockIssuance {
  return stockIssuance({ id, security_id: securityId, date, quantity });
}

/** The ID of the record an operation writes, with those of its outputs. */
function shape(operation: UpdateOperation): string {
  if (operation.kind !== 'create') return operation.kind;
  const outputs = operation.outputs ?? [];
  return outputs.length === 0 ? operation.data.id : `${operation.data.id}(${outputs.map(({ id }) => id).join(',')})`;
}

const shapes = (source: unknown[], maxUpdateBytes?: number): string[][] =>
  planBook(source, maxUpdateBytes === undefined ? {} : { maxUpdateBytes }).updates.map((update) => update.map(shape));

const DEFINITIONS = [stakeholder('SH-A'), stakeholder('SH-B'), stockClass('CLS-A')];

describe('planBook', () => {
  it('orders a book given in any order, and gives the issuer apart', () => {
    const source = [
      document('DOC', ['SH-A']),
      financing('FIN', ['ISS-A1']),
      stockAcceptance('ACC', 'S-A1', '2024-02-01'),
      lot('ISS-A1', 'S-A1', '2024-01-15'),
      warrantIssuance('WAR', 'S-W1'),
      stockPlan('PLAN', ['CLS-A']),
      stockClass('CLS-A'),
      vestingTerms('VT'),
      stakeholder('SH-A'),
      ISSUER,
    ];
    const plan = planBook(source);
    expect(plan.issuer?.id).toBe('ISSUER-1');
    expect(plan.unplanned).toEqual([]);
    expect(plan.updates.map((update) => update.map(shape))).toEqual([
      ['SH-A', 'VT', 'CLS-A', 'PLAN', 'WAR', 'ISS-A1', 'ACC', 'DOC', 'FIN'],
    ]);
    expect(planBook([...source].reverse()).updates).toEqual(plan.updates);
  });

  it('writes an event with its issuances, and a record on a lot after what created the lot', () => {
    const transfer = stockTransfer({ date: '2024-03-01', quantity: '500', balance_security_id: 'S-B2' });
    const updates = shapes([
      ...DEFINITIONS,
      vestingStart('EARLY', 'S-B1'),
      lot('ISS-B2', 'S-B2', '2024-03-01', '100'),
      lot('ISS-B1', 'S-B1', '2024-03-01', '500'),
      transfer,
      lot('ISS-A1', 'S-A1', '2024-01-15'),
    ]);
    expect(updates).toEqual([['SH-A', 'SH-B', 'CLS-A', 'ISS-A1', `${transfer.id}(ISS-B1,ISS-B2)`, 'EARLY']]);
  });

  it('writes a split between what is dated before it and what is dated on or after it', () => {
    expect(
      shapes([
        ...DEFINITIONS,
        lot('ISS-2', 'S-2', '2024-06-01'),
        lot('ISS-1', 'S-1', '2024-05-31'),
        stockClassSplit('SPLIT', 'CLS-A', '2024-06-01'),
      ])
    ).toEqual([['SH-A', 'SH-B', 'CLS-A', 'ISS-1', 'SPLIT', 'ISS-2']]);
  });

  it('keeps each update within the size given, and one larger operation on its own', () => {
    expect(shapes(DEFINITIONS, 1)).toEqual([['SH-A'], ['SH-B'], ['CLS-A']]);
    const size = JSON.stringify({ kind: 'create', type: 'stakeholder', data: stakeholder('SH-A') }).length;
    expect(shapes(DEFINITIONS, 2 * size)).toEqual([['SH-A', 'SH-B'], ['CLS-A']]);
    expect(() => shapes([], 0)).toThrow('maxUpdateBytes');
  });

  it('says what it leaves out, and why', () => {
    const [first, second] = [
      stockTransfer({ id: 'T-1', security_id: 'S-1', resulting_security_ids: ['S-2'] }),
      stockTransfer({ id: 'T-2', security_id: 'S-2', resulting_security_ids: ['S-1'] }),
    ];
    const { updates, unplanned } = planBook([
      'text',
      { object_type: 'UNKNOWN', id: 'X' },
      { object_type: 'STAKEHOLDER', id: 'BAD' },
      ISSUER,
      { ...ISSUER, id: 'ISSUER-2' },
      {
        object_type: 'TX_STOCK_CONSOLIDATION',
        id: 'CON',
        date: '2024-01-01',
        security_ids: ['S-9'],
        resulting_security_id: 'NONE',
        reason_text: 'Tidy up',
      },
      first,
      second,
      lot('ISS-1', 'S-1', '2024-01-01'),
      lot('ISS-2', 'S-2', '2024-01-01'),
    ]);
    expect(updates).toEqual([]);
    expect(unplanned.map(({ position, objectId }) => [position, objectId])).toEqual([
      [0, null],
      [1, 'X'],
      [2, 'BAD'],
      [4, 'ISSUER-2'],
      [5, 'CON'],
      [6, 'T-1'],
      [7, 'T-2'],
      [8, 'ISS-1'],
      [9, 'ISS-2'],
    ]);
  });

  it('leaves out a record that names a definition the source does not have', () => {
    const adjustment = {
      object_type: 'TX_STOCK_CLASS_AUTHORIZED_SHARES_ADJUSTMENT',
      id: 'ADJ',
      date: '2024-01-01',
      stock_class_id: 'NONE',
      new_shares_authorized: '1000',
    };
    const { updates, unplanned } = planBook([...DEFINITIONS, adjustment]);
    expect(updates.flat().map(shape)).not.toContain('ADJ');
    expect(unplanned).toMatchObject([{ objectId: 'ADJ', reason: 'The source has no stockClass NONE, which it names' }]);
  });

  it.each([
    ['after', '2024-05-31', '2024-06-01'],
    ['before', '2024-06-01', '2024-05-31'],
  ])('leaves out an event with an issuance on the day %s a split parts them', (_name, eventDate, issueDate) => {
    const { updates, unplanned } = planBook([
      ...DEFINITIONS,
      lot('ISS-A1', 'S-A1', '2024-01-15'),
      stockTransfer({ date: eventDate }),
      lot('ISS-B1', 'S-B1', issueDate),
      stockClassSplit('SPLIT', 'CLS-A', '2024-06-01'),
      stockClassSplit('SPLIT-OTHER', 'CLS-B', '2024-05-31'),
      stockClass('CLS-B'),
    ]);
    expect(updates.flat().map(shape)).not.toContain('TR-1(ISS-B1)');
    expect(unplanned).toMatchObject([
      {
        position: 4,
        objectId: 'TR-1',
        reason: expect.stringMatching(/split of 2024-06-01 lies between .*TR-1.*ISS-B1/),
      },
      { position: 5, objectId: 'ISS-B1' },
    ]);
  });

  it('leaves out an event that carries shares of a lot issued later, past a split', () => {
    const planned = (record: object, issued: Partial<OcfStockIssuance> = {}, split = '2024-06-01'): string[] =>
      planBook([
        ...DEFINITIONS,
        { ...lot('ISS-A1', 'S-A1', '2024-06-02'), ...issued },
        { id: 'EVENT', date: '2024-05-31', security_id: 'S-A1', ...record },
        stockClassSplit('SPLIT', 'CLS-A', split),
      ]).unplanned.map(({ objectId, reason }) => `${objectId}: ${reason}`);
    const cancellation = { object_type: 'TX_STOCK_CANCELLATION', quantity: '600', reason_text: 'Error' };
    const acceleration = { object_type: 'TX_VESTING_ACCELERATION', quantity: '10', reason_text: 'Sale' };
    const vestings = [{ date: '2025-01-01', amount: '1000' }];
    const refusal = [expect.stringMatching(/^EVENT: The split of 2024-06-01 lies between .*ISS-A1/)];

    expect(planned(cancellation)).toEqual(refusal);
    // No split parts them, the record carries no shares, or the ledger brings its shares through the split
    expect(planned(cancellation, {}, '2024-06-03')).toEqual([]);
    expect(planned(cancellation, {}, '2024-05-31')).toEqual([]);
    expect(planned(acceleration, { vestings })).toEqual([]);
    expect(planned({ object_type: 'TX_STOCK_RETRACTION', reason_text: 'Error' })).toEqual([]);
    expect(planned({ object_type: 'TX_STOCK_ACCEPTANCE' }, { vestings })).toEqual([]);
  });

  it('plans an event whose issuance is of a later day, when no split of the class parts them', () => {
    const source = (split: string, stockClassId = 'CLS-A') => [
      ...DEFINITIONS,
      stockClass('CLS-B'),
      lot('ISS-A1', 'S-A1', '2024-01-15'),
      stockTransfer({ date: '2024-05-01' }),
      lot('ISS-B1', 'S-B1', '2024-06-01'),
      stockClassSplit('SPLIT', stockClassId, split),
    ];
    expect(planBook(source('2024-01-15')).unplanned).toEqual([]);
    expect(planBook(source('2024-06-02')).unplanned).toEqual([]);
    expect(planBook(source('2024-05-15', 'CLS-B')).unplanned).toEqual([]);
  });

  describe('an event that leaves something of its lot', () => {
    const planned = (quantity: string, balance: string | undefined, others: unknown[] = [], held = '600'): string[] =>
      planBook([
        ...DEFINITIONS,
        lot('ISS-A1', 'S-A1', '2024-01-15', held),
        stockTransfer({ quantity, ...(balance === undefined ? {} : { balance_security_id: 'S-A2' }) }),
        lot('ISS-B1', 'S-B1', '2024-03-01', quantity),
        ...(balance === undefined || balance === 'missing' ? [] : [lot('ISS-A2', 'S-A2', '2024-03-01', balance)]),
        ...others,
      ]).unplanned.flatMap(({ objectId, reason }) => (objectId === 'TR-1' ? [reason] : []));

    it('is planned with a balance of exactly the rest', () => {
      expect(planned('100', '500')).toEqual([]);
      expect(planned('600', undefined)).toEqual([]);
    });

    it.each([
      ['no balance', '100', undefined, 'no balance issuance holds the rest'],
      ['a balance the source does not issue', '100', 'missing', 'no stock issuance of its balance security S-A2'],
      ['a balance of other shares', '100', '400', 'its balance S-A2 holds 400'],
      ['a balance of a whole lot', '600', '1', 'its balance S-A2 holds 1'],
      ['more than the lot holds', '601', undefined, 'It takes 601 shares of security S-A1, which holds 600'],
    ])('is left out with %s', (_name, quantity, balance, reason) => {
      expect(planned(quantity, balance)).toEqual([expect.stringContaining(reason)]);
    });

    it('counts a split exactly', () => {
      const reverse = {
        ...stockClassSplit('SPLIT', 'CLS-A', '2024-02-01'),
        split_ratio: { numerator: '1', denominator: '3' },
      };
      expect(planned('133', undefined, [reverse], '400')).toEqual([
        expect.stringContaining('133 of the 133.3333333333 shares'),
      ]);
      expect(planned('134', undefined, [reverse], '400')).toEqual([expect.stringContaining('stock reissuance')]);
      expect(planned('133', '0.3333333333', [reverse], '400')).toEqual([]);
      const rounded = planBook([
        ...DEFINITIONS,
        lot('ISS-A1', 'S-A1', '2024-01-15', '400'),
        reverse,
        { ...reissuance('RE', 'S-A1', ['S-A2']), split_transaction_id: 'SPLIT' },
        lot('ISS-A2', 'S-A2', '2024-03-01', '134'),
      ]);
      expect(rounded.unplanned).toEqual([]);
    });

    it('is in the units after a split of its own day', () => {
      const split = stockClassSplit('SPLIT', 'CLS-A', '2024-03-01');
      expect(planned('100', '500', [split])).toEqual([expect.stringContaining('100 of the 1200 shares')]);
      expect(planned('200', '1000', [split])).toEqual([]);
    });
  });

  it('writes a balance of no shares on its own, as an event on a whole lot takes none', () => {
    const { updates, unplanned } = planBook([
      ...DEFINITIONS,
      lot('ISS-A1', 'S-A1', '2024-01-15'),
      stockTransfer({ balance_security_id: 'S-B2' }),
      lot('ISS-B1', 'S-B1', '2024-03-01'),
      { ...lot('ISS-B2', 'S-B2', '2024-03-01'), quantity: '0.00' },
    ]);
    expect(unplanned).toEqual([]);
    expect(updates.flat().map(shape)).toEqual(['SH-A', 'SH-B', 'CLS-A', 'ISS-A1', 'ISS-B2', 'TR-1(ISS-B1)']);
  });

  const cancellation = (id: string, securityId: string, date: string, quantity = '1') => ({
    object_type: 'TX_STOCK_CANCELLATION',
    id,
    date,
    security_id: securityId,
    quantity,
    balance_security_id: 'S-REST',
    reason_text: 'Error',
  });

  it('lets an event name the balance of another one', () => {
    const { updates, unplanned } = planBook([
      ...DEFINITIONS,
      ...['3', '4'].map((id) => lot(`ISS-${id}`, `S-${id}`, '2024-01-15')),
      cancellation('C-3', 'S-3', '2024-03-01'),
      cancellation('C-4', 'S-4', '2024-03-02', '600'),
      lot('ISS-REST', 'S-REST', '2024-03-01', '599'),
    ]);
    expect(unplanned).toEqual([]);
    expect(updates.flat().map(shape).slice(-2)).toEqual(['C-3(ISS-REST)', 'C-4']);
  });

  it('leaves out a transfer into the balance of another event, which holds what that one left', () => {
    const { unplanned } = planBook([
      ...DEFINITIONS,
      ...['1', '3'].map((id) => lot(`ISS-${id}`, `S-${id}`, '2024-01-15')),
      cancellation('C-3', 'S-3', '2024-03-01'),
      lot('ISS-REST', 'S-REST', '2024-03-01'),
      stockTransfer({ id: 'T-1', security_id: 'S-1', resulting_security_ids: ['S-REST'], date: '2024-03-02' }),
    ]);
    expect(unplanned.map(({ objectId }) => objectId)).toEqual(['C-3', 'ISS-REST', 'T-1']);
    expect(new Set(unplanned.map(({ reason }) => reason))).toEqual(
      new Set([
        'Several events result in security S-REST, but the balance of an event, or the result of a consolidation, holds what that one event left',
      ])
    );
  });

  it('writes transfers that share a result in one update, whatever its size and what lies between them', () => {
    const source = [
      ...DEFINITIONS,
      ...['1', '2', '4'].map((id) => lot(`ISS-${id}`, `S-${id}`, '2024-01-15')),
      // The seller's rest goes into the same certificate a month later, once an event in between has taken its part
      stockTransfer({
        id: 'T-1',
        security_id: 'S-1',
        resulting_security_ids: ['S-SHARED'],
        quantity: '500',
        balance_security_id: 'S-1A',
        date: '2024-03-01',
      }),
      lot('ISS-1A', 'S-1A', '2024-03-01', '100'),
      { ...cancellation('C-1', 'S-1A', '2024-03-05'), balance_security_id: 'S-1B' },
      lot('ISS-1B', 'S-1B', '2024-03-05', '99'),
      stockAcceptance('ACC-4', 'S-4', '2024-03-10'),
      stockTransfer({
        id: 'T-2',
        security_id: 'S-1B',
        quantity: '99',
        resulting_security_ids: ['S-SHARED', 'S-OWN'],
        date: '2024-04-01',
      }),
      lot('ISS-OWN', 'S-OWN', '2024-04-01'),
      stockTransfer({ id: 'T-3', security_id: 'S-2', resulting_security_ids: ['S-OWN'], date: '2024-04-02' }),
      lot('ISS-SHARED', 'S-SHARED', '2024-03-01'),
      stockTransfer({ id: 'T-4', security_id: 'S-SHARED', resulting_security_ids: ['S-5'], date: '2024-05-01' }),
      lot('ISS-5', 'S-5', '2024-05-01'),
    ];
    expect(planBook(source).unplanned).toEqual([]);
    const updates = shapes(source, 1);
    expect(updates).toContainEqual(['T-1(ISS-SHARED,ISS-1A)', 'C-1(ISS-1B)', 'T-2(ISS-OWN)', 'T-3']);
    expect(updates.filter((update) => update.length > 1)).toHaveLength(1);
    expect(updates[updates.length - 1]).toEqual(['T-4(ISS-5)']);
    expect(shapes([...source].reverse(), 1).slice(2)).toEqual(updates.slice(2));
  });

  it('writes a transfer with the exercises and conversions that result in the same lot', () => {
    const exercise = {
      object_type: 'TX_WARRANT_EXERCISE',
      id: 'WX',
      date: '2024-06-01',
      security_id: 'S-W1',
      trigger_id: 'T',
      resulting_security_ids: ['S-SHARED'],
    };
    const updates = shapes(
      [
        ...DEFINITIONS,
        ...['1', '2'].map((id) => lot(`ISS-${id}`, `S-${id}`, '2024-01-15')),
        warrantIssuance('WAR', 'S-W1'),
        exercise,
        conversion('C-2', 'S-2', ['S-SHARED']),
        stockTransfer({ id: 'T-1', security_id: 'S-1', resulting_security_ids: ['S-SHARED'], date: '2024-04-01' }),
        lot('ISS-SHARED', 'S-SHARED', '2024-03-01'),
      ],
      1
    );
    expect(updates[updates.length - 1]).toEqual(['C-2(ISS-SHARED)', 'T-1', 'WX']);
  });

  const reissuance = (id: string, securityId: string, results: string[], date = '2024-03-01') => ({
    object_type: 'TX_STOCK_REISSUANCE',
    id,
    date,
    security_id: securityId,
    resulting_security_ids: results,
  });
  const conversion = (id: string, securityId: string, results: string[], date = '2024-03-01') => ({
    object_type: 'TX_STOCK_CONVERSION',
    id,
    date,
    security_id: securityId,
    quantity_converted: '600',
    resulting_security_ids: results,
  });

  it('lets one conversion or reissuance write a lot that several result in, before the others name it', () => {
    const { updates, unplanned } = planBook([
      ...DEFINITIONS,
      ...['1', '2', '3'].map((id) => lot(`ISS-${id}`, `S-${id}`, '2024-01-15')),
      reissuance('R-EARLY', 'S-1', ['S-SHARED', 'S-OWN'], '2024-02-01'),
      stockClassSplit('SPLIT', 'CLS-A', '2024-02-15'),
      reissuance('R-WRITES', 'S-2', ['S-SHARED'], '2024-03-01'),
      { ...conversion('C-LATE', 'S-3', ['S-OTHER', 'S-SHARED'], '2024-03-02'), quantity_converted: '1200' },
      lot('ISS-SHARED', 'S-SHARED', '2024-03-01'),
      lot('ISS-OWN', 'S-OWN', '2024-02-01'),
      lot('ISS-OTHER', 'S-OTHER', '2024-03-02'),
    ]);
    expect(unplanned).toEqual([]);
    const events = updates
      .flat()
      .map(shape)
      .filter((name) => /^[RC]-/.test(name));
    // The first event is parted from the lot by the split, so the second writes it, and the first waits for it
    expect(events).toEqual(['R-WRITES(ISS-SHARED)', 'R-EARLY(ISS-OWN)', 'C-LATE(ISS-OTHER)']);
  });

  it('plans a conversion that names its own source, which writes nothing for it', () => {
    const { updates, unplanned } = planBook([
      ...DEFINITIONS,
      lot('ISS-1', 'S-1', '2024-01-15'),
      conversion('C-1', 'S-1', ['S-1', 'S-2']),
      lot('ISS-2', 'S-2', '2024-03-01'),
    ]);
    expect(unplanned).toEqual([]);
    expect(updates.flat().map(shape)).toContain('C-1(ISS-2)');
  });

  it('writes same-day splits of a class in the order of their IDs, whatever the order of the source', () => {
    const source = [
      ...DEFINITIONS,
      lot('ISS-1', 'S-1', '2024-01-15'),
      { ...stockClassSplit('SPLIT-B', 'CLS-A', '2024-06-01'), split_ratio: { numerator: '1', denominator: '3' } },
      { ...stockClassSplit('SPLIT-A', 'CLS-A', '2024-06-01'), split_ratio: { numerator: '3', denominator: '1' } },
    ];
    const splits = (objects: unknown[]) =>
      planBook(objects)
        .updates.flat()
        .map(shape)
        .filter((name) => name.startsWith('SPLIT'));
    expect(splits(source)).toEqual(['SPLIT-A', 'SPLIT-B']);
    expect(splits([...source].reverse())).toEqual(['SPLIT-A', 'SPLIT-B']);
  });

  it('leaves out what needs something it leaves out, and nothing else', () => {
    const { updates, unplanned } = planBook([
      ...DEFINITIONS,
      ...['1', '2'].map((id) => lot(`ISS-${id}`, `S-${id}`, '2024-01-15')),
      stockTransfer({ id: 'T-1', security_id: 'S-1', resulting_security_ids: ['S-SHARED', 'S-GONE'] }),
      stockTransfer({ id: 'T-2', security_id: 'S-2', resulting_security_ids: ['S-SHARED'] }),
      lot('ISS-SHARED', 'S-SHARED', '2024-03-01'),
      stockTransfer({ id: 'T-3', security_id: 'S-SHARED', resulting_security_ids: ['S-3'], date: '2024-04-01' }),
      lot('ISS-3', 'S-3', '2024-04-01'),
      stockAcceptance('ACC-3', 'S-3', '2024-04-02'),
      stockAcceptance('ACC-1', 'S-1', '2024-02-02'),
    ]);
    expect(updates.flat().map(shape)).toEqual(['SH-A', 'SH-B', 'CLS-A', 'ISS-1', 'ISS-2', 'ACC-1']);
    expect(unplanned.map(({ objectId, reason }) => [objectId, reason])).toEqual([
      ['T-1', 'The source has no stock issuance of its resulting security S-GONE'],
      // Without the first, its shares are missing
      ['T-2', 'It needs T-1, which is left out'],
      ['ISS-SHARED', 'The source has no stock issuance of its resulting security S-GONE'],
      ['T-3', 'It needs T-1, which is left out'],
      ['ISS-3', 'It needs T-1, which is left out'],
      ['ACC-3', 'It needs T-3, which is left out'],
    ]);
  });

  it('leaves out a transfer that a split parts from a result, also one that another event writes', () => {
    const { unplanned } = planBook([
      ...DEFINITIONS,
      ...['1', '2'].map((id) => lot(`ISS-${id}`, `S-${id}`, '2024-01-15')),
      stockTransfer({ id: 'T-1', security_id: 'S-1', resulting_security_ids: ['S-SHARED'], date: '2024-03-01' }),
      stockTransfer({
        id: 'T-2',
        security_id: 'S-2',
        quantity: '1200',
        resulting_security_ids: ['S-SHARED'],
        date: '2024-07-01',
      }),
      lot('ISS-SHARED', 'S-SHARED', '2024-07-01', '1800'),
      stockClassSplit('SPLIT', 'CLS-A', '2024-06-01'),
    ]);
    expect(unplanned.map(({ objectId, reason }) => [objectId, reason])).toEqual([
      ['T-1', expect.stringContaining('The split of 2024-06-01 lies between')],
      ['T-2', 'It needs T-1, which is left out'],
      ['ISS-SHARED', 'It needs T-1, which is left out'],
    ]);
  });

  it('leaves out a transfer that results in its own source, and events that need each other', () => {
    const { unplanned } = planBook([
      ...DEFINITIONS,
      lot('ISS-1', 'S-1', '2024-01-15'),
      stockTransfer({ id: 'T-1', security_id: 'S-1', resulting_security_ids: ['S-1'] }),
      stockTransfer({ id: 'T-2', security_id: 'S-2', resulting_security_ids: ['S-3'] }),
      stockTransfer({ id: 'T-3', security_id: 'S-3', resulting_security_ids: ['S-2'] }),
      ...['2', '3'].map((id) => lot(`ISS-${id}`, `S-${id}`, '2024-03-01')),
    ]);
    expect(unplanned.map(({ objectId, reason }) => [objectId, reason])).toEqual([
      ['T-1', 'It ends security S-1, so it cannot result in it'],
      ...['T-2', 'T-3', 'ISS-2', 'ISS-3'].map((id) => [id, 'It needs a record that needs it in turn']),
    ]);
  });

  it('plans thousands of transfers into one lot', () => {
    const count = 5000;
    const source: unknown[] = [...DEFINITIONS, lot('ISS-N', 'S-N', '2024-03-01')];
    for (let place = 0; place < count; place += 1) {
      source.push(
        lot(`ISS-${place}`, `S-${place}`, '2024-01-01'),
        stockTransfer({ id: `T-${place}`, security_id: `S-${place}`, resulting_security_ids: ['S-N'] })
      );
    }
    const updates = shapes(source);
    expect(updates[updates.length - 1]).toHaveLength(count);
  });

  it('leaves out a transfer or a consolidation whose result the source has no issuance of', () => {
    const { updates, unplanned } = planBook([
      ...DEFINITIONS,
      ...['1', '2'].map((id) => lot(`ISS-${id}`, `S-${id}`, '2024-01-15')),
      stockTransfer({ id: 'T-1', security_id: 'S-1', resulting_security_ids: ['S-GONE'] }),
      reissuance('R-2', 'S-2', ['S-GONE']),
    ]);
    expect(unplanned.map(({ objectId, reason }) => [objectId, reason])).toEqual([
      ['T-1', 'The source has no stock issuance of its resulting security S-GONE'],
    ]);
    expect(updates.flat().map(shape)).toContain('R-2');
  });

  it('writes a reissuance on the other side of a split from its lot, which states no quantity', () => {
    const { updates, unplanned } = planBook([
      ...DEFINITIONS,
      lot('ISS-1', 'S-1', '2024-01-15'),
      reissuance('R-1', 'S-1', ['S-2'], '2024-05-31'),
      lot('ISS-2', 'S-2', '2024-06-02'),
      stockClassSplit('SPLIT', 'CLS-A', '2024-06-01'),
    ]);
    expect(unplanned).toEqual([]);
    // The lot reflects the split when it is written
    expect(updates.flat().map(shape).slice(-2)).toEqual(['SPLIT', 'R-1(ISS-2)']);
  });

  it('orders a long chain of transfers', () => {
    const count = 3000;
    const source: unknown[] = [...DEFINITIONS, lot('ISS-0', 'S-0', '2024-01-01')];
    for (let place = count; place > 0; place -= 1) {
      source.push(
        lot(`ISS-${place}`, `S-${place}`, '2024-01-01'),
        stockTransfer({
          id: `T-${place}`,
          date: '2024-01-01',
          security_id: `S-${place - 1}`,
          resulting_security_ids: [`S-${place}`],
        })
      );
    }
    const written = shapes(source).flat();
    expect(written).toHaveLength(count + 4);
    expect(written.slice(-2)).toEqual([`T-${count - 1}(ISS-${count - 1})`, `T-${count}(ISS-${count})`]);
  });
});
