/**
 * The writer of one book.
 *
 * Each update runs in the same steps, under the book's lock: bring the key index current, check the book as the update
 * leaves it, resolve the inputs, submit as the transfer agent, and learn the outcome. The lock goes back only once the
 * outcome is known, because an update built on a book that another one is about to change would fail, or worse, be
 * planned on what is no longer true.
 *
 * A submission can fail without telling whether it committed. The writer never submits again: it reads the command's
 * completion. If none shows in time the command stays unresolved, the lock stays taken, and nothing more is written
 * until {@link RegisterWriter.reconcile} settles it.
 */

import type { LedgerJsonApiClient } from '@fairmint/canton-node-sdk';
import { createHash } from 'node:crypto';
import { OcpContractError, OcpErrorCodes, OcpNetworkError, OcpValidationError } from '../errors';
import {
  buildBeginBatchCommand,
  buildEndBatchCommand,
  readBeginBatchResult,
  readEndBatchResult,
} from '../functions/OpenCapTable/capTable/batch';
import { buildUpdateCommand, readUpdateResult } from '../functions/OpenCapTable/capTable/update';
import { submitObservedTransaction, type OcpObservabilityOptions } from '../observability';
import type { SubmitAndWaitForTransactionResponse } from '../types/common';
import type { BookWriteResult, CapTableCommand, UpdateOperation } from '../types/register';
import { contextKey } from './admissionRules';
import { checkUpdate, type CheckUpdateOptions } from './checks';
import { catchUp, findCompletion, readLedgerEnd, readTransactionById, type CommandCompletion } from './ledger';
import { InProcessLockProvider, type LockLease, type WriterLockProvider } from './locks';
import { registerEventFormat } from './reader';
import type { RegisterIndex } from './registerIndex';
import { findUpdateWarnings } from './warnings';

const DEFAULT_OUTCOME_TIMEOUT_MS = 120_000;
const DEFAULT_POLL_MS = 1_000;
const DEFAULT_LOCK_TIMEOUT_MS = 60_000;
const DEFAULT_PAGE_SIZE = 100;

/** The provider of writers given none, shared so that two writers of one book in this process take turns. */
const PROCESS_LOCKS = new InProcessLockProvider();

/** Errors canton-node-sdk raises before a request leaves the client: such a command never reached the ledger. */
const NOT_DISPATCHED_ERRORS: ReadonlySet<string> = new Set([
  'ConfigurationError',
  'AuthenticationError',
  'ValidationError',
]);

/** How to build a {@link RegisterWriter}. */
export interface RegisterWriterOptions extends OcpObservabilityOptions {
  ledger: LedgerJsonApiClient;
  /** The book's key index (`readRegister`). The writer keeps it current: give it to one writer only */
  index: RegisterIndex;
  /** Where the writer takes the book's lock (default: one provider for this process) */
  locks?: WriterLockProvider;
  /** How long a write waits for the lock (default 60,000 ms) */
  lockTimeoutMs?: number;
  /** How long, and how often, to look for the completion of a command whose outcome is unknown (default 2 min, 1 s) */
  outcome?: { timeoutMs?: number; pollMs?: number };
  /** The ledger user the client submits as, whose completions the writer reads (default: the client's) */
  userId?: string;
  /** The anchor's template ID (default: the bundled OpenCapTable-v36 template) */
  capTableTemplateId?: string;
  /** Updates or completions read per request (default 100) */
  pageSize?: number;
  /** The synchronizer's `maxRequestSize`, above which the writer warns of an update (default 10 MiB) */
  maxRequestSize?: number;
}

/** Options of an update. */
export interface WriteUpdateOptions {
  /** The open batch the update belongs to */
  batchId?: string;
  /**
   * What to check of the book as the update leaves it (`checkUpdate`), `false` for nothing. In a batch the book is
   * whole only at the end, so check the whole change before the batch begins and pass `false` for its updates
   */
  checks?: CheckUpdateOptions | false;
}

/** One write by a command of the caller's own. */
export interface WriterSubmission<T> {
  /** Build the command from the current index, under the lock; throw to refuse the write */
  build: (index: RegisterIndex) => CapTableCommand;
  /** Read the result from the committed transaction */
  decode: (response: SubmitAndWaitForTransactionResponse) => T;
}

/** A committed write. */
export interface RegisterCommitted<T> {
  commandId: string;
  updateId: string;
  offset: number;
  result: T;
}

/** A command that may or may not have committed. */
export interface UnresolvedCommand {
  commandId: string;
  choice: string;
  /** The ledger end before the submission: the completion, if there is one, comes after it */
  beginExclusive: number;
  /** Why the submission's own answer did not tell */
  causeMessage: string;
}

/** How an unresolved command was settled. */
export interface ReconcileResult {
  commandId: string;
  outcome: 'committed' | 'rejected';
  /** Whether the ledger's completion says so or the caller did */
  evidence: 'completion' | 'assumed';
  updateId: string | null;
  /** The ledger's reason for a rejection its completion shows */
  status: { code: number; message: string } | null;
}

/** What {@link RegisterWriter.session} writes through, under one lock from its first write to its last. */
export interface RegisterWriterSession {
  readonly index: RegisterIndex;
  /** One `CapTable_Update`, as {@link RegisterWriter.update} */
  update(
    operations: readonly UpdateOperation[],
    options?: WriteUpdateOptions
  ): Promise<RegisterCommitted<BookWriteResult>>;
  /** Begin a batch: until it ends, only updates that name it run. The result is the anchor's new contract ID */
  beginBatch(batchId: string): Promise<RegisterCommitted<string>>;
  /** End the batch, which makes its updates visible to readers together */
  endBatch(batchId: string): Promise<RegisterCommitted<string>>;
  /** One write by another command of the anchor, as {@link RegisterWriter.submit} */
  submit<T>(submission: WriterSubmission<T>): Promise<RegisterCommitted<T>>;
}

/**
 * The deterministic command ID of an anchor command. The same command on the same book has the same ID, so the ledger's
 * deduplication refuses a second submission of it.
 */
export function registerCommandId(index: RegisterIndex, command: CapTableCommand): string {
  const digest = createHash('sha256')
    .update(JSON.stringify([contextKey(index.context), command.actAs, command.command, command.disclosedContracts]))
    .digest('hex');
  return `ocp-${exerciseOf(command).choice}-${digest}`;
}

function exerciseOf(command: CapTableCommand): { choice: string; templateId: string } {
  const { command: inner } = command;
  if (!('ExerciseCommand' in inner)) {
    throw new OcpValidationError('command', 'The writer submits choices of the anchor only', {
      code: OcpErrorCodes.INVALID_FORMAT,
      expectedType: 'ExerciseCommand',
    });
  }
  const { choice, templateId } = inner.ExerciseCommand;
  return { choice, templateId };
}

/** Whether a failed submission may have committed: anything but a definite rejection or a request that was not sent. */
function mayHaveCommitted(error: unknown): boolean {
  if (error instanceof OcpValidationError) return false;
  if (error instanceof OcpContractError && error.classification === 'definite_rejection') return false;
  return !(error instanceof Error && NOT_DISPATCHED_ERRORS.has(error.name));
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function causeOf(error: unknown): { cause: Error } | Record<string, never> {
  return error instanceof Error ? { cause: error } : {};
}

function requirePositive(value: number | undefined, fallback: number, fieldPath: string): number {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value) || value <= 0) {
    throw new OcpValidationError(fieldPath, 'Must be a positive number', {
      code: OcpErrorCodes.INVALID_TYPE,
      receivedValue: value,
    });
  }
  return value;
}

async function sleep(ms: number): Promise<void> {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

interface PreparedCommand {
  command: CapTableCommand;
  commandId: string;
  choice: string;
  templateId: string;
  beginExclusive: number;
}

/**
 * Writes one book as its transfer agent.
 *
 * @example
 * ```typescript
 * const writer = ocp.OpenCapTable.register.writer({ index });
 * await writer.update([{ kind: 'record', type: 'stakeholder', data: stakeholder }]);
 * ```
 */
export class RegisterWriter {
  /** The book's key index, current as of the writer's last write or {@link refresh} */
  readonly index: RegisterIndex;

  private readonly options: RegisterWriterOptions;
  private readonly bookKey: string;
  private readonly transferAgent: string;
  private readonly userId: string;
  private readonly pageSize: number;
  private readonly pollMs: number;
  private readonly outcomeTimeoutMs: number;
  private readonly lockTimeoutMs: number;
  private pending: { command: UnresolvedCommand; lease: LockLease } | null = null;

  /** @throws OcpValidationError when no ledger user is known to read completions as, or a duration is not positive */
  constructor(options: RegisterWriterOptions) {
    const userId = options.userId ?? options.ledger.getUserId();
    if (typeof userId !== 'string' || userId === '') {
      throw new OcpValidationError(
        'userId',
        'The writer reads completions as the ledger user that submits: configure the userId of the client or pass one',
        { code: OcpErrorCodes.REQUIRED_FIELD_MISSING, receivedValue: userId }
      );
    }
    this.options = options;
    this.index = options.index;
    this.bookKey = contextKey(options.index.context);
    this.transferAgent = options.index.context.transfer_agent;
    this.userId = userId;
    this.pageSize = requirePositive(options.pageSize, DEFAULT_PAGE_SIZE, 'pageSize');
    this.pollMs = requirePositive(options.outcome?.pollMs, DEFAULT_POLL_MS, 'outcome.pollMs');
    this.outcomeTimeoutMs = requirePositive(
      options.outcome?.timeoutMs,
      DEFAULT_OUTCOME_TIMEOUT_MS,
      'outcome.timeoutMs'
    );
    this.lockTimeoutMs = requirePositive(options.lockTimeoutMs, DEFAULT_LOCK_TIMEOUT_MS, 'lockTimeoutMs');
  }

  /**
   * Bring the index current without writing. Returns the offset it is current at. An index older than what the
   * participant has pruned cannot follow: read the book again and give the new index to a new writer.
   */
  async refresh(signal?: AbortSignal): Promise<number> {
    return this.session(async () => Promise.resolve(this.index.offset), signal);
  }

  /**
   * Write one `CapTable_Update`: every operation or none. What to look at again in it (`findUpdateWarnings` and the
   * validator's warnings about what it writes) goes to the `logger`, and does not stop it.
   *
   * @throws OcpBookUpdateError when the update makes the book wrong; nothing is submitted
   * @throws OcpValidationError when the update cannot be built from the book
   * @throws OcpContractError `CHOICE_FAILED` when the ledger refuses it, `TIMEOUT` when the lock is not granted in time,
   * `OUTCOME_UNKNOWN` when no completion showed in time: call {@link reconcile} then
   */
  async update(
    operations: readonly UpdateOperation[],
    options: WriteUpdateOptions & { signal?: AbortSignal } = {}
  ): Promise<RegisterCommitted<BookWriteResult>> {
    const { signal, ...writeOptions } = options;
    return this.session(async (session) => session.update(operations, writeOptions), signal);
  }

  /** Write by another command of the anchor, such as a hold or a settlement. Refused and settled as {@link update} is. */
  async submit<T>(submission: WriterSubmission<T>, signal?: AbortSignal): Promise<RegisterCommitted<T>> {
    return this.session(async (session) => session.submit(submission), signal);
  }

  /**
   * Hold the lock for several writes, so that no other writer that uses the same locks comes between them. The index is
   * current when `procedure` starts.
   */
  async session<T>(procedure: (session: RegisterWriterSession) => Promise<T>, signal?: AbortSignal): Promise<T> {
    this.requireResolved();
    const lease = await (this.options.locks ?? PROCESS_LOCKS).acquire(this.bookKey, {
      timeoutMs: this.lockTimeoutMs,
      ...(signal !== undefined ? { signal } : {}),
    });
    let open = true;
    const submit = async <R>(submission: WriterSubmission<R>): Promise<RegisterCommitted<R>> => {
      if (!open) {
        throw new OcpValidationError('session', 'The session has ended and its lock is released', {
          code: OcpErrorCodes.INVALID_FORMAT,
          classification: 'writer_session_ended',
        });
      }
      return this.write(submission, lease);
    };
    try {
      this.requireResolved();
      await this.catchUp(await readLedgerEnd(this.options.ledger));
      return await procedure({
        index: this.index,
        submit,
        update: async (operations, options = {}) => submit(this.updateSubmission(operations, options)),
        beginBatch: async (batchId) =>
          submit({
            build: () => buildBeginBatchCommand({ ...this.anchorRef(), batchId }),
            decode: (response) => readBeginBatchResult(response),
          }),
        endBatch: async (batchId) =>
          submit({
            build: () => buildEndBatchCommand({ ...this.anchorRef(), batchId }),
            decode: (response) => readEndBatchResult(response),
          }),
      });
    } finally {
      open = false;
      if (this.pending?.lease !== lease) await lease.release();
    }
  }

  /** The command whose outcome is unknown, which keeps the book locked; `null` when there is none. */
  unresolved(): UnresolvedCommand | null {
    return this.pending === null ? null : { ...this.pending.command };
  }

  /**
   * Settle the unresolved command and release the lock: from its completion, or as the caller knows from elsewhere.
   *
   * @param assume - What became of the command, when its completion is gone. An `absent` command must be past the time
   * in which it could still commit
   * @throws OcpContractError `OUTCOME_UNKNOWN` when there is no completion and nothing is assumed
   */
  async reconcile(assume?: 'committed' | 'absent'): Promise<ReconcileResult> {
    const { pending } = this;
    if (pending === null) {
      throw new OcpValidationError('writer', 'The writer has no unresolved command', {
        code: OcpErrorCodes.INVALID_FORMAT,
      });
    }
    const { commandId, beginExclusive } = pending.command;
    const { completion } = await this.findCompletion(commandId, beginExclusive);
    if (completion === null && assume === undefined) throw this.outcomeUnknown(pending.command);
    const result: ReconcileResult =
      completion === null
        ? {
            commandId,
            outcome: assume === 'committed' ? 'committed' : 'rejected',
            evidence: 'assumed',
            updateId: null,
            status: null,
          }
        : {
            commandId,
            outcome: completion.status === null ? 'committed' : 'rejected',
            evidence: 'completion',
            updateId: completion.updateId,
            status: completion.status,
          };
    this.pending = null;
    await pending.lease.release();
    return result;
  }

  private updateSubmission(
    operations: readonly UpdateOperation[],
    options: WriteUpdateOptions
  ): WriterSubmission<BookWriteResult> {
    return {
      build: (index) => {
        const found = options.checks === false ? [] : checkUpdate(index, operations, options.checks);
        const command = buildUpdateCommand(
          { ...this.anchorRef(), index, ...(options.batchId !== undefined ? { batchId: options.batchId } : {}) },
          operations
        );
        for (const { rule, subject, message } of found) {
          this.warn(`The book after the update: ${message}`, { rule, subject });
        }
        this.warnOf(index, operations);
        return command;
      },
      decode: (response) => readUpdateResult(response),
    };
  }

  /** Log what to look at again in an update that is about to be submitted. It never stops the write. */
  private warnOf(index: RegisterIndex, operations: readonly UpdateOperation[]): void {
    if (this.options.logger === undefined) return;
    const { maxRequestSize } = this.options;
    try {
      const warnings = findUpdateWarnings(index, operations, maxRequestSize !== undefined ? { maxRequestSize } : {});
      for (const { kind, operationIndex, message } of warnings) this.warn(message, { kind, operationIndex });
    } catch (error) {
      this.warn('Looking for warnings about a register update failed', { errorMessage: messageOf(error) });
    }
  }

  private anchorRef(): { capTableContractId: string; capTableTemplateId?: string; transferAgent: string } {
    const { anchor, context } = this.index;
    if (anchor === null) {
      throw new OcpContractError(`Cap table ${context.cap_table_id} has no anchor`, {
        code: OcpErrorCodes.CONTRACT_NOT_FOUND,
        classification: 'register_anchor_not_found',
        context: { capTableId: context.cap_table_id },
      });
    }
    const { capTableTemplateId } = this.options;
    return {
      capTableContractId: anchor.contractId,
      ...(capTableTemplateId !== undefined ? { capTableTemplateId } : {}),
      transferAgent: this.transferAgent,
    };
  }

  /** One write under the session's lock, the index current. */
  private async write<T>(submission: WriterSubmission<T>, lease: LockLease): Promise<RegisterCommitted<T>> {
    this.requireResolved();
    const beginExclusive = await readLedgerEnd(this.options.ledger);
    await this.catchUp(beginExclusive);
    const command = submission.build(this.index);
    if (command.actAs.length !== 1 || command.actAs[0] !== this.transferAgent) {
      throw new OcpValidationError('command.actAs', 'The writer reads the completions of the transfer agent only', {
        code: OcpErrorCodes.INVALID_FORMAT,
        expectedType: `[${this.transferAgent}]`,
        receivedValue: command.actAs,
      });
    }
    const prepared: PreparedCommand = {
      command,
      commandId: registerCommandId(this.index, command),
      ...exerciseOf(command),
      beginExclusive,
    };
    const { transaction } = await this.submitPrepared(prepared, lease);
    try {
      await this.catchUp(transaction.offset);
    } catch (error) {
      // The write committed. The next one brings the index current before it builds anything
      this.warn('Bringing the register index current after a commit failed', { errorMessage: messageOf(error) });
    }
    return {
      commandId: prepared.commandId,
      updateId: transaction.updateId,
      offset: transaction.offset,
      result: submission.decode({ transaction }),
    };
  }

  private async submitPrepared(
    prepared: PreparedCommand,
    lease: LockLease
  ): Promise<SubmitAndWaitForTransactionResponse> {
    const { command, commandId, choice, templateId } = prepared;
    const { logger, metrics, defaultContext, ledger } = this.options;
    try {
      return await submitObservedTransaction(
        ledger,
        { commands: [command.command], actAs: command.actAs, disclosedContracts: command.disclosedContracts },
        {
          ...(logger !== undefined ? { logger } : {}),
          ...(metrics !== undefined ? { metrics } : {}),
          ...(defaultContext !== undefined ? { defaultContext } : {}),
          context: { commandId },
        },
        { operation: 'register.writer', templateId, choice }
      );
    } catch (error) {
      if (!mayHaveCommitted(error)) throw error;
      const completion = await this.awaitCompletion(prepared);
      if (completion === null) {
        const unresolved: UnresolvedCommand = {
          commandId,
          choice,
          beginExclusive: prepared.beginExclusive,
          causeMessage: messageOf(error),
        };
        this.pending = { command: unresolved, lease };
        throw this.outcomeUnknown(unresolved, error);
      }
      if (completion.status !== null) {
        throw new OcpContractError(`${choice} command ${commandId} was rejected: ${completion.status.message}`, {
          code: OcpErrorCodes.CHOICE_FAILED,
          choice,
          ...causeOf(error),
          retryable: false,
          classification: 'definite_rejection',
          context: { commandId, statusCode: completion.status.code },
        });
      }
      if (completion.updateId === null) throw this.resultUnread(prepared, completion, error);
      try {
        return await readTransactionById(ledger, completion.updateId, this.transferAgent);
      } catch (readError) {
        throw this.resultUnread(prepared, completion, readError);
      }
    }
  }

  /** Look for the command's completion until it shows or the outcome timeout passes; `null` when it does not. */
  private async awaitCompletion(prepared: PreparedCommand): Promise<CommandCompletion | null> {
    const deadline = Date.now() + this.outcomeTimeoutMs;
    let cursor = prepared.beginExclusive;
    for (;;) {
      try {
        const { completion, readUpTo } = await this.findCompletion(prepared.commandId, cursor);
        if (completion !== null) return completion;
        cursor = readUpTo;
      } catch (error) {
        this.warn('Reading the outcome of a register command failed; trying again', {
          commandId: prepared.commandId,
          errorMessage: messageOf(error),
        });
      }
      if (Date.now() >= deadline) return null;
      await sleep(this.pollMs);
    }
  }

  private async findCompletion(
    commandId: string,
    beginExclusive: number
  ): Promise<{ completion: CommandCompletion | null; readUpTo: number }> {
    return findCompletion(this.options.ledger, commandId, beginExclusive, {
      userId: this.userId,
      party: this.transferAgent,
      pageSize: this.pageSize,
      streamIdleTimeoutMs: this.pollMs,
    });
  }

  private async catchUp(endInclusive: number): Promise<void> {
    await catchUp(this.options.ledger, this.index, {
      eventFormat: registerEventFormat(this.transferAgent),
      endInclusive,
      pageSize: this.pageSize,
    });
  }

  private requireResolved(): void {
    if (this.pending !== null) throw this.outcomeUnknown(this.pending.command);
  }

  private outcomeUnknown(command: UnresolvedCommand, cause?: unknown): OcpContractError {
    return new OcpContractError(
      `The outcome of ${command.choice} command ${command.commandId} is unknown (${command.causeMessage}): ` +
        'the book stays locked until reconcile() settles it',
      {
        code: OcpErrorCodes.OUTCOME_UNKNOWN,
        choice: command.choice,
        ...causeOf(cause),
        retryable: false,
        classification: 'unresolved_command',
        context: { commandId: command.commandId, beginExclusive: command.beginExclusive },
      }
    );
  }

  private resultUnread(prepared: PreparedCommand, completion: CommandCompletion, cause: unknown): OcpNetworkError {
    const { choice, commandId } = prepared;
    return new OcpNetworkError(`${choice} command ${commandId} committed, but its transaction could not be read`, {
      classification: 'committed_result_unread',
      ...causeOf(cause),
      context: { commandId, updateId: completion.updateId },
    });
  }

  private warn(message: string, context: Record<string, unknown>): void {
    try {
      this.options.logger?.warn(message, { capTableId: this.index.context.cap_table_id, ...context });
    } catch {
      // Observability hooks must not change ledger command outcomes.
    }
  }
}
