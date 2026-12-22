import { OcpValidationError, type OcfFinancing } from '../../../src';
import { resolveUpdateInputs } from '../../../src/register/inputs';
import { createIntegrationTestSuite } from '../setup';
import {
  anchorOf,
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

  test('leaves missing issuance reference rejection to the ledger', async () => {
    const ctx = getContext();
    const book = await setupTestBook(ctx);
    const stock = await setupStockSecurity(book);

    const financing: OcfFinancing = {
      object_type: 'FINANCING',
      id: generateTestId('invalid-financing'),
      name: 'Invalid round',
      issuance_ids: [generateTestId('missing-issuance')],
      date: generateDateString(),
    };

    // The SDK refuses the write before it is submitted, with the ledger's message
    await expect(applyOperations(book, [{ kind: 'record', type: 'financing', data: financing }])).rejects.toThrow(
      OcpValidationError
    );

    // Bypassing the preflight (inputs taken from a valid financing of the same ID) reaches the ledger, which refuses it
    const valid = { ...financing, issuance_ids: [stock.stockIssuanceId] };
    const { inputs } = resolveUpdateInputs(book.index, [{ kind: 'record', type: 'financing', data: valid }]);
    const built = ctx.ocp.OpenCapTable.capTable
      .update({ ...anchorOf(book), inputs })
      .create('financing', financing)
      .build();

    await expect(
      ctx.ocp.ledger.submitAndWaitForTransaction({
        commands: [built.command],
        actAs: built.actAs,
        disclosedContracts: built.disclosedContracts,
      })
    ).rejects.toThrow(`Financing issuance not found: ${financing.issuance_ids[0]}`);
  });
});
