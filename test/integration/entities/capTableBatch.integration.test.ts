/** Atomic create, edit, and delete operations through the batch API. */

import { createIntegrationTestSuite } from '../setup';
import {
  createPrerequisiteEntities,
  createTestDocumentData,
  createTestStakeholderData,
  createTestStockClassData,
  createTestStockLegendTemplateData,
  createTestStockPlanData,
  createTestVestingTermsData,
  generateTestId,
  requireCreatedEventBlob,
  setupTestIssuer,
  setupTestStakeholder,
} from '../utils';

createIntegrationTestSuite('CapTableBatch operations', (getContext) => {
  test('creates multiple entities in a single batch transaction', async () => {
    const ctx = getContext();

    const issuerSetup = await setupTestIssuer(ctx.ocp, {
      systemOperatorParty: ctx.systemOperatorParty,
      ocpFactoryContractId: ctx.ocpFactoryContractId,
      issuerParty: ctx.issuerParty,
    });

    const stakeholder1Data = createTestStakeholderData({
      id: generateTestId('batch-stakeholder-1'),
    });
    const stakeholder2Data = createTestStakeholderData({
      id: generateTestId('batch-stakeholder-2'),
      stakeholder_type: 'INSTITUTION',
    });
    const documentData = createTestDocumentData({
      id: generateTestId('batch-document'),
    });

    const batch = ctx.ocp.OpenCapTable.capTable.update({
      capTableContractId: issuerSetup.issuerContractId,
      capTableContractDetails: issuerSetup.capTableContractDetails,
      actAs: [ctx.issuerParty],
    });

    const result = await batch
      .create('stakeholder', stakeholder1Data)
      .create('stakeholder', stakeholder2Data)
      .create('document', documentData)
      .execute();

    expect(result.createdCids).toHaveLength(3);
    expect(result.updatedCapTableCid).toBeTruthy();
  });

  test('edits an existing entity', async () => {
    const ctx = getContext();

    const issuerSetup = await setupTestIssuer(ctx.ocp, {
      systemOperatorParty: ctx.systemOperatorParty,
      ocpFactoryContractId: ctx.ocpFactoryContractId,
      issuerParty: ctx.issuerParty,
    });

    const stakeholderSetup = await setupTestStakeholder(ctx.ocp, {
      issuerContractId: issuerSetup.issuerContractId,
      issuerParty: ctx.issuerParty,
      capTableContractDetails: issuerSetup.capTableContractDetails,
      stakeholderData: {
        id: generateTestId('edit-stakeholder'),
        name: { legal_name: 'Original Name' },
        stakeholder_type: 'INDIVIDUAL',
      },
    });

    const updatedStakeholderData = {
      ...stakeholderSetup.stakeholderData,
      name: { legal_name: 'Updated Name' },
    };

    const batch = ctx.ocp.OpenCapTable.capTable.update({
      capTableContractId: stakeholderSetup.newCapTableContractId,
      capTableContractDetails: stakeholderSetup.newCapTableContractDetails,
      actAs: [ctx.issuerParty],
    });

    const result = await batch.edit('stakeholder', updatedStakeholderData).execute();

    expect(result.editedCids).toHaveLength(1);
  });

  test('deletes an entity', async () => {
    const ctx = getContext();

    const issuerSetup = await setupTestIssuer(ctx.ocp, {
      systemOperatorParty: ctx.systemOperatorParty,
      ocpFactoryContractId: ctx.ocpFactoryContractId,
      issuerParty: ctx.issuerParty,
    });

    const documentId = generateTestId('delete-document');

    const createBatch = ctx.ocp.OpenCapTable.capTable.update({
      capTableContractId: issuerSetup.issuerContractId,
      capTableContractDetails: issuerSetup.capTableContractDetails,
      actAs: [ctx.issuerParty],
    });

    const createResult = await createBatch.create('document', createTestDocumentData({ id: documentId })).execute();

    expect(createResult.createdCids).toHaveLength(1);
    const newCapTableContractId = createResult.updatedCapTableCid;

    const capTableEvents = await ctx.ocp.ledger.getEventsByContractId({
      contractId: newCapTableContractId,
    });
    if (!capTableEvents.created?.createdEvent) {
      throw new Error('Failed to get CapTable created event');
    }
    const newCapTableContractDetails = {
      templateId: capTableEvents.created.createdEvent.templateId,
      contractId: newCapTableContractId,
      createdEventBlob: requireCreatedEventBlob(capTableEvents.created.createdEvent),
      synchronizerId: issuerSetup.capTableContractDetails.synchronizerId,
    };

    const deleteBatch = ctx.ocp.OpenCapTable.capTable.update({
      capTableContractId: newCapTableContractId,
      capTableContractDetails: newCapTableContractDetails,
      actAs: [ctx.issuerParty],
    });

    // UpdateCapTableResult does not report deleted IDs: success means no error.
    await deleteBatch.delete('document', documentId).execute();
  });

  test('performs mixed operations (create + edit) atomically', async () => {
    const ctx = getContext();

    const issuerSetup = await setupTestIssuer(ctx.ocp, {
      systemOperatorParty: ctx.systemOperatorParty,
      ocpFactoryContractId: ctx.ocpFactoryContractId,
      issuerParty: ctx.issuerParty,
    });

    const existingStakeholderId = generateTestId('existing-stakeholder');

    const setupBatch = ctx.ocp.OpenCapTable.capTable.update({
      capTableContractId: issuerSetup.issuerContractId,
      capTableContractDetails: issuerSetup.capTableContractDetails,
      actAs: [ctx.issuerParty],
    });

    const setupResult = await setupBatch
      .create('stakeholder', createTestStakeholderData({ id: existingStakeholderId, name: { legal_name: 'Original' } }))
      .execute();

    const newCapTableContractId = setupResult.updatedCapTableCid;
    const capTableEvents2 = await ctx.ocp.ledger.getEventsByContractId({
      contractId: newCapTableContractId,
    });
    if (!capTableEvents2.created?.createdEvent) {
      throw new Error('Failed to get CapTable created event');
    }
    const newCapTableContractDetails = {
      templateId: capTableEvents2.created.createdEvent.templateId,
      contractId: newCapTableContractId,
      createdEventBlob: requireCreatedEventBlob(capTableEvents2.created.createdEvent),
      synchronizerId: issuerSetup.capTableContractDetails.synchronizerId,
    };

    const mixedBatch = ctx.ocp.OpenCapTable.capTable.update({
      capTableContractId: newCapTableContractId,
      capTableContractDetails: newCapTableContractDetails,
      actAs: [ctx.issuerParty],
    });

    const newLegendId = generateTestId('new-legend');
    const result = await mixedBatch
      .create('stockLegendTemplate', createTestStockLegendTemplateData({ id: newLegendId }))
      .edit('stakeholder', createTestStakeholderData({ id: existingStakeholderId, name: { legal_name: 'Updated' } }))
      .execute();

    expect(result.createdCids).toHaveLength(1);
    expect(result.editedCids).toHaveLength(1);
  });

  // DAML requires every stock_class_ids entry to resolve to an existing StockClass, so one is created first.
  test('creates stock plan entity', async () => {
    const ctx = getContext();

    const issuerSetup = await setupTestIssuer(ctx.ocp, {
      systemOperatorParty: ctx.systemOperatorParty,
      ocpFactoryContractId: ctx.ocpFactoryContractId,
      issuerParty: ctx.issuerParty,
    });

    const stockClassData = createTestStockClassData();
    const prerequisites = await createPrerequisiteEntities(
      ctx.ocp,
      {
        capTableContractId: issuerSetup.issuerContractId,
        capTableContractDetails: issuerSetup.capTableContractDetails,
        issuerParty: ctx.issuerParty,
      },
      (prereqBatch) => prereqBatch.create('stockClass', stockClassData)
    );

    const stockPlanData = createTestStockPlanData({
      id: generateTestId('stock-plan'),
      plan_name: '2024 Equity Incentive Plan',
      initial_shares_reserved: '5000000',
      stock_class_ids: [stockClassData.id],
      default_cancellation_behavior: 'RETURN_TO_POOL',
    });

    const batch = ctx.ocp.OpenCapTable.capTable.update({
      capTableContractId: prerequisites.capTableContractId,
      capTableContractDetails: prerequisites.capTableContractDetails,
      actAs: [ctx.issuerParty],
    });

    const result = await batch.create('stockPlan', stockPlanData).execute();

    expect(result.createdCids).toHaveLength(1);
    expect(result.updatedCapTableCid).toBeTruthy();
  });

  test('creates vesting terms entity', async () => {
    const ctx = getContext();

    const issuerSetup = await setupTestIssuer(ctx.ocp, {
      systemOperatorParty: ctx.systemOperatorParty,
      ocpFactoryContractId: ctx.ocpFactoryContractId,
      issuerParty: ctx.issuerParty,
    });

    const vestingTermsData = createTestVestingTermsData({
      id: generateTestId('vesting-terms'),
      name: 'Standard 4-Year Vesting',
    });

    const batch = ctx.ocp.OpenCapTable.capTable.update({
      capTableContractId: issuerSetup.issuerContractId,
      capTableContractDetails: issuerSetup.capTableContractDetails,
      actAs: [ctx.issuerParty],
    });

    const result = await batch.create('vestingTerms', vestingTermsData).execute();

    expect(result.createdCids).toHaveLength(1);
    expect(result.updatedCapTableCid).toBeTruthy();
  });

  test('throws error when executing empty batch', async () => {
    const ctx = getContext();

    const issuerSetup = await setupTestIssuer(ctx.ocp, {
      systemOperatorParty: ctx.systemOperatorParty,
      ocpFactoryContractId: ctx.ocpFactoryContractId,
      issuerParty: ctx.issuerParty,
    });

    const batch = ctx.ocp.OpenCapTable.capTable.update({
      capTableContractId: issuerSetup.issuerContractId,
      capTableContractDetails: issuerSetup.capTableContractDetails,
      actAs: [ctx.issuerParty],
    });

    await expect(batch.execute()).rejects.toThrow('Cannot build empty batch');
  });

  test('throws error when creating stakeholder without id', async () => {
    const ctx = getContext();

    const issuerSetup = await setupTestIssuer(ctx.ocp, {
      systemOperatorParty: ctx.systemOperatorParty,
      ocpFactoryContractId: ctx.ocpFactoryContractId,
      issuerParty: ctx.issuerParty,
    });

    const batch = ctx.ocp.OpenCapTable.capTable.update({
      capTableContractId: issuerSetup.issuerContractId,
      capTableContractDetails: issuerSetup.capTableContractDetails,
      actAs: [ctx.issuerParty],
    });

    const invalidStakeholderData = {
      id: '',
      name: { legal_name: 'Test' },
      stakeholder_type: 'INDIVIDUAL' as const,
      object_type: 'STAKEHOLDER' as const,
    };

    expect(() => batch.create('stakeholder', invalidStakeholderData)).toThrow("'stakeholder.id'");
  });

  test('handles batch with many entities', async () => {
    const ctx = getContext();

    const issuerSetup = await setupTestIssuer(ctx.ocp, {
      systemOperatorParty: ctx.systemOperatorParty,
      ocpFactoryContractId: ctx.ocpFactoryContractId,
      issuerParty: ctx.issuerParty,
    });

    const batch = ctx.ocp.OpenCapTable.capTable.update({
      capTableContractId: issuerSetup.issuerContractId,
      capTableContractDetails: issuerSetup.capTableContractDetails,
      actAs: [ctx.issuerParty],
    });

    for (let i = 0; i < 10; i++) {
      batch.create(
        'stakeholder',
        createTestStakeholderData({
          id: generateTestId(`batch-member-${i}`),
          name: { legal_name: `Batch Member ${i}` },
        })
      );
    }

    const result = await batch.execute();

    expect(result.createdCids).toHaveLength(10);
    expect(result.updatedCapTableCid).toBeTruthy();
  });
});
