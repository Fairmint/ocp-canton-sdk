import type { OcfFinancing } from '../../../src';
import { checkUpdate } from '../../../src/register/checks';
import { createIntegrationTestSuite } from '../setup';
import {
  applyOperations,
  generateDateString,
  generateTestId,
  readTestBook,
  recordContractId,
  setupStockSecurity,
  setupTestBook,
} from '../utils';

createIntegrationTestSuite('Financing operations', (getContext) => {
  test('creates, reads, edits, and deletes a Financing that references an issuance', async () => {
    const ctx = getContext();
    const book = await setupTestBook(ctx);
    const stock = await setupStockSecurity(book);
    const { data: issuance } = await ctx.ocp.OpenCapTable.stockIssuance.get({
      contractId: stock.stockIssuanceContractId,
      readAs: [ctx.transferAgentParty],
    });
    const financing: OcfFinancing = {
      object_type: 'FINANCING',
      id: generateTestId('financing'),
      name: 'Series A',
      issuance_ids: [issuance.id],
      date: generateDateString(),
    };

    const created = await applyOperations(book, [{ kind: 'record', type: 'financing', data: financing }]);
    const financingContractId = created.get(financing.id)?.contractId ?? '';

    await expect(
      ctx.ocp.OpenCapTable.financing.get({ contractId: financingContractId, readAs: [ctx.transferAgentParty] })
    ).resolves.toMatchObject({ data: financing, contractId: financingContractId });

    // An edit recreates the record under the same ID
    const editedData = { ...financing, name: 'Series A Final Close' };
    const edited = await applyOperations(book, [{ kind: 'edit', type: 'financing', data: editedData }]);
    const editedContractId = edited.get(financing.id)?.contractId ?? '';
    expect(editedContractId).not.toBe(financingContractId);

    await expect(
      ctx.ocp.OpenCapTable.financing.get({ contractId: editedContractId, readAs: [ctx.transferAgentParty] })
    ).resolves.toMatchObject({ data: editedData, contractId: editedContractId });

    // The financing references the issuance, never the other way round: deleting it leaves the issuance
    await applyOperations(book, [{ kind: 'delete', type: 'financing', objectId: financing.id }]);
    const index = await readTestBook(book);
    expect(index.record('financing', financing.id)).toBeNull();
    expect(index.record('stockIssuance', issuance.id)?.contractId).toBe(
      recordContractId(book, 'stockIssuance', issuance.id)
    );
  });

  /** OCF does not say that a financing's issuances are in the book, so the contract stores it; the SDK's check does. */
  test('stores a missing issuance reference that the off-ledger check refuses', async () => {
    const ctx = getContext();
    const book = await setupTestBook(ctx);
    const financing: OcfFinancing = {
      object_type: 'FINANCING',
      id: generateTestId('invalid-financing'),
      name: 'Invalid round',
      issuance_ids: [generateTestId('missing-issuance')],
      date: generateDateString(),
    };
    const operation = { kind: 'record', type: 'financing', data: financing } as const;

    expect(() => checkUpdate(book.index, [operation])).toThrow(financing.issuance_ids[0]);

    await applyOperations(book, [operation]);
    expect((await readTestBook(book)).record('financing', financing.id)?.data).toEqual(financing);
  });
});
