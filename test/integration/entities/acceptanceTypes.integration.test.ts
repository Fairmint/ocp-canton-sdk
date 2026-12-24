/** Creates, edits, and deletes acceptance transactions through the batch API. */

import type {
  OcfConvertibleAcceptance,
  OcfEquityCompensationAcceptance,
  OcfStockAcceptance,
  OcfWarrantAcceptance,
} from '../../../src/types';
import { createIntegrationTestSuite } from '../setup';
import {
  generateDateString,
  generateTestId,
  requireCreatedEventBlob,
  setupConvertibleSecurity,
  setupEquityCompensationSecurity,
  setupStockSecurity,
  setupTestIssuer,
  setupWarrantSecurity,
} from '../utils';

function createTestStockAcceptanceData(
  overrides: Omit<Partial<OcfStockAcceptance>, 'object_type'> = {}
): OcfStockAcceptance {
  const id = overrides.id ?? generateTestId('stock-accept');
  return {
    id,
    date: generateDateString(0),
    security_id: overrides.security_id ?? generateTestId('stock-security'),
    ...overrides,
    object_type: 'TX_STOCK_ACCEPTANCE',
  };
}

function createTestWarrantAcceptanceData(
  overrides: Omit<Partial<OcfWarrantAcceptance>, 'object_type'> = {}
): OcfWarrantAcceptance {
  const id = overrides.id ?? generateTestId('warrant-accept');
  return {
    id,
    date: generateDateString(0),
    security_id: overrides.security_id ?? generateTestId('warrant-security'),
    ...overrides,
    object_type: 'TX_WARRANT_ACCEPTANCE',
  };
}

function createTestConvertibleAcceptanceData(
  overrides: Omit<Partial<OcfConvertibleAcceptance>, 'object_type'> = {}
): OcfConvertibleAcceptance {
  const id = overrides.id ?? generateTestId('conv-accept');
  return {
    id,
    date: generateDateString(0),
    security_id: overrides.security_id ?? generateTestId('convertible-security'),
    ...overrides,
    object_type: 'TX_CONVERTIBLE_ACCEPTANCE',
  };
}

function createTestEquityCompensationAcceptanceData(
  overrides: Omit<Partial<OcfEquityCompensationAcceptance>, 'object_type'> = {}
): OcfEquityCompensationAcceptance {
  const id = overrides.id ?? generateTestId('equity-accept');
  return {
    id,
    date: generateDateString(0),
    security_id: overrides.security_id ?? generateTestId('equity-security'),
    ...overrides,
    object_type: 'TX_EQUITY_COMPENSATION_ACCEPTANCE',
  };
}

createIntegrationTestSuite('Acceptance Type operations', (getContext) => {
  test('creates stock acceptance via batch API', async () => {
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

    const stockAcceptanceData = createTestStockAcceptanceData({
      id: generateTestId('batch-stock-accept'),
      security_id: stockSecurity.securityId,
      comments: ['Stock acceptance created via batch API'],
    });

    const batch = ctx.ocp.OpenCapTable.capTable.update({
      capTableContractId: stockSecurity.capTableContractId,
      capTableContractDetails: updatedCapTableDetails,
      actAs: [ctx.issuerParty],
    });

    const result = await batch.create('stockAcceptance', stockAcceptanceData).execute();

    expect(result.createdCids).toHaveLength(1);
    expect(result.updatedCapTableCid).toBeTruthy();
  });

  test('creates warrant acceptance via batch API', async () => {
    const ctx = getContext();

    const issuerSetup = await setupTestIssuer(ctx.ocp, {
      systemOperatorParty: ctx.systemOperatorParty,
      ocpFactoryContractId: ctx.ocpFactoryContractId,
      issuerParty: ctx.issuerParty,
    });

    const warrantSecurity = await setupWarrantSecurity(ctx.ocp, {
      issuerContractId: issuerSetup.issuerContractId,
      issuerParty: ctx.issuerParty,
      capTableContractDetails: issuerSetup.capTableContractDetails,
    });

    const events = await ctx.ocp.ledger.getEventsByContractId({ contractId: warrantSecurity.capTableContractId });
    const updatedCapTableDetails = events.created?.createdEvent
      ? {
          templateId: events.created.createdEvent.templateId,
          contractId: warrantSecurity.capTableContractId,
          createdEventBlob: requireCreatedEventBlob(events.created.createdEvent),
          synchronizerId: issuerSetup.capTableContractDetails.synchronizerId,
        }
      : undefined;

    const warrantAcceptanceData = createTestWarrantAcceptanceData({
      id: generateTestId('batch-warrant-accept'),
      security_id: warrantSecurity.securityId,
      comments: ['Warrant acceptance created via batch API'],
    });

    const batch = ctx.ocp.OpenCapTable.capTable.update({
      capTableContractId: warrantSecurity.capTableContractId,
      capTableContractDetails: updatedCapTableDetails,
      actAs: [ctx.issuerParty],
    });

    const result = await batch.create('warrantAcceptance', warrantAcceptanceData).execute();

    expect(result.createdCids).toHaveLength(1);
    expect(result.updatedCapTableCid).toBeTruthy();
  });

  test('creates convertible acceptance via batch API', async () => {
    const ctx = getContext();

    const issuerSetup = await setupTestIssuer(ctx.ocp, {
      systemOperatorParty: ctx.systemOperatorParty,
      ocpFactoryContractId: ctx.ocpFactoryContractId,
      issuerParty: ctx.issuerParty,
    });

    const convertibleSecurity = await setupConvertibleSecurity(ctx.ocp, {
      issuerContractId: issuerSetup.issuerContractId,
      issuerParty: ctx.issuerParty,
      capTableContractDetails: issuerSetup.capTableContractDetails,
    });

    const events = await ctx.ocp.ledger.getEventsByContractId({
      contractId: convertibleSecurity.capTableContractId,
    });
    const updatedCapTableDetails = events.created?.createdEvent
      ? {
          templateId: events.created.createdEvent.templateId,
          contractId: convertibleSecurity.capTableContractId,
          createdEventBlob: requireCreatedEventBlob(events.created.createdEvent),
          synchronizerId: issuerSetup.capTableContractDetails.synchronizerId,
        }
      : undefined;

    const convertibleAcceptanceData = createTestConvertibleAcceptanceData({
      id: generateTestId('batch-conv-accept'),
      security_id: convertibleSecurity.securityId,
      comments: ['Convertible acceptance created via batch API'],
    });

    const batch = ctx.ocp.OpenCapTable.capTable.update({
      capTableContractId: convertibleSecurity.capTableContractId,
      capTableContractDetails: updatedCapTableDetails,
      actAs: [ctx.issuerParty],
    });

    const result = await batch.create('convertibleAcceptance', convertibleAcceptanceData).execute();

    expect(result.createdCids).toHaveLength(1);
    expect(result.updatedCapTableCid).toBeTruthy();
  });

  test('creates equity compensation acceptance via batch API', async () => {
    const ctx = getContext();

    const issuerSetup = await setupTestIssuer(ctx.ocp, {
      systemOperatorParty: ctx.systemOperatorParty,
      ocpFactoryContractId: ctx.ocpFactoryContractId,
      issuerParty: ctx.issuerParty,
    });

    const eqCompSecurity = await setupEquityCompensationSecurity(ctx.ocp, {
      issuerContractId: issuerSetup.issuerContractId,
      issuerParty: ctx.issuerParty,
      capTableContractDetails: issuerSetup.capTableContractDetails,
    });

    const events = await ctx.ocp.ledger.getEventsByContractId({ contractId: eqCompSecurity.capTableContractId });
    const updatedCapTableDetails = events.created?.createdEvent
      ? {
          templateId: events.created.createdEvent.templateId,
          contractId: eqCompSecurity.capTableContractId,
          createdEventBlob: requireCreatedEventBlob(events.created.createdEvent),
          synchronizerId: issuerSetup.capTableContractDetails.synchronizerId,
        }
      : undefined;

    const equityAcceptanceData = createTestEquityCompensationAcceptanceData({
      id: generateTestId('batch-equity-accept'),
      security_id: eqCompSecurity.securityId,
      comments: ['Equity compensation acceptance created via batch API'],
    });

    const batch = ctx.ocp.OpenCapTable.capTable.update({
      capTableContractId: eqCompSecurity.capTableContractId,
      capTableContractDetails: updatedCapTableDetails,
      actAs: [ctx.issuerParty],
    });

    const result = await batch.create('equityCompensationAcceptance', equityAcceptanceData).execute();

    expect(result.createdCids).toHaveLength(1);
    expect(result.updatedCapTableCid).toBeTruthy();
  });

  test('creates multiple acceptance types in single batch', async () => {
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

    let events = await ctx.ocp.ledger.getEventsByContractId({ contractId: stockSecurity.capTableContractId });
    let currentCapTableDetails = events.created?.createdEvent
      ? {
          templateId: events.created.createdEvent.templateId,
          contractId: stockSecurity.capTableContractId,
          createdEventBlob: requireCreatedEventBlob(events.created.createdEvent),
          synchronizerId: issuerSetup.capTableContractDetails.synchronizerId,
        }
      : undefined;

    const warrantSecurity = await setupWarrantSecurity(ctx.ocp, {
      issuerContractId: stockSecurity.capTableContractId,
      issuerParty: ctx.issuerParty,
      capTableContractDetails: currentCapTableDetails,
    });

    events = await ctx.ocp.ledger.getEventsByContractId({ contractId: warrantSecurity.capTableContractId });
    currentCapTableDetails = events.created?.createdEvent
      ? {
          templateId: events.created.createdEvent.templateId,
          contractId: warrantSecurity.capTableContractId,
          createdEventBlob: requireCreatedEventBlob(events.created.createdEvent),
          synchronizerId: issuerSetup.capTableContractDetails.synchronizerId,
        }
      : undefined;

    const convertibleSecurity = await setupConvertibleSecurity(ctx.ocp, {
      issuerContractId: warrantSecurity.capTableContractId,
      issuerParty: ctx.issuerParty,
      capTableContractDetails: currentCapTableDetails,
    });

    events = await ctx.ocp.ledger.getEventsByContractId({ contractId: convertibleSecurity.capTableContractId });
    currentCapTableDetails = events.created?.createdEvent
      ? {
          templateId: events.created.createdEvent.templateId,
          contractId: convertibleSecurity.capTableContractId,
          createdEventBlob: requireCreatedEventBlob(events.created.createdEvent),
          synchronizerId: issuerSetup.capTableContractDetails.synchronizerId,
        }
      : undefined;

    const eqCompSecurity = await setupEquityCompensationSecurity(ctx.ocp, {
      issuerContractId: convertibleSecurity.capTableContractId,
      issuerParty: ctx.issuerParty,
      capTableContractDetails: currentCapTableDetails,
    });

    events = await ctx.ocp.ledger.getEventsByContractId({ contractId: eqCompSecurity.capTableContractId });
    const finalCapTableDetails = events.created?.createdEvent
      ? {
          templateId: events.created.createdEvent.templateId,
          contractId: eqCompSecurity.capTableContractId,
          createdEventBlob: requireCreatedEventBlob(events.created.createdEvent),
          synchronizerId: issuerSetup.capTableContractDetails.synchronizerId,
        }
      : undefined;

    const stockAcceptance = createTestStockAcceptanceData({
      id: generateTestId('multi-stock-accept'),
      security_id: stockSecurity.securityId,
    });
    const warrantAcceptance = createTestWarrantAcceptanceData({
      id: generateTestId('multi-warrant-accept'),
      security_id: warrantSecurity.securityId,
    });
    const convertibleAcceptance = createTestConvertibleAcceptanceData({
      id: generateTestId('multi-conv-accept'),
      security_id: convertibleSecurity.securityId,
    });
    const equityAcceptance = createTestEquityCompensationAcceptanceData({
      id: generateTestId('multi-equity-accept'),
      security_id: eqCompSecurity.securityId,
    });

    const batch = ctx.ocp.OpenCapTable.capTable.update({
      capTableContractId: eqCompSecurity.capTableContractId,
      capTableContractDetails: finalCapTableDetails,
      actAs: [ctx.issuerParty],
    });

    const result = await batch
      .create('stockAcceptance', stockAcceptance)
      .create('warrantAcceptance', warrantAcceptance)
      .create('convertibleAcceptance', convertibleAcceptance)
      .create('equityCompensationAcceptance', equityAcceptance)
      .execute();

    expect(result.createdCids).toHaveLength(4);
    expect(result.updatedCapTableCid).toBeTruthy();
  });

  test('creates acceptance without optional comments', async () => {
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

    const stockAcceptanceData: OcfStockAcceptance = {
      id: generateTestId('no-comments-accept'),
      date: generateDateString(0),
      security_id: stockSecurity.securityId,
      object_type: 'TX_STOCK_ACCEPTANCE',
    };

    const batch = ctx.ocp.OpenCapTable.capTable.update({
      capTableContractId: stockSecurity.capTableContractId,
      capTableContractDetails: updatedCapTableDetails,
      actAs: [ctx.issuerParty],
    });

    const result = await batch.create('stockAcceptance', stockAcceptanceData).execute();

    expect(result.createdCids).toHaveLength(1);
    expect(result.updatedCapTableCid).toBeTruthy();
  });

  test('edits stock acceptance via batch API', async () => {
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

    let events = await ctx.ocp.ledger.getEventsByContractId({ contractId: stockSecurity.capTableContractId });
    const currentCapTableDetails = events.created?.createdEvent
      ? {
          templateId: events.created.createdEvent.templateId,
          contractId: stockSecurity.capTableContractId,
          createdEventBlob: requireCreatedEventBlob(events.created.createdEvent),
          synchronizerId: issuerSetup.capTableContractDetails.synchronizerId,
        }
      : undefined;

    const acceptanceId = generateTestId('edit-stock-accept');
    const stockAcceptanceData = createTestStockAcceptanceData({
      id: acceptanceId,
      security_id: stockSecurity.securityId,
      comments: ['Original comment'],
    });

    const createBatch = ctx.ocp.OpenCapTable.capTable.update({
      capTableContractId: stockSecurity.capTableContractId,
      capTableContractDetails: currentCapTableDetails,
      actAs: [ctx.issuerParty],
    });

    const createResult = await createBatch.create('stockAcceptance', stockAcceptanceData).execute();
    expect(createResult.createdCids).toHaveLength(1);

    const newCapTableContractId = createResult.updatedCapTableCid;
    events = await ctx.ocp.ledger.getEventsByContractId({
      contractId: newCapTableContractId,
    });
    if (!events.created?.createdEvent) {
      throw new Error('Failed to get CapTable created event');
    }
    const newCapTableContractDetails = {
      templateId: events.created.createdEvent.templateId,
      contractId: newCapTableContractId,
      createdEventBlob: requireCreatedEventBlob(events.created.createdEvent),
      synchronizerId: issuerSetup.capTableContractDetails.synchronizerId,
    };

    const updatedAcceptanceData: OcfStockAcceptance = {
      ...stockAcceptanceData,
      comments: ['Updated comment after edit'],
    };

    const editBatch = ctx.ocp.OpenCapTable.capTable.update({
      capTableContractId: newCapTableContractId,
      capTableContractDetails: newCapTableContractDetails,
      actAs: [ctx.issuerParty],
    });

    const editResult = await editBatch.edit('stockAcceptance', updatedAcceptanceData).execute();

    expect(editResult.editedCids).toHaveLength(1);
    expect(editResult.updatedCapTableCid).toBeTruthy();
  });

  test('deletes stock acceptance via batch API', async () => {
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

    let events = await ctx.ocp.ledger.getEventsByContractId({ contractId: stockSecurity.capTableContractId });
    const currentCapTableDetails = events.created?.createdEvent
      ? {
          templateId: events.created.createdEvent.templateId,
          contractId: stockSecurity.capTableContractId,
          createdEventBlob: requireCreatedEventBlob(events.created.createdEvent),
          synchronizerId: issuerSetup.capTableContractDetails.synchronizerId,
        }
      : undefined;

    const acceptanceId = generateTestId('delete-stock-accept');
    const stockAcceptanceData = createTestStockAcceptanceData({
      id: acceptanceId,
      security_id: stockSecurity.securityId,
    });

    const createBatch = ctx.ocp.OpenCapTable.capTable.update({
      capTableContractId: stockSecurity.capTableContractId,
      capTableContractDetails: currentCapTableDetails,
      actAs: [ctx.issuerParty],
    });

    const createResult = await createBatch.create('stockAcceptance', stockAcceptanceData).execute();
    expect(createResult.createdCids).toHaveLength(1);

    const newCapTableContractId = createResult.updatedCapTableCid;
    events = await ctx.ocp.ledger.getEventsByContractId({
      contractId: newCapTableContractId,
    });
    if (!events.created?.createdEvent) {
      throw new Error('Failed to get CapTable created event');
    }
    const newCapTableContractDetails = {
      templateId: events.created.createdEvent.templateId,
      contractId: newCapTableContractId,
      createdEventBlob: requireCreatedEventBlob(events.created.createdEvent),
      synchronizerId: issuerSetup.capTableContractDetails.synchronizerId,
    };

    const deleteBatch = ctx.ocp.OpenCapTable.capTable.update({
      capTableContractId: newCapTableContractId,
      capTableContractDetails: newCapTableContractDetails,
      actAs: [ctx.issuerParty],
    });

    await deleteBatch.delete('stockAcceptance', acceptanceId).execute();
  });
});
