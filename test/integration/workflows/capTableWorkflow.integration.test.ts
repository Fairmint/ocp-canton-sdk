/** Multi-step cap table scenarios through the batch API. */

import { requireDefined, requireFirst } from '../../../src/utils/requireDefined';
import { validateOcfObject } from '../../utils/ocfSchemaValidator';
import { createIntegrationTestSuite } from '../setup';
import {
  createTestStakeholderData,
  createTestStockLegendTemplateData,
  createTestValuationData,
  createTestVestingTermsData,
  generateTestId,
  getCapTableDetails,
  setupStockSecurity,
  setupTestIssuer,
} from '../utils';

function extractContractIdString(cid: { value: unknown }): string {
  return cid.value as string;
}

createIntegrationTestSuite('Cap Table Workflow', (getContext) => {
  test('creates founding entities in batches', async () => {
    const ctx = getContext();

    const issuerSetup = await setupTestIssuer(ctx.ocp, {
      systemOperatorParty: ctx.systemOperatorParty,
      ocpFactoryContractId: ctx.ocpFactoryContractId,
      issuerParty: ctx.issuerParty,
      issuerData: {
        id: generateTestId('workflow-issuer'),
        legal_name: 'Workflow Test Corp',
        initial_shares_authorized: '100000000',
      },
    });

    const founder1Data = createTestStakeholderData({
      id: generateTestId('founder-1'),
      name: { legal_name: 'Alice Founder', first_name: 'Alice', last_name: 'Founder' },
      stakeholder_type: 'INDIVIDUAL',
      current_relationships: ['FOUNDER', 'BOARD_MEMBER'],
    });

    const founder2Data = createTestStakeholderData({
      id: generateTestId('founder-2'),
      name: { legal_name: 'Bob Cofounder', first_name: 'Bob', last_name: 'Cofounder' },
      stakeholder_type: 'INDIVIDUAL',
      current_relationships: ['FOUNDER', 'EMPLOYEE'],
    });

    const legendData = createTestStockLegendTemplateData({
      id: generateTestId('legend'),
      name: 'Standard Restricted Stock Legend',
      text: 'THE SHARES REPRESENTED BY THIS CERTIFICATE HAVE NOT BEEN REGISTERED UNDER THE SECURITIES ACT OF 1933...',
    });

    const batch1 = ctx.ocp.OpenCapTable.capTable.update({
      capTableContractId: issuerSetup.issuerContractId,
      capTableContractDetails: issuerSetup.capTableContractDetails,
      actAs: [ctx.issuerParty],
    });

    const result1 = await batch1
      .create('stakeholder', founder1Data)
      .create('stakeholder', founder2Data)
      .create('stockLegendTemplate', legendData)
      .execute();

    expect(result1.createdCids).toHaveLength(3);
    expect(result1.updatedCapTableCid).toBeTruthy();

    const newCapTableContractDetails = await getCapTableDetails(
      ctx.ocp,
      result1.updatedCapTableCid,
      issuerSetup.capTableContractDetails.synchronizerId
    );

    const vestingTermsData = createTestVestingTermsData({
      id: generateTestId('vesting'),
      name: 'Standard 4-Year Vesting',
    });

    const batch2 = ctx.ocp.OpenCapTable.capTable.update({
      capTableContractId: result1.updatedCapTableCid,
      capTableContractDetails: newCapTableContractDetails,
      actAs: [ctx.issuerParty],
    });

    const result2 = await batch2.create('vestingTerms', vestingTermsData).execute();

    expect(result2.createdCids).toHaveLength(1);

    const founder1Ocf = await ctx.ocp.OpenCapTable.stakeholder.get({
      contractId: extractContractIdString(requireDefined(result1.createdCids[0], 'first founder contract')),
    });
    expect(founder1Ocf.data.name.legal_name).toBe('Alice Founder');
    await validateOcfObject(founder1Ocf.data as unknown as Record<string, unknown>);

    const founder2Ocf = await ctx.ocp.OpenCapTable.stakeholder.get({
      contractId: extractContractIdString(requireDefined(result1.createdCids[1], 'second founder contract')),
    });
    expect(founder2Ocf.data.name.legal_name).toBe('Bob Cofounder');
    await validateOcfObject(founder2Ocf.data as unknown as Record<string, unknown>);
  });

  test('creates mixed entity types in single batch', async () => {
    const ctx = getContext();

    const issuerSetup = await setupTestIssuer(ctx.ocp, {
      systemOperatorParty: ctx.systemOperatorParty,
      ocpFactoryContractId: ctx.ocpFactoryContractId,
      issuerParty: ctx.issuerParty,
    });

    const employeeData = createTestStakeholderData({
      id: generateTestId('employee'),
      stakeholder_type: 'INDIVIDUAL',
      current_relationships: ['EMPLOYEE'],
    });

    const investorData = createTestStakeholderData({
      id: generateTestId('investor'),
      stakeholder_type: 'INSTITUTION',
      current_relationships: ['INVESTOR'],
    });

    const batch = ctx.ocp.OpenCapTable.capTable.update({
      capTableContractId: issuerSetup.issuerContractId,
      capTableContractDetails: issuerSetup.capTableContractDetails,
      actAs: [ctx.issuerParty],
    });

    const result = await batch.create('stakeholder', employeeData).create('stakeholder', investorData).execute();

    expect(result.createdCids).toHaveLength(2);
  });

  test('sequential batches maintain cap table state', async () => {
    const ctx = getContext();

    const issuerSetup = await setupTestIssuer(ctx.ocp, {
      systemOperatorParty: ctx.systemOperatorParty,
      ocpFactoryContractId: ctx.ocpFactoryContractId,
      issuerParty: ctx.issuerParty,
    });

    let currentCapTableCid = issuerSetup.issuerContractId;
    let currentCapTableDetails = issuerSetup.capTableContractDetails;
    const createdStakeholderIds: string[] = [];

    for (let i = 1; i <= 5; i++) {
      const stakeholderData = createTestStakeholderData({
        id: generateTestId(`seq-stakeholder-${i}`),
        name: { legal_name: `Sequential Stakeholder ${i}` },
      });

      const batch = ctx.ocp.OpenCapTable.capTable.update({
        capTableContractId: currentCapTableCid,
        capTableContractDetails: currentCapTableDetails,
        actAs: [ctx.issuerParty],
      });

      const result = await batch.create('stakeholder', stakeholderData).execute();

      expect(result.createdCids).toHaveLength(1);
      createdStakeholderIds.push(
        extractContractIdString(requireFirst(result.createdCids, 'created sequential stakeholder contract'))
      );

      currentCapTableCid = result.updatedCapTableCid;
      currentCapTableDetails = await getCapTableDetails(
        ctx.ocp,
        currentCapTableCid,
        issuerSetup.capTableContractDetails.synchronizerId
      );
    }

    for (const [i, contractId] of createdStakeholderIds.entries()) {
      const ocf = await ctx.ocp.OpenCapTable.stakeholder.get({
        contractId,
      });
      expect(ocf.data.name.legal_name).toBe(`Sequential Stakeholder ${i + 1}`);
    }
  });

  test('creates valuation entity', async () => {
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
      provider: 'Valuation Co',
      valuation_type: '409A',
    });

    const batch = ctx.ocp.OpenCapTable.capTable.update({
      capTableContractId: stockSecurity.capTableContractId,
      capTableContractDetails,
      actAs: [ctx.issuerParty],
    });

    const result = await batch.create('valuation', valuationData).execute();

    expect(result.createdCids).toHaveLength(1);
    expect(result.updatedCapTableCid).toBeTruthy();
  });

  test('creates vesting terms with complex conditions', async () => {
    const ctx = getContext();

    const issuerSetup = await setupTestIssuer(ctx.ocp, {
      systemOperatorParty: ctx.systemOperatorParty,
      ocpFactoryContractId: ctx.ocpFactoryContractId,
      issuerParty: ctx.issuerParty,
    });

    const vestingTermsData = createTestVestingTermsData({
      id: generateTestId('vesting'),
      name: '4-Year with 1-Year Cliff',
      description: 'Standard Silicon Valley vesting: 25% after 1 year, then monthly for 3 years',
    });

    const batch = ctx.ocp.OpenCapTable.capTable.update({
      capTableContractId: issuerSetup.issuerContractId,
      capTableContractDetails: issuerSetup.capTableContractDetails,
      actAs: [ctx.issuerParty],
    });

    const result = await batch.create('vestingTerms', vestingTermsData).execute();

    expect(result.createdCids).toHaveLength(1);
  });

  test('performs edit and delete in single batch', async () => {
    const ctx = getContext();

    const issuerSetup = await setupTestIssuer(ctx.ocp, {
      systemOperatorParty: ctx.systemOperatorParty,
      ocpFactoryContractId: ctx.ocpFactoryContractId,
      issuerParty: ctx.issuerParty,
    });

    const stakeholder1Id = generateTestId('edit-stakeholder');
    const stakeholder2Id = generateTestId('delete-stakeholder');

    const createBatch = ctx.ocp.OpenCapTable.capTable.update({
      capTableContractId: issuerSetup.issuerContractId,
      capTableContractDetails: issuerSetup.capTableContractDetails,
      actAs: [ctx.issuerParty],
    });

    const createResult = await createBatch
      .create(
        'stakeholder',
        createTestStakeholderData({
          id: stakeholder1Id,
          name: { legal_name: 'To Be Edited' },
        })
      )
      .create(
        'stakeholder',
        createTestStakeholderData({
          id: stakeholder2Id,
          name: { legal_name: 'To Be Deleted' },
        })
      )
      .execute();

    expect(createResult.createdCids).toHaveLength(2);

    const newCapTableDetails = await getCapTableDetails(
      ctx.ocp,
      createResult.updatedCapTableCid,
      issuerSetup.capTableContractDetails.synchronizerId
    );

    const editDeleteBatch = ctx.ocp.OpenCapTable.capTable.update({
      capTableContractId: createResult.updatedCapTableCid,
      capTableContractDetails: newCapTableDetails,
      actAs: [ctx.issuerParty],
    });

    const editDeleteResult = await editDeleteBatch
      .edit(
        'stakeholder',
        createTestStakeholderData({
          id: stakeholder1Id,
          name: { legal_name: 'Successfully Edited' },
        })
      )
      .delete('stakeholder', stakeholder2Id)
      .execute();

    expect(editDeleteResult.editedCids).toHaveLength(1);

    // An edit archives the original contract, so read the new contract ID.
    const editedOcf = await ctx.ocp.OpenCapTable.stakeholder.get({
      contractId: extractContractIdString(requireFirst(editDeleteResult.editedCids, 'edited stakeholder contract')),
    });
    expect(editedOcf.data.name.legal_name).toBe('Successfully Edited');
  });
});
