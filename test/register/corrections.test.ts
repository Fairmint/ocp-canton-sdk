/** What a run of corrections must hold together, as the ledger checks it when the run ends. */

import { CapTableUpdate } from '../../src/functions/OpenCapTable/capTable/update';
import { findCorrectionProblems } from '../../src/register/corrections';
import { encodeFields } from '../../src/register/ids';
import type { OcfStockIssuance, OcfStockReissuance } from '../../src/types/native';
import type { StateRestatement, UpdateOperation } from '../../src/types/register';
import {
  baseBook,
  CONTEXT,
  stakeholder,
  stockClass,
  stockClassSplit,
  stockIssuance,
  stockState,
  stockTransfer,
  TestBook,
} from './bookFixtures';
import { split } from './registerFixtures';

/** Two holders, a class and its epoch, and the first lot, which something consumed. */
const consumedBook = (): TestBook =>
  new TestBook()
    .record('stakeholder', stakeholder('SH-A'))
    .record('stakeholder', stakeholder('SH-B'))
    .record('stockClass', stockClass('CLS-A'))
    .epoch('CLS-A')
    .record('stockIssuance', stockIssuance());

const issued = (letter: string, overrides: Partial<OcfStockIssuance> = {}): OcfStockIssuance =>
  stockIssuance({ id: `ISS-${letter}`, security_id: `S-${letter}`, date: '2024-03-01', ...overrides });

const lotOf = (letter: string, overrides: Parameters<typeof stockState>[0] = {}) =>
  stockState({ security_id: `S-${letter}`, origin_transaction_id: `ISS-${letter}`, ...overrides });

/** The first lot, transferred whole to a second. */
const transferred = (): TestBook =>
  consumedBook()
    .record('stockTransfer', stockTransfer())
    .record('stockIssuance', issued('B1'))
    .state(lotOf('B1'))
    .claim('written_output', 'S-B1');

const recreate = (overrides: Partial<StateRestatement> = {}): UpdateOperation => ({
  kind: 'setState',
  state: {
    security_id: 'S-A1',
    issue_date: '2024-01-01',
    last_event_date: '2024-01-01',
    origin_transaction_id: 'ISS-A1',
    quantity: '600',
    stakeholder_id: 'SH-A',
    stock_class_id: 'CLS-A',
    vesting: { kind: 'none' },
    snapshot: null,
    accelerated_since_snapshot: null,
    derived_ids: false,
    seq: 1,
    ...overrides,
  },
});
const drop = (type: 'stockTransfer' | 'stockReissuance' | 'stockIssuance', objectId: string): UpdateOperation => ({
  kind: 'delete',
  type,
  objectId,
});
const end = (securityId: string): UpdateOperation => ({ kind: 'endState', securityId });
const undo = [drop('stockTransfer', 'TR-1'), recreate(), end('S-B1'), drop('stockIssuance', 'ISS-B1')];

const kinds = (book: TestBook, operations: UpdateOperation[]): string[] =>
  findCorrectionProblems(book.index(), operations).map(
    ({ kind, operationIndex, securityId }) => `${operationIndex} ${kind} ${securityId}`
  );

describe('findCorrectionProblems', () => {
  it('finds nothing in an event that is undone whole, in any order', () => {
    expect(kinds(transferred(), undo)).toEqual([]);
    expect(kinds(transferred(), [...undo].reverse())).toEqual([]);
    // Or gone with its source
    expect(
      kinds(transferred(), [...undo.filter(({ kind }) => kind !== 'setState'), drop('stockIssuance', 'ISS-A1')])
    ).toEqual([]);
  });

  it('wants each lot a deleted event consumed back or gone, in the same run', () => {
    const [transfer, state, ...rest] = undo as [UpdateOperation, UpdateOperation, ...UpdateOperation[]];
    expect(kinds(transferred(), [transfer, ...rest])).toEqual(['0 source_left S-A1']);
    // An operation of another kind ends the run
    const other: UpdateOperation = { kind: 'record', type: 'stakeholder', data: stakeholder('SH-C') };
    expect(kinds(transferred(), [transfer, ...rest, other, state])).toEqual(['0 source_left S-A1']);
  });

  it('wants the lots a deleted event wrote gone, unless their shares are nowhere else', () => {
    const [transfer, state] = undo as [UpdateOperation, UpdateOperation];
    expect(kinds(transferred(), [transfer, state])).toEqual(['0 output_left S-B1']);
    // The source goes for good, and what it became stays as a lot of its own
    expect(kinds(transferred(), [transfer, drop('stockIssuance', 'ISS-A1')])).toEqual([]);
  });

  it('wants a chain of events collapsed from its start, one event an update', () => {
    const chain = (): TestBook =>
      consumedBook()
        .record('stockTransfer', stockTransfer())
        .record('stockIssuance', issued('B1'))
        .record(
          'stockTransfer',
          stockTransfer({ id: 'TR-2', security_id: 'S-B1', resulting_security_ids: ['S-C1'], date: '2024-04-01' })
        )
        .record('stockIssuance', issued('C1', { date: '2024-04-01' }))
        .state(lotOf('C1'));
    const both = [
      drop('stockTransfer', 'TR-1'),
      drop('stockIssuance', 'ISS-A1'),
      drop('stockTransfer', 'TR-2'),
      drop('stockIssuance', 'ISS-B1'),
    ];
    const [problem, ...others] = findCorrectionProblems(chain().index(), both);
    expect(others).toEqual([]);
    expect(problem).toMatchObject({ kind: 'output_left', operationIndex: 2, securityId: 'S-C1' });
    expect(problem?.message).toContain('collapse the chain of events from its start, one event an update');
    expect(kinds(chain(), both.slice(0, 2))).toEqual([]);
  });

  it('deletes a consumed lot’s issuance only with its consumer, and an outstanding one’s with its state', () => {
    expect(kinds(transferred(), [drop('stockIssuance', 'ISS-A1')])).toEqual(['0 consumer_left S-A1']);
    expect(kinds(transferred(), [drop('stockIssuance', 'ISS-B1')])).toEqual(['0 lot_left S-B1']);
  });

  it('keeps an event whose output the register wrote or put on hold', () => {
    const derivedId = `${CONTEXT.cap_table_id}:${'a'.repeat(64)}`;
    const settled = consumedBook()
      .record('stockTransfer', stockTransfer())
      .record('stockIssuance', issued('B1', { id: derivedId }));
    // Even with its source
    expect(kinds(settled, [drop('stockTransfer', 'TR-1'), drop('stockIssuance', 'ISS-A1')])).toEqual([
      '0 output_permanent S-B1',
    ]);
    const held = (): TestBook => transferred().claim('hold_history', 'S-B1');
    expect(kinds(held(), undo)).toEqual(['0 output_permanent S-B1', '3 issuance_permanent S-B1']);
    expect(kinds(held(), [drop('stockTransfer', 'TR-1'), drop('stockIssuance', 'ISS-A1')])).toEqual([]);
  });

  it('lets a lot that another event results in outlive the event that wrote it', () => {
    const reissuance = (id: string, source: string): OcfStockReissuance => ({
      object_type: 'TX_STOCK_REISSUANCE',
      id,
      date: '2024-03-01',
      security_id: source,
      resulting_security_ids: ['S-S1'],
    });
    const shared = (): TestBook =>
      consumedBook()
        .record('stockIssuance', issued('A2', { date: '2024-01-01' }))
        .record('stockReissuance', reissuance('RE-1', 'S-A1'))
        .record('stockReissuance', reissuance('RE-2', 'S-A2'))
        .record('stockIssuance', issued('S1', { quantity: '1200' }))
        .state(lotOf('S1', { quantity: '1200' }))
        .claim('unwritten_output', encodeFields(['TX_STOCK_REISSUANCE', 'RE-2', 'S-S1']));
    expect(kinds(shared(), [drop('stockReissuance', 'RE-1'), recreate()])).toEqual([]);
    // With both gone nothing holds it, and the one that only named it leaves it to the other
    const second = recreate({ security_id: 'S-A2', origin_transaction_id: 'ISS-A2' });
    expect(
      kinds(shared(), [drop('stockReissuance', 'RE-1'), recreate(), drop('stockReissuance', 'RE-2'), second])
    ).toEqual(['0 output_left S-S1']);
    expect(kinds(shared(), [drop('stockReissuance', 'RE-2'), second])).toEqual([]);

    // One that the update writes before the deletion holds it too, and one after it does not
    const written = consumedBook()
      .record('stockIssuance', issued('A2', { date: '2024-01-01' }))
      .record('stockReissuance', reissuance('RE-1', 'S-A1'))
      .record('stockIssuance', issued('S1'))
      .state(lotOf('A2'))
      .state(lotOf('S1'));
    const index = written.index();
    const named: UpdateOperation = {
      kind: 'stockReissuance',
      reissuance: reissuance('RE-2', 'S-A2'),
      resulting: [],
    };
    const undone = [drop('stockReissuance', 'RE-1'), recreate()];
    expect(findCorrectionProblems(index, [named, ...undone])).toEqual([]);
    expect(findCorrectionProblems(index, [...undone, named])).toMatchObject([{ kind: 'output_left' }]);
  });

  it('refuses a recreated state’s seq that its security used, as far as its holds tell', () => {
    const [transfer, , ...rest] = undo as [UpdateOperation, UpdateOperation, ...UpdateOperation[]];
    const withSeq = (seq: number): UpdateOperation[] => [transfer, recreate({ seq }), ...rest];
    expect(kinds(transferred(), withSeq(0))).toEqual(['1 seq_too_low S-A1']);
    const held = (): TestBook =>
      transferred()
        .claim('hold_history', 'S-A1')
        .claim('hold_history_end', encodeFields(['S-A1', '3', '2024-02-02']));
    const back = (seq: number, through: string | null): UpdateOperation[] => [
      transfer,
      recreate({ seq, hold_events_through: through }),
      ...rest,
    ];
    expect(kinds(held(), back(3, '2024-02-02'))).toEqual([]);
    expect(kinds(held(), back(4, '2024-02-02'))).toEqual(['1 hold_end_unknown S-A1']);
    expect(kinds(held(), back(3, null))).toEqual(['1 hold_end_unknown S-A1']);
  });

  it('refuses derived_ids false where a record shows an ID the register derived from the security', () => {
    const derivedId = `${CONTEXT.cap_table_id}:${'b'.repeat(64)}`;
    const book = (overrides: { transfer?: string; security?: string }): TestBook =>
      consumedBook()
        .record('stockTransfer', stockTransfer({ resulting_security_ids: [overrides.security ?? 'S-B1'] }))
        .record('stockIssuance', issued('B1', { security_id: overrides.security ?? 'S-B1' }))
        .record('stockAcceptance', {
          object_type: 'TX_STOCK_ACCEPTANCE',
          id: overrides.transfer ?? 'ACC-1',
          date: '2024-02-01',
          security_id: 'S-A1',
        });
    const correct = (securityId = 'S-B1', derived = false): UpdateOperation[] => [
      drop('stockTransfer', 'TR-1'),
      recreate({ derived_ids: derived }),
      end(securityId),
      drop('stockIssuance', 'ISS-B1'),
    ];
    expect(kinds(book({}), correct())).toEqual([]);
    expect(kinds(book({ security: derivedId }), correct(derivedId))).toEqual(['1 derived_ids_understated S-A1']);
    expect(kinds(book({ transfer: derivedId }), correct())).toEqual(['1 derived_ids_understated S-A1']);
    expect(kinds(book({ security: derivedId }), correct(derivedId, true))).toEqual([]);
  });

  describe('an event dated before what its lot has taken', () => {
    const cancellation: UpdateOperation = {
      kind: 'stockCancellation',
      cancellation: {
        object_type: 'TX_STOCK_CANCELLATION',
        id: 'CAN-1',
        date: '2024-05-01',
        security_id: 'S-A1',
        quantity: '600',
        reason_text: 'Entered late',
      },
    };
    const splitBook = (issueDate = '2024-01-01'): TestBook =>
      new TestBook()
        .record('stakeholder', stakeholder('SH-A'))
        .record('stockClass', stockClass('CLS-A'))
        .record('stockClassSplit', stockClassSplit('SPLIT', 'CLS-A', '2024-06-01'))
        .epoch('CLS-A', { splits: [split('SPLIT', '2024-06-01', '2', '1')] })
        .record('stockIssuance', stockIssuance({ date: issueDate }))
        .state(stockState({ issue_date: issueDate, last_event_date: '2024-07-01', quantity: '1200', split_epoch: 1 }));

    it('needs the state set back before the split first', () => {
      const [problem] = findCorrectionProblems(splitBook().index(), [cancellation]);
      expect(problem).toMatchObject({ kind: 'event_before_split', operationIndex: 0, securityId: 'S-A1' });
      expect(problem?.message).toContain('set its state back');
      const back = recreate({ last_event_date: '2024-05-01', seq: null });
      expect(kinds(splitBook(), [back, cancellation])).toEqual([]);
      const retraction: UpdateOperation = {
        kind: 'record',
        type: 'stockRetraction',
        data: {
          object_type: 'TX_STOCK_RETRACTION',
          id: 'RET-1',
          date: '2024-05-01',
          security_id: 'S-A1',
          reason_text: 'x',
        },
      };
      expect(kinds(splitBook(), [retraction])).toEqual([]);
    });

    it('cannot be written when the lot was issued on or after the split', () => {
      const [problem] = findCorrectionProblems(splitBook('2024-06-01').index(), [cancellation]);
      expect(problem?.message).toContain('correct one of the dates first');
    });

    it('cannot come before a hold event', () => {
      const book = (through: string): TestBook => baseBook({ hold_events_through: through });
      expect(kinds(book('2024-05-02'), [cancellation])).toEqual(['0 event_before_hold S-A1']);
      expect(kinds(book('2024-05-01'), [cancellation])).toEqual([]);
    });
  });

  it('warns of an acceleration left on a lot whose issuance goes', () => {
    const accelerated = (): TestBook =>
      baseBook().record('vestingAcceleration', {
        object_type: 'TX_VESTING_ACCELERATION',
        id: 'ACCEL-1',
        date: '2024-02-01',
        security_id: 'S-A1',
        quantity: '10',
        reason_text: 'Sale',
      });
    const gone = [end('S-A1'), drop('stockIssuance', 'ISS-A1')];
    expect(findCorrectionProblems(accelerated().index(), gone)).toMatchObject([
      { kind: 'acceleration_left', severity: 'warning', operationIndex: 1 },
    ]);
    const all: UpdateOperation[] = [...gone, { kind: 'delete', type: 'vestingAcceleration', objectId: 'ACCEL-1' }];
    expect(kinds(accelerated(), all)).toEqual([]);
  });

  it('makes the update refuse to build, naming what is wrong', () => {
    const update = new CapTableUpdate({
      capTableContractId: 'anchor',
      transferAgent: CONTEXT.transfer_agent,
      index: transferred().index(),
    }).delete('stockTransfer', 'TR-1');
    expect(() => update.build()).toThrow(/TX_STOCK_TRANSFER TR-1 consumed security S-A1.*wrote security S-B1/);
  });
});
