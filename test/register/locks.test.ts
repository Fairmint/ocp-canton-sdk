import { InProcessLockProvider } from '../../src/register/locks';
import { settle } from './fakeLedger';

describe('InProcessLockProvider', () => {
  it('serves the writers of a book in the order of arrival, and other books at once', async () => {
    const locks = new InProcessLockProvider();
    const first = await locks.acquire('book-1');
    const order: string[] = [];
    const waiting = ['second', 'third'].map(async (name) => {
      const lease = await locks.acquire('book-1');
      order.push(name);
      await settle(2);
      await lease.release();
    });
    await (await locks.acquire('book-2')).release();
    await settle(2);
    expect(order).toEqual([]);
    await first.release();
    await first.release();
    await Promise.all(waiting);
    expect(order).toEqual(['second', 'third']);
    await (await locks.acquire('book-1', { timeoutMs: 0 })).release();
  });

  it('stops waiting on a timeout or an abort without losing its place to nobody', async () => {
    const locks = new InProcessLockProvider();
    const held = await locks.acquire('book');
    const controller = new AbortController();
    const aborted = locks.acquire('book', { signal: controller.signal });
    const next = locks.acquire('book');
    await expect(locks.acquire('book', { timeoutMs: 1 })).rejects.toMatchObject({
      code: 'TIMEOUT',
      retryable: true,
      classification: 'writer_lock_timeout',
    });
    controller.abort();
    await expect(aborted).rejects.toMatchObject({ classification: 'writer_lock_aborted' });
    await expect(locks.acquire('book', { signal: controller.signal })).rejects.toMatchObject({
      classification: 'writer_lock_aborted',
    });
    await held.release();
    await (await next).release();
    await expect(locks.acquire('book', { timeoutMs: -1 })).rejects.toThrow('timeoutMs');
  });
});
