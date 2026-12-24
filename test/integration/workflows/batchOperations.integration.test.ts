/** Building and submitting UpdateCapTable commands, singly and in sequence. */

import type { DisclosedContract } from '@fairmint/canton-node-sdk';
import { buildUpdateCapTableCommand } from '../../../src/functions/OpenCapTable';
import { validateOcfObject } from '../../utils/ocfSchemaValidator';
import { createIntegrationTestSuite } from '../setup';
import { createTestStockLegendTemplateData, generateTestId, setupTestIssuer, setupTestStakeholder } from '../utils';

function extractContractIdFromResponse(
  response: { transaction: { events?: unknown[] } },
  templateIdContains: string
): string | null {
  for (const event of response.transaction.events ?? []) {
    const eventData = event as Record<string, unknown>;
    if (!eventData.CreatedEvent || typeof eventData.CreatedEvent !== 'object') continue;
    const created = eventData.CreatedEvent as Record<string, unknown>;
    const templateId = created.templateId as string;
    const isMatch = templateId.includes(`:${templateIdContains}:`) || templateId.endsWith(`:${templateIdContains}`);
    if (isMatch) {
      return created.contractId as string;
    }
  }
  return null;
}

createIntegrationTestSuite('Batch operations', (getContext) => {
  test('submits a built command directly through the ledger client', async () => {
    const ctx = getContext();

    const issuerSetup = await setupTestIssuer(ctx.ocp, {
      systemOperatorParty: ctx.systemOperatorParty,
      ocpFactoryContractId: ctx.ocpFactoryContractId,
      issuerParty: ctx.issuerParty,
      issuerData: {
        id: generateTestId('batch-issuer'),
        legal_name: 'Batch Test Corp',
      },
    });

    const stakeholder1 = {
      id: generateTestId('batch-sh-1'),
      name: { legal_name: 'Batch Stakeholder 1' },
      stakeholder_type: 'INDIVIDUAL' as const,
      object_type: 'STAKEHOLDER' as const,
    };

    const cmd1 = buildUpdateCapTableCommand(
      {
        capTableContractId: issuerSetup.issuerContractId,
        capTableContractDetails: issuerSetup.capTableContractDetails,
      },
      { creates: [{ type: 'stakeholder', data: stakeholder1 }] }
    );

    const validDisclosedContracts = cmd1.disclosedContracts.filter(
      (dc: DisclosedContract) => dc.createdEventBlob && dc.createdEventBlob.length > 0
    );

    const result = await ctx.ocp.ledger.submitAndWaitForTransaction({
      commands: [cmd1.command],
      actAs: [ctx.issuerParty],
      disclosedContracts: validDisclosedContracts,
    });

    const stakeholderContractId = extractContractIdFromResponse(result, 'Stakeholder');
    expect(stakeholderContractId).toBeTruthy();

    const stakeholderOcf = await ctx.ocp.OpenCapTable.stakeholder.get({
      contractId: stakeholderContractId!,
    });
    expect(stakeholderOcf.data.id).toBe(stakeholder1.id);
    expect(stakeholderOcf.data.name.legal_name).toBe('Batch Stakeholder 1');
    await validateOcfObject(stakeholderOcf.data as unknown as Record<string, unknown>);
  });

  test('creates stakeholder followed by legend template in sequence', async () => {
    const ctx = getContext();

    const issuerSetup = await setupTestIssuer(ctx.ocp, {
      systemOperatorParty: ctx.systemOperatorParty,
      ocpFactoryContractId: ctx.ocpFactoryContractId,
      issuerParty: ctx.issuerParty,
      issuerData: {
        id: generateTestId('batch-seq-issuer'),
        legal_name: 'Batch Sequence Corp',
      },
    });

    const stakeholderData = {
      id: generateTestId('batch-stakeholder'),
      name: { legal_name: 'Batch Stakeholder' },
      stakeholder_type: 'INDIVIDUAL' as const,
      object_type: 'STAKEHOLDER' as const,
    };

    const stakeholderCmd = buildUpdateCapTableCommand(
      {
        capTableContractId: issuerSetup.issuerContractId,
        capTableContractDetails: issuerSetup.capTableContractDetails,
      },
      { creates: [{ type: 'stakeholder', data: stakeholderData }] }
    );

    const validStakeholderDC = stakeholderCmd.disclosedContracts.filter(
      (dc: DisclosedContract) => dc.createdEventBlob && dc.createdEventBlob.length > 0
    );

    const stakeholderResult = await ctx.ocp.ledger.submitAndWaitForTransaction({
      commands: [stakeholderCmd.command],
      actAs: [ctx.issuerParty],
      disclosedContracts: validStakeholderDC,
    });

    const stakeholderContractId = extractContractIdFromResponse(stakeholderResult, 'Stakeholder');
    expect(stakeholderContractId).toBeTruthy();

    const newCapTableContractId = extractContractIdFromResponse(stakeholderResult, 'CapTable');
    expect(newCapTableContractId).toBeTruthy();

    const newCapTableEvents = await ctx.ocp.ledger.getEventsByContractId({ contractId: newCapTableContractId! });
    const newCapTableContractDetails = {
      templateId: newCapTableEvents.created!.createdEvent.templateId,
      contractId: newCapTableContractId!,
      createdEventBlob: newCapTableEvents.created!.createdEvent.createdEventBlob,
      synchronizerId: issuerSetup.capTableContractDetails.synchronizerId,
    };

    const legendData = createTestStockLegendTemplateData({
      id: generateTestId('batch-legend'),
      name: 'Batch Legend Template',
    });

    const legendCmd = buildUpdateCapTableCommand(
      {
        capTableContractId: newCapTableContractId!,
        capTableContractDetails: newCapTableContractDetails,
      },
      { creates: [{ type: 'stockLegendTemplate', data: legendData }] }
    );

    const validLegendDC = legendCmd.disclosedContracts.filter(
      (dc: DisclosedContract) => dc.createdEventBlob && dc.createdEventBlob.length > 0
    );

    const legendResult = await ctx.ocp.ledger.submitAndWaitForTransaction({
      commands: [legendCmd.command],
      actAs: [ctx.issuerParty],
      disclosedContracts: validLegendDC,
    });

    const legendContractId = extractContractIdFromResponse(legendResult, 'StockLegendTemplate');
    expect(legendContractId).toBeTruthy();

    const stakeholderOcf = await ctx.ocp.OpenCapTable.stakeholder.get({
      contractId: stakeholderContractId!,
    });
    expect(stakeholderOcf.data.name.legal_name).toBe('Batch Stakeholder');
    await validateOcfObject(stakeholderOcf.data as unknown as Record<string, unknown>);

    const legendOcf = await ctx.ocp.OpenCapTable.stockLegendTemplate.get({
      contractId: legendContractId!,
    });
    expect(legendOcf.data.name).toBe('Batch Legend Template');
    await validateOcfObject(legendOcf.data as unknown as Record<string, unknown>);
  });

  test('sequential operations maintain cap table state across transactions', async () => {
    const ctx = getContext();

    const issuerSetup = await setupTestIssuer(ctx.ocp, {
      systemOperatorParty: ctx.systemOperatorParty,
      ocpFactoryContractId: ctx.ocpFactoryContractId,
      issuerParty: ctx.issuerParty,
      issuerData: {
        id: generateTestId('seq-state-issuer'),
        legal_name: 'Sequential State Corp',
      },
    });

    const sh1Setup = await setupTestStakeholder(ctx.ocp, {
      issuerContractId: issuerSetup.issuerContractId,
      issuerParty: ctx.issuerParty,
      capTableContractDetails: issuerSetup.capTableContractDetails,
      stakeholderData: {
        id: generateTestId('seq-sh-1'),
        name: { legal_name: 'First Stakeholder' },
        stakeholder_type: 'INDIVIDUAL',
      },
    });

    const sh2Setup = await setupTestStakeholder(ctx.ocp, {
      issuerContractId: sh1Setup.newCapTableContractId,
      issuerParty: ctx.issuerParty,
      capTableContractDetails: sh1Setup.newCapTableContractDetails,
      stakeholderData: {
        id: generateTestId('seq-sh-2'),
        name: { legal_name: 'Second Stakeholder' },
        stakeholder_type: 'INSTITUTION',
      },
    });

    const sh3Setup = await setupTestStakeholder(ctx.ocp, {
      issuerContractId: sh2Setup.newCapTableContractId,
      issuerParty: ctx.issuerParty,
      capTableContractDetails: sh2Setup.newCapTableContractDetails,
      stakeholderData: {
        id: generateTestId('seq-sh-3'),
        name: { legal_name: 'Third Stakeholder' },
        stakeholder_type: 'INDIVIDUAL',
        current_relationships: ['ADVISOR'],
      },
    });

    const sh1Ocf = await ctx.ocp.OpenCapTable.stakeholder.get({
      contractId: sh1Setup.stakeholderContractId,
    });
    expect(sh1Ocf.data.name.legal_name).toBe('First Stakeholder');

    const sh2Ocf = await ctx.ocp.OpenCapTable.stakeholder.get({
      contractId: sh2Setup.stakeholderContractId,
    });
    expect(sh2Ocf.data.name.legal_name).toBe('Second Stakeholder');

    const sh3Ocf = await ctx.ocp.OpenCapTable.stakeholder.get({
      contractId: sh3Setup.stakeholderContractId,
    });
    expect(sh3Ocf.data.name.legal_name).toBe('Third Stakeholder');

    await validateOcfObject(sh1Ocf.data as unknown as Record<string, unknown>);
    await validateOcfObject(sh2Ocf.data as unknown as Record<string, unknown>);
    await validateOcfObject(sh3Ocf.data as unknown as Record<string, unknown>);
  });
});
