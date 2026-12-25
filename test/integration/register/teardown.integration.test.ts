/**
 * Integration tests of teardown, purge and close on OpenCapTable-v36: `CapTable_BeginTeardown` ends every write to a
 * book that was rebuilt as a new cap table, then `system_operator` may purge its contracts and close it.
 *
 * Run with:
 *
 * ```bash
 * npm run test:integration -- test/integration/register/teardown
 * ```
 */

import { MAX_CONTRACTS_PER_PURGE } from '../../../src/register/limits';
import type { PurgeTarget } from '../../../src/types/register';
import { createIntegrationTestSuite } from '../setup';
import {
  anchorOf,
  applyOperations,
  createTestStakeholderData,
  readTestBook,
  setupStockSecurity,
  setupTestBook,
  submitToBook,
} from '../utils';

createIntegrationTestSuite('Teardown, purge and close', (getContext) => {
  test('ends the writes of a book, archives its contracts and leaves its anchor closed', async () => {
    const ctx = getContext();
    const { capTable } = ctx.ocp.OpenCapTable;
    const book = await setupTestBook(ctx);
    await setupStockSecurity(book);

    const begun = capTable.readBeginTeardownResult(
      await submitToBook(book, capTable.buildBeginTeardown(anchorOf(book)))
    );
    expect(book.index.anchor).toMatchObject({ contractId: begun, status: 'TEARING_DOWN' });
    await expect(
      applyOperations(book, [{ kind: 'create', type: 'stakeholder', data: createTestStakeholderData() }])
    ).rejects.toThrow();

    const { index } = book;
    const targets: PurgeTarget[] = [
      ...[...index.records()].map(({ entityType, contractId }) => ({
        kind: 'record' as const,
        entityType,
        contractId,
      })),
      ...[...index.lots()].map(({ contractId }) => ({ kind: 'lot' as const, contractId })),
      ...[...index.classSplits()].map(({ contractId }) => ({ kind: 'classSplits' as const, contractId })),
      ...[...index.shards()].map(({ contractId }) => ({ kind: 'shard' as const, contractId })),
    ];
    const systemOperator = book.context.system_operator;
    for (let from = 0; from < targets.length; from += MAX_CONTRACTS_PER_PURGE) {
      await submitToBook(
        book,
        capTable.buildPurge({
          ...anchorOf(book),
          systemOperator,
          targets: targets.slice(from, from + MAX_CONTRACTS_PER_PURGE),
        })
      );
    }
    const closed = capTable.readCloseResult(
      await submitToBook(book, capTable.buildClose({ ...anchorOf(book), systemOperator }))
    );

    const left = await readTestBook(book);
    expect(left.anchor).toMatchObject({ contractId: closed, status: 'CLOSED' });
    expect(left.counts()).toEqual({ anchors: 1, records: 0, lots: 0, nonStock: 0, classSplits: 0, shards: 0 });
  });
});
