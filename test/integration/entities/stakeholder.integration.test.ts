import { validateOcfObject } from '../../utils/ocfSchemaValidator';
import { createIntegrationTestSuite } from '../setup';
import { generateTestId, setupTestIssuer, setupTestStakeholder } from '../utils';

createIntegrationTestSuite('Stakeholder operations', (getContext) => {
  test('creates stakeholder and reads it back as valid OCF', async () => {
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
        id: generateTestId('stakeholder-ocf-test'),
        name: { legal_name: 'John Doe', first_name: 'John', last_name: 'Doe' },
        stakeholder_type: 'INDIVIDUAL',
      },
    });

    const ocfResult = await ctx.ocp.OpenCapTable.stakeholder.get({
      contractId: stakeholderSetup.stakeholderContractId,
    });

    expect(ocfResult.data.object_type).toBe('STAKEHOLDER');
    expect(ocfResult.data.name.legal_name).toBe('John Doe');
    expect(ocfResult.data.stakeholder_type).toBe('INDIVIDUAL');

    await validateOcfObject(ocfResult.data as unknown as Record<string, unknown>);
  });

  test('creates institutional stakeholder', async () => {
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
        id: generateTestId('stakeholder-institution'),
        name: { legal_name: 'Venture Capital Fund LP' },
        stakeholder_type: 'INSTITUTION',
      },
    });

    const ocfResult = await ctx.ocp.OpenCapTable.stakeholder.get({
      contractId: stakeholderSetup.stakeholderContractId,
    });

    expect(ocfResult.data.stakeholder_type).toBe('INSTITUTION');
    await validateOcfObject(ocfResult.data as unknown as Record<string, unknown>);
  });
});
