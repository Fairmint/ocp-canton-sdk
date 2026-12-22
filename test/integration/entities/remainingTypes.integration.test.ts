/** Creates stakeholder change events through the batch API. */

import { createIntegrationTestSuite } from '../setup';
import {
  createTestStakeholderData,
  createTestStakeholderStatusChangeData,
  generateTestId,
  requireCreatedEventBlob,
  setupTestIssuer,
} from '../utils';

createIntegrationTestSuite('Remaining OCF Types via Batch API', (getContext) => {
  test('creates stakeholder status change event', async () => {
    const ctx = getContext();

    const issuerSetup = await setupTestIssuer(ctx.ocp, {
      systemOperatorParty: ctx.systemOperatorParty,
      ocpFactoryContractId: ctx.ocpFactoryContractId,
      issuerParty: ctx.issuerParty,
    });

    const stakeholderId = generateTestId('stakeholder');
    const createStakeholderBatch = ctx.ocp.OpenCapTable.capTable.update({
      capTableContractId: issuerSetup.issuerContractId,
      capTableContractDetails: issuerSetup.capTableContractDetails,
      actAs: [ctx.issuerParty],
    });

    const stakeholderResult = await createStakeholderBatch
      .create('stakeholder', createTestStakeholderData({ id: stakeholderId }))
      .execute();

    expect(stakeholderResult.createdCids).toHaveLength(1);

    const capTableEvents = await ctx.ocp.ledger.getEventsByContractId({
      contractId: stakeholderResult.updatedCapTableCid,
    });
    if (!capTableEvents.created?.createdEvent) {
      throw new Error('Failed to get CapTable created event');
    }
    const newCapTableContractDetails = {
      templateId: capTableEvents.created.createdEvent.templateId,
      contractId: stakeholderResult.updatedCapTableCid,
      createdEventBlob: requireCreatedEventBlob(capTableEvents.created.createdEvent),
      synchronizerId: issuerSetup.capTableContractDetails.synchronizerId,
    };

    const statusChangeData = createTestStakeholderStatusChangeData({
      id: generateTestId('status-change'),
      stakeholder_id: stakeholderId,
      new_status: 'LEAVE_OF_ABSENCE',
      comments: ['Medical leave starting'],
    });

    const batch = ctx.ocp.OpenCapTable.capTable.update({
      capTableContractId: stakeholderResult.updatedCapTableCid,
      capTableContractDetails: newCapTableContractDetails,
      actAs: [ctx.issuerParty],
    });

    const result = await batch.create('stakeholderStatusChangeEvent', statusChangeData).execute();

    expect(result.createdCids).toHaveLength(1);
    expect(result.updatedCapTableCid).toBeTruthy();
  });
});
