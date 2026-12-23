/**
 * Integration tests of the register writer on OpenCapTable-v36.
 *
 * - A whole OCF book planned by `planBook`, written in one batch and compared with its source
 * - An update refused by the off-ledger check, and one the ledger refuses
 * - Two writers of one book, which take turns
 *
 * Run with:
 *
 * ```bash
 * npm run test:integration -- test/integration/register/writer
 * ```
 */

import { mapOcfObjectTypeToEntityType } from '../../../src/functions/OpenCapTable/capTable/entityTypes';
import { OcpBookUpdateError } from '../../../src/register/checks';
import { planBook } from '../../../src/register/plan';
import type { OcfObject } from '../../../src/types/output';
import { buildOcfManifest } from '../../../src/utils/cantonOcfExtractor';
import { buildCantonOcfDataMap, computeReplicationDiff } from '../../../src/utils/replicationHelpers';
import { validateOcfBook } from '../../../src/validation/book';
import { createIntegrationTestSuite } from '../setup';
import {
  createTestEquityCompensationIssuanceData,
  createTestStakeholderData,
  createTestStockClassData,
  createTestStockIssuanceData,
  createTestStockTransferData,
  createTestValuationData,
  createTestVestingStartData,
  createTestVestingTermsData,
  createTestWarrantIssuanceData,
  readTestBook,
  setupTestBook,
  updateBook,
} from '../utils';

/** A book in no order: a split between two issuances, a transfer after it, a grant exercised for stock, a warrant. */
function sourceBook(): OcfObject[] {
  const [holder, buyer] = [createTestStakeholderData(), createTestStakeholderData()];
  const stockClass = createTestStockClassData();
  const terms = createTestVestingTermsData();
  const ids = { stakeholder_id: holder.id, stock_class_id: stockClass.id };
  const lot = createTestStockIssuanceData({ ...ids, date: '2023-01-10', quantity: '1000' });
  const later = createTestStockIssuanceData({
    ...ids,
    date: '2023-06-01',
    quantity: '300',
    vesting_terms_id: terms.id,
  });
  const sold = createTestStockIssuanceData({ ...ids, stakeholder_id: buyer.id, date: '2023-07-01', quantity: '500' });
  const kept = createTestStockIssuanceData({ ...ids, date: '2023-07-01', quantity: '1500' });
  const grant = createTestEquityCompensationIssuanceData({ ...ids, date: '2023-02-01', quantity: '100' });
  const exercised = createTestStockIssuanceData({ ...ids, date: '2023-08-01', quantity: '40' });
  return [
    createTestValuationData({ stock_class_id: stockClass.id, effective_date: '2023-06-15' }),
    {
      object_type: 'TX_EQUITY_COMPENSATION_EXERCISE',
      id: `${grant.id}-exercise`,
      date: '2023-08-01',
      security_id: grant.security_id,
      quantity: '40',
      resulting_security_ids: [exercised.security_id],
    },
    exercised,
    kept,
    sold,
    createTestStockTransferData({
      security_id: lot.security_id,
      date: '2023-07-01',
      quantity: '500',
      resulting_security_ids: [sold.security_id],
      balance_security_id: kept.security_id,
    }),
    {
      object_type: 'TX_STOCK_CLASS_SPLIT',
      id: `${stockClass.id}-split`,
      date: '2023-06-01',
      stock_class_id: stockClass.id,
      split_ratio: { numerator: '2', denominator: '1' },
    },
    later,
    createTestVestingStartData({
      security_id: later.security_id,
      date: '2023-05-01',
      vesting_condition_id: 'vesting-start',
    }),
    lot,
    grant,
    createTestWarrantIssuanceData({ stakeholder_id: buyer.id, date: '2023-03-01' }),
    terms,
    stockClass,
    buyer,
    holder,
  ];
}

createIntegrationTestSuite('Register writer', (getContext) => {
  test('writes a planned book in one batch, equal to its source', async () => {
    const ctx = getContext();
    const book = await setupTestBook(ctx);
    const source = [...sourceBook(), book.issuerData];
    expect(validateOcfBook(source).violations.filter(({ severity }) => severity === 'error')).toEqual([]);
    const plan = planBook(source, { maxUpdateBytes: 2000 });
    expect(plan.unplanned).toEqual([]);
    expect(plan.issuer?.id).toBe(book.issuerData.id);
    expect(plan.updates.length).toBeGreaterThan(3);

    const writer = ctx.ocp.OpenCapTable.register.writer({ index: book.index, userId: ctx.userId });
    await writer.session(async (session) => {
      await session.beginBatch('initial-load');
      for (const operations of plan.updates) {
        await session.update(operations, { batchId: 'initial-load', checks: false });
      }
      await session.endBatch('initial-load');
    });

    const written = await readTestBook(book);
    expect(written.flags()).toEqual([]);
    expect(written.anchor?.status).toBe('ACTIVE');
    expect(writer.index.counts()).toEqual(written.counts());
    const diff = computeReplicationDiff(
      source.map((data) => ({ entityType: mapOcfObjectTypeToEntityType(data.object_type), data })),
      written.toRecordIndex(),
      { cantonOcfData: buildCantonOcfDataMap(buildOcfManifest(written)), reportDifferences: true }
    );
    expect(diff).toMatchObject({ creates: [], edits: [], deletes: [], conflicts: [], duplicates: [], total: 0 });
  });

  test('writes a transfer of a whole lot whose balance issuance is of no shares', async () => {
    const ctx = getContext();
    const book = await setupTestBook(ctx);
    const [holder, buyer] = [createTestStakeholderData(), createTestStakeholderData()];
    const stockClass = createTestStockClassData();
    const ids = { stakeholder_id: holder.id, stock_class_id: stockClass.id };
    const lot = createTestStockIssuanceData({ ...ids, date: '2023-01-10', quantity: '1000' });
    const sold = createTestStockIssuanceData({
      ...ids,
      stakeholder_id: buyer.id,
      date: '2023-07-01',
      quantity: '1000',
    });
    const nothing = createTestStockIssuanceData({ ...ids, date: '2023-07-01', quantity: '0' });
    const transfer = createTestStockTransferData({
      security_id: lot.security_id,
      date: '2023-07-01',
      quantity: '1000',
      resulting_security_ids: [sold.security_id],
      balance_security_id: nothing.security_id,
    });
    const plan = planBook([holder, buyer, stockClass, lot, sold, nothing, transfer]);
    expect(plan.unplanned).toEqual([]);
    for (const operations of plan.updates) await updateBook(book, operations);

    const written = await readTestBook(book);
    expect(written.flags()).toEqual([]);
    expect(written.record('stockTransfer', transfer.id)?.data).toMatchObject({
      balance_security_id: nothing.security_id,
    });
    expect(written.record('stockIssuance', nothing.id)?.data).toMatchObject({ quantity: '0' });
  });

  test('flags nothing on a lot recreated after acceptances were written on its ended state', async () => {
    const ctx = getContext();
    const book = await setupTestBook(ctx);
    const holder = createTestStakeholderData();
    const stockClass = createTestStockClassData();
    const lot = createTestStockIssuanceData({
      stakeholder_id: holder.id,
      stock_class_id: stockClass.id,
      date: '2023-01-03',
      quantity: '1000',
    });
    const cancellationId = `${lot.id}-cancellation`;
    await updateBook(book, [
      { kind: 'record', type: 'stakeholder', data: holder },
      { kind: 'record', type: 'stockClass', data: stockClass },
      { kind: 'record', type: 'stockIssuance', data: lot },
    ]);
    await updateBook(book, [
      {
        kind: 'stockCancellation',
        cancellation: {
          object_type: 'TX_STOCK_CANCELLATION',
          id: cancellationId,
          date: '2023-02-01',
          security_id: lot.security_id,
          quantity: '1000',
          reason_text: 'Written by mistake',
        },
      },
    ]);
    await updateBook(
      book,
      [1, 2, 3].map((place) => ({
        kind: 'record' as const,
        type: 'stockAcceptance' as const,
        data: {
          object_type: 'TX_STOCK_ACCEPTANCE' as const,
          id: `${lot.id}-acceptance-${place}`,
          date: '2023-01-05',
          security_id: lot.security_id,
        },
      }))
    );
    await updateBook(book, [
      { kind: 'delete', type: 'stockCancellation', objectId: cancellationId },
      {
        kind: 'setState',
        state: {
          security_id: lot.security_id,
          issue_date: lot.date,
          last_event_date: lot.date,
          origin_transaction_id: lot.id,
          quantity: '1000',
          stakeholder_id: holder.id,
          stock_class_id: stockClass.id,
          vesting: { kind: 'none' },
          snapshot: null,
          accelerated_since_snapshot: null,
          derived_ids: false,
          seq: 1,
        },
      },
    ]);

    const written = await readTestBook(book);
    expect(written.stateOf(lot.security_id)?.state.seq).toBe(1);
    expect(written.flags()).toEqual([]);
  });

  test('submits nothing the check refuses, and leaves the book writable after a refusal of the ledger', async () => {
    const ctx = getContext();
    const book = await setupTestBook(ctx);
    const writer = ctx.ocp.OpenCapTable.register.writer({ index: book.index, userId: ctx.userId });
    const stakeholder = createTestStakeholderData();
    await writer.update([{ kind: 'record', type: 'stakeholder', data: stakeholder }]);

    const orphan = createTestWarrantIssuanceData({ stakeholder_id: 'nobody' });
    const operation = { kind: 'record', type: 'warrantIssuance', data: orphan } as const;
    await expect(writer.update([operation])).rejects.toThrow(OcpBookUpdateError);

    // A batch that is not open is the ledger's to refuse
    const second = createTestStakeholderData();
    await expect(
      writer.update([{ kind: 'record', type: 'stakeholder', data: second }], { batchId: 'not-open' })
    ).rejects.toMatchObject({ classification: 'definite_rejection' });
    expect(writer.unresolved()).toBeNull();
    await writer.update([{ kind: 'record', type: 'stakeholder', data: second }]);
    expect((await readTestBook(book)).recordsOf('stakeholder')).toHaveLength(2);
  });

  test('makes two writers of one book take turns', async () => {
    const ctx = getContext();
    const book = await setupTestBook(ctx);
    const { register } = ctx.ocp.OpenCapTable;
    const writers = [
      register.writer({ index: book.index, userId: ctx.userId }),
      register.writer({ index: await readTestBook(book), userId: ctx.userId }),
    ];
    const stakeholders = [1, 2, 3, 4].map(() => createTestStakeholderData());
    await Promise.all(
      stakeholders.map(async (data, place) =>
        writers[place % 2]?.update([{ kind: 'record', type: 'stakeholder', data }])
      )
    );
    expect((await readTestBook(book)).recordsOf('stakeholder')).toHaveLength(4);
  });
});
