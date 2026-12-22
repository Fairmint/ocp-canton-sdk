/**
 * Integration tests for batch operations.
 *
 * These tests verify that multiple operations are submitted atomically through `CapTable_Update`, with commands the
 * caller submits, and that a change of several updates runs as one ledger batch, during which no other write runs.
 *
 * Run with:
 *
 * ```bash
 * npm run test:integration
 * ```
 */

import { validateOcfObject } from '../../utils/ocfSchemaValidator';
import { createIntegrationTestSuite } from '../setup';
import {
  anchorOf,
  applyOperations,
  createTestStakeholderData,
  createTestStockLegendTemplateData,
  generateTestId,
  readTestBook,
  recordsById,
  setupTestBook,
  submitToBook,
  updateBook,
} from '../utils';

createIntegrationTestSuite('Batch operations', (getContext) => {
  /**
   * Test: Create multiple stakeholders in a single transaction, submitting the built command ourselves.
   *
   * The builder produces the `CapTable_Update` command with its inputs resolved from the key index; the transfer agent
   * is the only controller, so it needs no disclosed contracts.
   */
  test('creates multiple stakeholders in single batch transaction', async () => {
    const ctx = getContext();

    const book = await setupTestBook(ctx, {
      id: generateTestId('batch-issuer'),
      legal_name: 'Batch Test Corp',
    });

    const stakeholder1 = createTestStakeholderData({
      id: generateTestId('batch-sh-1'),
      name: { legal_name: 'Batch Stakeholder 1' },
    });
    const stakeholder2 = createTestStakeholderData({
      id: generateTestId('batch-sh-2'),
      name: { legal_name: 'Batch Stakeholder 2' },
      stakeholder_type: 'INSTITUTION',
    });

    const cmd = ctx.ocp.OpenCapTable.capTable
      .update({
        ...anchorOf(book),
        index: await readTestBook(book),
      })
      .create('stakeholder', stakeholder1)
      .create('stakeholder', stakeholder2)
      .build();
    expect(cmd.actAs).toEqual([ctx.transferAgentParty]);

    // Submit the command via the ledger client
    const result = await ctx.ocp.ledger.submitAndWaitForTransaction({
      commands: [cmd.command],
      actAs: cmd.actAs,
      disclosedContracts: cmd.disclosedContracts,
    });

    // Verify both stakeholders were created, by the choice's result
    const created = recordsById(ctx.ocp.OpenCapTable.capTable.readUpdateResult(result));
    expect([...created.keys()].sort()).toEqual([stakeholder1.id, stakeholder2.id].sort());

    const stakeholderOcf = await ctx.ocp.OpenCapTable.stakeholder.get({
      contractId: created.get(stakeholder1.id)?.contractId ?? '',
      readAs: [ctx.transferAgentParty],
    });
    expect(stakeholderOcf.data.name.legal_name).toBe('Batch Stakeholder 1');
    await validateOcfObject(stakeholderOcf.data as unknown as Record<string, unknown>);
  });

  /**
   * Test: Create stakeholder followed by legend template in sequence.
   *
   * This test verifies that related entities can be created in sequence, with each subsequent write made on the book
   * the previous one left.
   */
  test('creates stakeholder followed by legend template in sequence', async () => {
    const ctx = getContext();

    const book = await setupTestBook(ctx, {
      id: generateTestId('batch-seq-issuer'),
      legal_name: 'Batch Sequence Corp',
    });

    const stakeholderData = createTestStakeholderData({
      id: generateTestId('batch-stakeholder'),
      name: { legal_name: 'Batch Stakeholder' },
    });
    const stakeholderCreated = await applyOperations(book, [
      { kind: 'record', type: 'stakeholder', data: stakeholderData },
    ]);

    const legendData = createTestStockLegendTemplateData({
      id: generateTestId('batch-legend'),
      name: 'Batch Legend Template',
    });
    const legendCreated = await applyOperations(book, [
      { kind: 'record', type: 'stockLegendTemplate', data: legendData },
    ]);

    // Verify both entities
    const stakeholderOcf = await ctx.ocp.OpenCapTable.stakeholder.get({
      contractId: stakeholderCreated.get(stakeholderData.id)?.contractId ?? '',
      readAs: [ctx.transferAgentParty],
    });
    expect(stakeholderOcf.data.name.legal_name).toBe('Batch Stakeholder');
    await validateOcfObject(stakeholderOcf.data as unknown as Record<string, unknown>);

    const legendOcf = await ctx.ocp.OpenCapTable.stockLegendTemplate.get({
      contractId: legendCreated.get(legendData.id)?.contractId ?? '',
      readAs: [ctx.transferAgentParty],
    });
    expect(legendOcf.data.name).toBe('Batch Legend Template');
    await validateOcfObject(legendOcf.data as unknown as Record<string, unknown>);
  });

  /**
   * Test: Sequential operations maintain state correctly.
   *
   * This test verifies that a chain of operations maintains proper state, with each step building on the previous one's
   * results.
   */
  test('sequential operations maintain cap table state across transactions', async () => {
    const ctx = getContext();

    const book = await setupTestBook(ctx, {
      id: generateTestId('seq-state-issuer'),
      legal_name: 'Sequential State Corp',
    });

    const stakeholders = [
      createTestStakeholderData({
        id: generateTestId('seq-sh-1'),
        name: { legal_name: 'First Stakeholder' },
        stakeholder_type: 'INDIVIDUAL',
      }),
      createTestStakeholderData({
        id: generateTestId('seq-sh-2'),
        name: { legal_name: 'Second Stakeholder' },
        stakeholder_type: 'INSTITUTION',
      }),
      createTestStakeholderData({
        id: generateTestId('seq-sh-3'),
        name: { legal_name: 'Third Stakeholder' },
        stakeholder_type: 'INDIVIDUAL',
        current_relationships: ['ADVISOR'],
      }),
    ];
    for (const stakeholder of stakeholders) {
      await applyOperations(book, [{ kind: 'record', type: 'stakeholder', data: stakeholder }]);
    }

    // Verify all three stakeholders exist and are readable, and valid OCF
    const index = await readTestBook(book);
    for (const stakeholder of stakeholders) {
      const record = index.record('stakeholder', stakeholder.id);
      expect(record).not.toBeNull();
      const ocf = await ctx.ocp.OpenCapTable.stakeholder.get({
        contractId: record?.contractId ?? '',
        readAs: [ctx.transferAgentParty],
      });
      expect(ocf.data.name.legal_name).toBe(stakeholder.name.legal_name);
      await validateOcfObject(ocf.data as unknown as Record<string, unknown>);
    }
  });

  /** Test: A change too large for one transaction runs as one batch: only updates that name it run while it is open. */
  test('runs several updates as one batch', async () => {
    const ctx = getContext();
    const { capTable } = ctx.ocp.OpenCapTable;
    const book = await setupTestBook(ctx);
    const [batchId, otherBatchId] = [generateTestId('batch'), generateTestId('other-batch')];
    const stakeholder = () => ({ kind: 'record', type: 'stakeholder', data: createTestStakeholderData() }) as const;

    await submitToBook(book, capTable.buildBeginBatch({ ...anchorOf(book), batchId }));
    expect(book.index.anchor).toMatchObject({ status: 'BATCHING', batchId });
    await updateBook(book, [stakeholder()], batchId);
    await updateBook(book, [stakeholder(), stakeholder()], batchId);

    // An update outside the batch, or in another one, is refused while it is open
    await expect(updateBook(book, [stakeholder()])).rejects.toThrow(/batch/i);
    await expect(updateBook(book, [stakeholder()], otherBatchId)).rejects.toThrow(/batch/i);

    await submitToBook(book, capTable.buildEndBatch({ ...anchorOf(book), batchId }));
    const index = await readTestBook(book);
    expect(index.anchor).toMatchObject({ status: 'ACTIVE', batchId: null });
    // The issuer and the batch's three stakeholders
    expect(index.counts().records).toBe(4);
    await updateBook(book, [stakeholder()]);
  });

  /**
   * Test: Corrections, their command submitted directly.
   *
   * `CapTable_Update` edits and deletes records among the inputs it is given, which the key index resolves.
   */
  test('the builder edits and deletes in one transaction', async () => {
    const ctx = getContext();

    const book = await setupTestBook(ctx);
    const toEdit = createTestStakeholderData({
      id: generateTestId('restate-edit'),
      name: { legal_name: 'Before' },
    });
    const toDelete = createTestStakeholderData({ id: generateTestId('restate-delete') });
    await applyOperations(book, [
      { kind: 'record', type: 'stakeholder', data: toEdit },
      { kind: 'record', type: 'stakeholder', data: toDelete },
    ]);

    const built = ctx.ocp.OpenCapTable.capTable
      .update({
        ...anchorOf(book),
        index: await readTestBook(book),
      })
      .edit('stakeholder', { ...toEdit, name: { legal_name: 'After' } })
      .delete('stakeholder', toDelete.id)
      .build();
    const response = await ctx.ocp.ledger.submitAndWaitForTransaction({
      commands: [built.command],
      actAs: built.actAs,
      disclosedContracts: built.disclosedContracts,
    });
    const corrected = recordsById(ctx.ocp.OpenCapTable.capTable.readUpdateResult(response));

    // The edit's new contract is the only one created
    expect([...corrected.keys()]).toEqual([toEdit.id]);
    const edited = await ctx.ocp.OpenCapTable.stakeholder.get({
      contractId: corrected.get(toEdit.id)?.contractId ?? '',
      readAs: [ctx.transferAgentParty],
    });
    expect(edited.data.name.legal_name).toBe('After');
    expect((await readTestBook(book)).record('stakeholder', toDelete.id)).toBeNull();
  });
});
