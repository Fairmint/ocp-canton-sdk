/** Creates valuations and vesting transactions through the batch API. */

import { requireFirst } from '../../../src/utils/requireDefined';
import { createIntegrationTestSuite } from '../setup';
import {
  createTestValuationData,
  createTestVestingAccelerationData,
  createTestVestingEventData,
  createTestVestingStartData,
  generateTestId,
  getCapTableDetails,
  requireCreatedEventBlob,
  setupStockSecurity,
  setupTestIssuer,
  TEST_VESTING_EVENT_CONDITION_ID,
  TEST_VESTING_START_CONDITION_ID,
} from '../utils';

function extractContractIdString(cid: { value: unknown }): string {
  if (typeof cid.value !== 'string') {
    throw new Error(`Expected contractId.value to be a string, got ${typeof cid.value}`);
  }
  return cid.value;
}

createIntegrationTestSuite('Valuation and Vesting types via batch API', (getContext) => {
  test('creates valuation entity via batch API', async () => {
    const ctx = getContext();

    const issuerSetup = await setupTestIssuer(ctx.ocp, {
      systemOperatorParty: ctx.systemOperatorParty,
      ocpFactoryContractId: ctx.ocpFactoryContractId,
      issuerParty: ctx.issuerParty,
    });

    const stockSecurity = await setupStockSecurity(ctx.ocp, {
      issuerContractId: issuerSetup.issuerContractId,
      issuerParty: ctx.issuerParty,
      capTableContractDetails: issuerSetup.capTableContractDetails,
    });
    const capTableContractDetails = await getCapTableDetails(
      ctx.ocp,
      stockSecurity.capTableContractId,
      issuerSetup.capTableContractDetails.synchronizerId
    );

    const valuationData = createTestValuationData({
      id: generateTestId('valuation'),
      stock_class_id: stockSecurity.stockClassId,
      price_per_share: { amount: '2.50', currency: 'USD' },
    });

    const batch = ctx.ocp.OpenCapTable.capTable.update({
      capTableContractId: stockSecurity.capTableContractId,
      capTableContractDetails,
      actAs: [ctx.issuerParty],
    });

    const result = await batch.create('valuation', valuationData).execute();

    expect(result.createdCids).toHaveLength(1);
    expect(result.updatedCapTableCid).toBeTruthy();

    const ocfResult = await ctx.ocp.OpenCapTable.valuation.get({
      contractId: extractContractIdString(requireFirst(result.createdCids, 'created valuation contract')),
    });
    expect(ocfResult.data.object_type).toBe('VALUATION');
    expect(ocfResult.data.stock_class_id).toBe(valuationData.stock_class_id);
    expect(Number(ocfResult.data.price_per_share.amount)).toBe(Number(valuationData.price_per_share.amount));
    expect(ocfResult.data.price_per_share.currency).toBe(valuationData.price_per_share.currency);
  });

  test('creates multiple valuations in batch', async () => {
    const ctx = getContext();

    const issuerSetup = await setupTestIssuer(ctx.ocp, {
      systemOperatorParty: ctx.systemOperatorParty,
      ocpFactoryContractId: ctx.ocpFactoryContractId,
      issuerParty: ctx.issuerParty,
    });

    const stockSecurity = await setupStockSecurity(ctx.ocp, {
      issuerContractId: issuerSetup.issuerContractId,
      issuerParty: ctx.issuerParty,
      capTableContractDetails: issuerSetup.capTableContractDetails,
    });
    const capTableContractDetails = await getCapTableDetails(
      ctx.ocp,
      stockSecurity.capTableContractId,
      issuerSetup.capTableContractDetails.synchronizerId
    );

    const valuation1 = createTestValuationData({
      id: generateTestId('valuation-1'),
      stock_class_id: stockSecurity.stockClassId,
      price_per_share: { amount: '1.50', currency: 'USD' },
      effective_date: '2024-01-01',
    });
    const valuation2 = createTestValuationData({
      id: generateTestId('valuation-2'),
      stock_class_id: stockSecurity.stockClassId,
      price_per_share: { amount: '2.25', currency: 'USD' },
      effective_date: '2024-06-01',
    });

    const batch = ctx.ocp.OpenCapTable.capTable.update({
      capTableContractId: stockSecurity.capTableContractId,
      capTableContractDetails,
      actAs: [ctx.issuerParty],
    });

    const result = await batch.create('valuation', valuation1).create('valuation', valuation2).execute();

    expect(result.createdCids).toHaveLength(2);
    expect(result.updatedCapTableCid).toBeTruthy();

    const ocfResults = await Promise.all(
      result.createdCids.map(async (cid) =>
        ctx.ocp.OpenCapTable.valuation.get({
          contractId: extractContractIdString(cid),
        })
      )
    );
    expect(ocfResults.map((ocf) => ocf.data.id)).toEqual([valuation1.id, valuation2.id]);
  });

  test('creates vesting start transaction via batch API', async () => {
    const ctx = getContext();

    const issuerSetup = await setupTestIssuer(ctx.ocp, {
      systemOperatorParty: ctx.systemOperatorParty,
      ocpFactoryContractId: ctx.ocpFactoryContractId,
      issuerParty: ctx.issuerParty,
    });

    const stockSecurity = await setupStockSecurity(ctx.ocp, {
      issuerContractId: issuerSetup.issuerContractId,
      issuerParty: ctx.issuerParty,
      capTableContractDetails: issuerSetup.capTableContractDetails,
      withVestingTerms: true,
    });

    const events = await ctx.ocp.ledger.getEventsByContractId({ contractId: stockSecurity.capTableContractId });
    const updatedCapTableDetails = events.created?.createdEvent
      ? {
          templateId: events.created.createdEvent.templateId,
          contractId: stockSecurity.capTableContractId,
          createdEventBlob: requireCreatedEventBlob(events.created.createdEvent),
          synchronizerId: issuerSetup.capTableContractDetails.synchronizerId,
        }
      : undefined;

    const vestingStartData = createTestVestingStartData({
      id: generateTestId('vesting-start-tx'),
      security_id: stockSecurity.securityId,
      vesting_condition_id: TEST_VESTING_START_CONDITION_ID,
      date: '2024-01-15',
      comments: ['Employee hire date vesting start'],
    });

    const batch = ctx.ocp.OpenCapTable.capTable.update({
      capTableContractId: stockSecurity.capTableContractId,
      capTableContractDetails: updatedCapTableDetails,
      actAs: [ctx.issuerParty],
    });

    const result = await batch.create('vestingStart', vestingStartData).execute();

    expect(result.createdCids).toHaveLength(1);
    expect(result.updatedCapTableCid).toBeTruthy();

    const ocfResult = await ctx.ocp.OpenCapTable.vestingStart.get({
      contractId: extractContractIdString(requireFirst(result.createdCids, 'created vesting start contract')),
    });
    expect(ocfResult.data.object_type).toBe('TX_VESTING_START');
    expect(ocfResult.data.security_id).toBe(vestingStartData.security_id);
    expect(ocfResult.data.vesting_condition_id).toBe(vestingStartData.vesting_condition_id);
  });

  test('creates vesting event transaction via batch API', async () => {
    const ctx = getContext();

    const issuerSetup = await setupTestIssuer(ctx.ocp, {
      systemOperatorParty: ctx.systemOperatorParty,
      ocpFactoryContractId: ctx.ocpFactoryContractId,
      issuerParty: ctx.issuerParty,
    });

    const stockSecurity = await setupStockSecurity(ctx.ocp, {
      issuerContractId: issuerSetup.issuerContractId,
      issuerParty: ctx.issuerParty,
      capTableContractDetails: issuerSetup.capTableContractDetails,
      withVestingTerms: true,
    });

    const events = await ctx.ocp.ledger.getEventsByContractId({ contractId: stockSecurity.capTableContractId });
    const updatedCapTableDetails = events.created?.createdEvent
      ? {
          templateId: events.created.createdEvent.templateId,
          contractId: stockSecurity.capTableContractId,
          createdEventBlob: requireCreatedEventBlob(events.created.createdEvent),
          synchronizerId: issuerSetup.capTableContractDetails.synchronizerId,
        }
      : undefined;

    const vestingEventData = createTestVestingEventData({
      id: generateTestId('vesting-event-tx'),
      security_id: stockSecurity.securityId,
      vesting_condition_id: TEST_VESTING_EVENT_CONDITION_ID,
      date: '2024-06-15',
      comments: ['IPO milestone achieved'],
    });

    const batch = ctx.ocp.OpenCapTable.capTable.update({
      capTableContractId: stockSecurity.capTableContractId,
      capTableContractDetails: updatedCapTableDetails,
      actAs: [ctx.issuerParty],
    });

    const result = await batch.create('vestingEvent', vestingEventData).execute();

    expect(result.createdCids).toHaveLength(1);
    expect(result.updatedCapTableCid).toBeTruthy();

    const ocfResult = await ctx.ocp.OpenCapTable.vestingEvent.get({
      contractId: extractContractIdString(requireFirst(result.createdCids, 'created vesting event contract')),
    });
    expect(ocfResult.data.object_type).toBe('TX_VESTING_EVENT');
    expect(ocfResult.data.security_id).toBe(vestingEventData.security_id);
    expect(ocfResult.data.vesting_condition_id).toBe(vestingEventData.vesting_condition_id);
  });

  test('creates vesting acceleration transaction via batch API', async () => {
    const ctx = getContext();

    const issuerSetup = await setupTestIssuer(ctx.ocp, {
      systemOperatorParty: ctx.systemOperatorParty,
      ocpFactoryContractId: ctx.ocpFactoryContractId,
      issuerParty: ctx.issuerParty,
    });

    const stockSecurity = await setupStockSecurity(ctx.ocp, {
      issuerContractId: issuerSetup.issuerContractId,
      issuerParty: ctx.issuerParty,
      capTableContractDetails: issuerSetup.capTableContractDetails,
    });

    const events = await ctx.ocp.ledger.getEventsByContractId({ contractId: stockSecurity.capTableContractId });
    const updatedCapTableDetails = events.created?.createdEvent
      ? {
          templateId: events.created.createdEvent.templateId,
          contractId: stockSecurity.capTableContractId,
          createdEventBlob: requireCreatedEventBlob(events.created.createdEvent),
          synchronizerId: issuerSetup.capTableContractDetails.synchronizerId,
        }
      : undefined;

    const vestingAccelerationData = createTestVestingAccelerationData({
      id: generateTestId('vesting-accel-tx'),
      security_id: stockSecurity.securityId,
      quantity: '50000',
      reason_text: 'Single-trigger acceleration upon company acquisition',
      date: '2024-12-01',
      comments: ['100% acceleration per employment agreement section 5.2', 'Acquisition by Acquirer Inc.'],
    });

    const batch = ctx.ocp.OpenCapTable.capTable.update({
      capTableContractId: stockSecurity.capTableContractId,
      capTableContractDetails: updatedCapTableDetails,
      actAs: [ctx.issuerParty],
    });

    const result = await batch.create('vestingAcceleration', vestingAccelerationData).execute();

    expect(result.createdCids).toHaveLength(1);
    expect(result.updatedCapTableCid).toBeTruthy();

    const ocfResult = await ctx.ocp.OpenCapTable.vestingAcceleration.get({
      contractId: extractContractIdString(requireFirst(result.createdCids, 'created vesting acceleration contract')),
    });
    expect(ocfResult.data.object_type).toBe('TX_VESTING_ACCELERATION');
    expect(ocfResult.data.security_id).toBe(vestingAccelerationData.security_id);
    expect(ocfResult.data.reason_text).toBe(vestingAccelerationData.reason_text);
  });

  test('creates multiple vesting transactions in a single batch', async () => {
    const ctx = getContext();

    const issuerSetup = await setupTestIssuer(ctx.ocp, {
      systemOperatorParty: ctx.systemOperatorParty,
      ocpFactoryContractId: ctx.ocpFactoryContractId,
      issuerParty: ctx.issuerParty,
    });

    const stockSecurity1 = await setupStockSecurity(ctx.ocp, {
      issuerContractId: issuerSetup.issuerContractId,
      issuerParty: ctx.issuerParty,
      capTableContractDetails: issuerSetup.capTableContractDetails,
      withVestingTerms: true,
    });

    let events = await ctx.ocp.ledger.getEventsByContractId({ contractId: stockSecurity1.capTableContractId });
    const currentCapTableDetails = events.created?.createdEvent
      ? {
          templateId: events.created.createdEvent.templateId,
          contractId: stockSecurity1.capTableContractId,
          createdEventBlob: requireCreatedEventBlob(events.created.createdEvent),
          synchronizerId: issuerSetup.capTableContractDetails.synchronizerId,
        }
      : undefined;

    const stockSecurity2 = await setupStockSecurity(ctx.ocp, {
      issuerContractId: stockSecurity1.capTableContractId,
      issuerParty: ctx.issuerParty,
      capTableContractDetails: currentCapTableDetails,
    });

    events = await ctx.ocp.ledger.getEventsByContractId({ contractId: stockSecurity2.capTableContractId });
    const finalCapTableDetails = events.created?.createdEvent
      ? {
          templateId: events.created.createdEvent.templateId,
          contractId: stockSecurity2.capTableContractId,
          createdEventBlob: requireCreatedEventBlob(events.created.createdEvent),
          synchronizerId: issuerSetup.capTableContractDetails.synchronizerId,
        }
      : undefined;

    const batch = ctx.ocp.OpenCapTable.capTable.update({
      capTableContractId: stockSecurity2.capTableContractId,
      capTableContractDetails: finalCapTableDetails,
      actAs: [ctx.issuerParty],
    });

    const result = await batch
      .create(
        'vestingStart',
        createTestVestingStartData({
          id: generateTestId('vs-1'),
          security_id: stockSecurity1.securityId,
          vesting_condition_id: TEST_VESTING_START_CONDITION_ID,
        })
      )
      .create(
        'vestingEvent',
        createTestVestingEventData({
          id: generateTestId('ve-1'),
          security_id: stockSecurity1.securityId,
          vesting_condition_id: TEST_VESTING_EVENT_CONDITION_ID,
        })
      )
      .create(
        'vestingAcceleration',
        createTestVestingAccelerationData({
          id: generateTestId('va-1'),
          security_id: stockSecurity2.securityId,
          quantity: '25000',
          reason_text: 'Termination without cause - partial acceleration',
        })
      )
      .execute();

    expect(result.createdCids).toHaveLength(3);
    expect(result.updatedCapTableCid).toBeTruthy();
  });

  test('creates valuation and vesting types together in batch', async () => {
    const ctx = getContext();

    const issuerSetup = await setupTestIssuer(ctx.ocp, {
      systemOperatorParty: ctx.systemOperatorParty,
      ocpFactoryContractId: ctx.ocpFactoryContractId,
      issuerParty: ctx.issuerParty,
    });

    const stockSecurity = await setupStockSecurity(ctx.ocp, {
      issuerContractId: issuerSetup.issuerContractId,
      issuerParty: ctx.issuerParty,
      capTableContractDetails: issuerSetup.capTableContractDetails,
      withVestingTerms: true,
    });
    const capTableContractDetails = await getCapTableDetails(
      ctx.ocp,
      stockSecurity.capTableContractId,
      issuerSetup.capTableContractDetails.synchronizerId
    );

    const valuationData = createTestValuationData({
      id: generateTestId('valuation-combined'),
      stock_class_id: stockSecurity.stockClassId,
      price_per_share: { amount: '3.00', currency: 'USD' },
    });
    const vestingStartData = createTestVestingStartData({
      id: generateTestId('vesting-start-combined'),
      security_id: stockSecurity.securityId,
      vesting_condition_id: TEST_VESTING_START_CONDITION_ID,
    });
    const vestingAccelerationData = createTestVestingAccelerationData({
      id: generateTestId('vesting-accel-combined'),
      security_id: stockSecurity.securityId,
      quantity: '10000',
      reason_text: 'Combined batch acceleration test',
    });

    const batch = ctx.ocp.OpenCapTable.capTable.update({
      capTableContractId: stockSecurity.capTableContractId,
      capTableContractDetails,
      actAs: [ctx.issuerParty],
    });

    const result = await batch
      .create('valuation', valuationData)
      .create('vestingStart', vestingStartData)
      .create('vestingAcceleration', vestingAccelerationData)
      .execute();

    expect(result.createdCids).toHaveLength(3);
    expect(result.updatedCapTableCid).toBeTruthy();

    const valuationResult = await ctx.ocp.OpenCapTable.valuation.get({
      contractId: extractContractIdString(requireFirst(result.createdCids, 'created valuation contract')),
    });
    expect(valuationResult.data.object_type).toBe('VALUATION');
    expect(valuationResult.data.stock_class_id).toBe(stockSecurity.stockClassId);
  });
});
