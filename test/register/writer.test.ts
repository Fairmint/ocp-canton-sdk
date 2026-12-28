import { OcpBookUpdateError } from '../../src/register/checks';
import { InProcessLockProvider } from '../../src/register/locks';
import type { RegisterIndex } from '../../src/register/registerIndex';
import { RegisterWriter, type RegisterWriterOptions } from '../../src/register/writer';
import type { UpdateOperation } from '../../src/types/register';
import { ANCHOR, anchorExercise, EMPTY_BOOK_RESULT } from '../capTable/capTableFixtures';
import { baseBook, stakeholder, stockIssuance } from './bookFixtures';
import { deferred, FakeLedger, settle, type LedgerEffects } from './fakeLedger';
import { anchorEvent, CONTEXT, damlData, recordEvent } from './registerLedgerFixtures';

const NEW_HOLDER: UpdateOperation = { kind: 'create', type: 'stakeholder', data: stakeholder('SH-C') };

function anchoredBook(): RegisterIndex {
  const index = baseBook().index();
  index.add({
    kind: 'anchor',
    context: CONTEXT,
    contract: { contractId: ANCHOR, templateId: 'anchor-template', createdOffset: 1, status: 'ACTIVE', batchId: null },
  });
  return index;
}

function writerOf(ledger: FakeLedger, options: Partial<RegisterWriterOptions> = {}): RegisterWriter {
  return new RegisterWriter({
    ledger: ledger.asClient(),
    index: anchoredBook(),
    locks: new InProcessLockProvider(),
    outcome: { timeoutMs: 20, pollMs: 2 },
    ...options,
  });
}

function updateEffects(id: string): LedgerEffects {
  const exercised = anchorExercise('CapTable_Update', {
    ...EMPTY_BOOK_RESULT,
    records: [
      [
        { object_type: 'OcfObjectTypeStakeholder', object_id: id },
        { tag: 'OcfRecordCidStakeholder', value: `cid-${id}` },
      ],
    ],
  }).ExercisedEvent as Record<string, unknown>;
  return {
    created: [recordEvent(`cid-${id}`, 'stakeholder', damlData('stakeholder', { ...stakeholder(id) }))],
    exercised: [exercised],
  };
}

describe('RegisterWriter', () => {
  it('writes an update as the transfer agent and leaves the index current', async () => {
    const ledger = new FakeLedger().next({ outcome: 'commit', effects: updateEffects('SH-C') });
    const writer = writerOf(ledger);

    const committed = await writer.update([NEW_HOLDER]);

    expect(committed.result.records).toEqual([{ entityType: 'stakeholder', objectId: 'SH-C', contractId: 'cid-SH-C' }]);
    expect(ledger.submitted).toHaveLength(1);
    expect(ledger.submitted[0]?.actAs).toEqual([CONTEXT.transfer_agent]);
    expect(ledger.submitted[0]?.commandId).toBe(committed.commandId);
    expect(writer.index.offset).toBe(committed.offset);
    expect(writer.index.record('stakeholder', 'SH-C')?.contractId).toBe('cid-SH-C');
  });

  it('builds on the book as another writer left it', async () => {
    const ledger = new FakeLedger();
    const writer = writerOf(ledger);
    ledger.commit(updateEffects('SH-C'));

    await expect(writer.update([NEW_HOLDER])).rejects.toThrow('SH-C');
    expect(ledger.submitted).toEqual([]);
    expect(writer.index.record('stakeholder', 'SH-C')).not.toBeNull();
  });

  it('refuses an update that makes the book wrong before it submits, unless told not to check', async () => {
    const ledger = new FakeLedger().next({
      outcome: 'commit',
      effects: { exercised: [anchorExercise('CapTable_Update', EMPTY_BOOK_RESULT).ExercisedEvent as never] },
    });
    const writer = writerOf(ledger);
    const wrong: UpdateOperation = {
      kind: 'create',
      type: 'stockIssuance',
      data: stockIssuance({
        id: 'ISS-N',
        security_id: 'S-N',
        quantity: '10',
        share_numbers_issued: [{ starting_share_number: '1', ending_share_number: '9' }],
      }),
    };

    await expect(writer.update([wrong])).rejects.toThrow(OcpBookUpdateError);
    expect(ledger.submitted).toEqual([]);
    await writer.update([wrong], { checks: false });
    expect(ledger.submitted).toHaveLength(1);
  });

  it('logs what to look at again in an update, and writes it', async () => {
    const ledger = new FakeLedger().next({ outcome: 'commit', effects: updateEffects('SH-C') });
    const warn = jest.fn();
    const logger = { debug: jest.fn(), info: jest.fn(), warn, error: jest.fn() };
    const writer = writerOf(ledger, { logger, maxRequestSize: 1_000 });

    await writer.update([NEW_HOLDER]);

    expect(ledger.submitted).toHaveLength(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('above the request size of 1000'),
      expect.objectContaining({ kind: 'request_size', operationIndex: null, capTableId: CONTEXT.cap_table_id })
    );
  });

  it('runs the writes of one book one after another', async () => {
    const gate = deferred();
    const ledger = new FakeLedger().next(
      { outcome: 'commit', effects: updateEffects('SH-C'), gate: gate.promise },
      { outcome: 'commit', effects: updateEffects('SH-D') }
    );
    const locks = new InProcessLockProvider();
    const first = writerOf(ledger, { locks }).update([NEW_HOLDER]);
    const second = writerOf(ledger, { locks }).update([
      { kind: 'create', type: 'stakeholder', data: stakeholder('SH-D') },
    ]);
    await settle();
    expect(ledger.submitted).toHaveLength(1);
    gate.resolve();
    await Promise.all([first, second]);
    expect(ledger.maxInFlight).toBe(1);
  });

  it('holds the lock and names the batch for all writes of a session', async () => {
    const batching = anchorEvent('anchor-batching', CONTEXT, {
      status: { tag: 'CapTableStatusBatching', value: { batch_id: 'load' } },
    });
    const ledger = new FakeLedger().next(
      {
        outcome: 'commit',
        effects: {
          created: [batching],
          archived: [ANCHOR],
          exercised: [anchorExercise('CapTable_BeginBatch', 'anchor-batching').ExercisedEvent as never],
        },
      },
      { outcome: 'commit', effects: updateEffects('SH-C') }
    );
    const writer = writerOf(ledger);
    let kept: Parameters<Parameters<RegisterWriter['session']>[0]>[0] | undefined;
    await writer.session(async (session) => {
      kept = session;
      await session.beginBatch('load');
      await session.update([NEW_HOLDER], { batchId: 'load', checks: false });
    });

    expect(ledger.submitted[1]?.commands[0]).toMatchObject({
      ExerciseCommand: {
        contractId: 'anchor-batching',
        choice: 'CapTable_Update',
        choiceArgument: { batch_id: 'load' },
      },
    });
    await expect(kept?.update([NEW_HOLDER])).rejects.toThrow('The session has ended');
  });
});

describe('the outcome of a submission', () => {
  it('reads a committed update whose response was lost from its completion, and never submits it again', async () => {
    const ledger = new FakeLedger().next({ outcome: 'lose', effects: updateEffects('SH-C') });
    ledger.failCompletionReads = 1;
    const { result } = await writerOf(ledger).update([NEW_HOLDER]);
    expect(result.records).toHaveLength(1);
    expect(ledger.submitted).toHaveLength(1);
  });

  it('says that a committed update could not be read', async () => {
    const ledger = new FakeLedger().next({ outcome: 'lose', effects: updateEffects('SH-C') });
    ledger.failUpdateReads = 1;
    await expect(writerOf(ledger).update([NEW_HOLDER])).rejects.toMatchObject({
      classification: 'committed_result_unread',
    });
  });

  it.each([
    ['rejected', { outcome: 'reject' as const }],
    ['rejected, the response lost', { outcome: 'lose-rejected' as const }],
    ['never sent', { outcome: 'never-sent' as const }],
  ])('releases the lock after a command that was %s', async (_name, step) => {
    const ledger = new FakeLedger().next(step, { outcome: 'commit', effects: updateEffects('SH-C') });
    const writer = writerOf(ledger);
    await expect(writer.update([NEW_HOLDER])).rejects.toThrow();
    expect(writer.unresolved()).toBeNull();
    await expect(writer.update([NEW_HOLDER])).resolves.toBeDefined();
  });

  it('keeps the book locked while an outcome is unknown, until it is reconciled', async () => {
    const ledger = new FakeLedger().next({ outcome: 'unknown' }, { outcome: 'commit', effects: updateEffects('SH-D') });
    const locks = new InProcessLockProvider();
    const writer = writerOf(ledger, { locks });
    await expect(writer.update([NEW_HOLDER])).rejects.toMatchObject({
      code: 'OUTCOME_UNKNOWN',
      classification: 'unresolved_command',
    });
    const commandId = writer.unresolved()?.commandId ?? '';
    expect(commandId).toBe(ledger.submitted[0]?.commandId);
    await expect(writer.update([NEW_HOLDER])).rejects.toMatchObject({ code: 'OUTCOME_UNKNOWN' });
    await expect(writer.reconcile()).rejects.toMatchObject({ code: 'OUTCOME_UNKNOWN' });
    await expect(writerOf(ledger, { locks, lockTimeoutMs: 5 }).update([NEW_HOLDER])).rejects.toMatchObject({
      classification: 'writer_lock_timeout',
    });

    ledger.commit(updateEffects('SH-C'), commandId);
    await expect(writer.reconcile()).resolves.toMatchObject({ outcome: 'committed', evidence: 'completion' });
    expect(writer.unresolved()).toBeNull();
    await writer.update([{ kind: 'create', type: 'stakeholder', data: stakeholder('SH-D') }]);
    expect(writer.index.record('stakeholder', 'SH-C')).not.toBeNull();
  });

  it('takes the word of the caller when the completion is gone', async () => {
    const ledger = new FakeLedger().next({ outcome: 'unknown' });
    const writer = writerOf(ledger);
    await expect(writer.update([NEW_HOLDER])).rejects.toMatchObject({ code: 'OUTCOME_UNKNOWN' });
    await expect(writer.reconcile('absent')).resolves.toMatchObject({ outcome: 'rejected', evidence: 'assumed' });
    await expect(writer.reconcile()).rejects.toThrow('no unresolved command');
  });
});
