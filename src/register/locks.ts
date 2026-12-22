/**
 * The lock one writer holds on a book while it reads the index, builds an update, submits it and learns its outcome.
 *
 * Every update of a book names the contracts it reads by contract ID, so two writers at work on one book make each
 * other's updates fail. v36 has no scopes that two writers could divide between them: an open batch closes the whole
 * book to other updates.
 */

import { OcpContractError, OcpErrorCodes, OcpValidationError } from '../errors';

/** How long to wait for a lock. */
export interface AcquireLockOptions {
  /** Stop waiting when this signal aborts */
  signal?: AbortSignal;
  /** Stop waiting after this many milliseconds (default: wait) */
  timeoutMs?: number;
}

/** A lock held on a book. */
export interface LockLease {
  /** Give the lock back; a second call does nothing */
  release(): Promise<void>;
}

/**
 * Where writers take their locks. {@link InProcessLockProvider} covers one process. Processes that write one book need
 * a provider that they share, such as a database's advisory locks.
 */
export interface WriterLockProvider {
  /**
   * Wait for the exclusive lock of a book.
   *
   * @throws OcpContractError `TIMEOUT` (retryable) when the lock is not granted in time or the signal aborts
   */
  acquire(bookKey: string, options?: AcquireLockOptions): Promise<LockLease>;
}

function waitError(bookKey: string, aborted: boolean, cause: unknown): OcpContractError {
  return new OcpContractError(`${aborted ? 'Stopped' : 'Timed out'} waiting for the writer lock of ${bookKey}`, {
    code: OcpErrorCodes.TIMEOUT,
    retryable: true,
    classification: aborted ? 'writer_lock_aborted' : 'writer_lock_timeout',
    ...(cause instanceof Error ? { cause } : {}),
    context: { bookKey },
  });
}

/** Serializes the writers of one process: one queue per book, served in the order of arrival. */
export class InProcessLockProvider implements WriterLockProvider {
  /** Who waits for each locked book; a book without an entry is free */
  private readonly queues = new Map<string, Array<() => void>>();

  async acquire(bookKey: string, options: AcquireLockOptions = {}): Promise<LockLease> {
    const { signal, timeoutMs } = options;
    if (timeoutMs !== undefined && (!Number.isFinite(timeoutMs) || timeoutMs < 0)) {
      throw new OcpValidationError('timeoutMs', 'Must be a non-negative number of milliseconds', {
        code: OcpErrorCodes.INVALID_TYPE,
        receivedValue: timeoutMs,
      });
    }
    if (signal?.aborted === true) throw waitError(bookKey, true, signal.reason);
    const queue = this.queues.get(bookKey);
    if (queue === undefined) this.queues.set(bookKey, []);
    else await this.wait(bookKey, queue, signal, timeoutMs);

    let released = false;
    return {
      release: async () => {
        if (!released) {
          released = true;
          const next = this.queues.get(bookKey)?.shift();
          if (next === undefined) this.queues.delete(bookKey);
          else next();
        }
        return Promise.resolve();
      },
    };
  }

  private async wait(
    bookKey: string,
    queue: Array<() => void>,
    signal: AbortSignal | undefined,
    timeoutMs: number | undefined
  ): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const settle = (): void => {
        if (timer !== undefined) clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
      };
      const granted = (): void => {
        settle();
        resolve();
      };
      const giveUp = (aborted: boolean, cause?: unknown): void => {
        settle();
        queue.splice(queue.indexOf(granted), 1);
        reject(waitError(bookKey, aborted, cause));
      };
      const onAbort = (): void => giveUp(true, signal?.reason);
      queue.push(granted);
      signal?.addEventListener('abort', onAbort, { once: true });
      if (timeoutMs !== undefined) timer = setTimeout(() => giveUp(false), timeoutMs);
    });
  }
}
