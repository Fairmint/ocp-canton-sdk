/** Creates exercise and conversion transactions through the batch API and reads them back as OCF. */

import { requireFirst } from '../../../src/utils/requireDefined';
import { createIntegrationTestSuite } from '../setup';
import {
  createTestConvertibleConversionData,
  createTestStockConversionData,
  createTestWarrantExerciseData,
  generateTestId,
  getCapTableDetails,
  issueStockSecurities,
  setupConvertibleSecurity,
  setupStockSecurity,
  setupTestIssuer,
  setupWarrantSecurity,
} from '../utils';

function extractContractIdString(cid: { value: unknown }): string {
  return cid.value as string;
}

createIntegrationTestSuite('Exercise and Conversion Types', (getContext) => {
  test('creates warrant exercise and reads back as OCF (requires warrant issuance)', async () => {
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

    // A warrant exercise resolves to a stock issuance, so the resulting security needs a stock class + issuance.
    const resultingStockSecurityId = generateTestId('resulting-stock');
    const warrantExerciseData = createTestWarrantExerciseData({
      security_id: warrantSecurity.securityId,
      resulting_security_ids: [resultingStockSecurityId],
      trigger_id: warrantSecurity.exerciseTriggerId,
    });

    const resultingSecurity = await issueStockSecurities(ctx.ocp, {
      capTableContractId: warrantSecurity.capTableContractId,
      capTableContractDetails: await getCapTableDetails(
        ctx.ocp,
        warrantSecurity.capTableContractId,
        issuerSetup.capTableContractDetails.synchronizerId
      ),
      issuerParty: ctx.issuerParty,
      stakeholderId: warrantSecurity.stakeholderId,
      securityIds: [resultingStockSecurityId],
      issuanceDate: warrantExerciseData.date,
    });

    const batch = ctx.ocp.OpenCapTable.capTable.update({
      capTableContractId: resultingSecurity.capTableContractId,
      capTableContractDetails: resultingSecurity.capTableContractDetails,
      actAs: [ctx.issuerParty],
    });

    const result = await batch.create('warrantExercise', warrantExerciseData).execute();
    expect(result.createdCids).toHaveLength(1);

    const ocfResult = await ctx.ocp.OpenCapTable.warrantExercise.get({
      contractId: extractContractIdString(requireFirst(result.createdCids, 'created warrant exercise contract')),
    });

    expect(ocfResult.data.object_type).toBe('TX_WARRANT_EXERCISE');
    expect(ocfResult.data.security_id).toBe(warrantSecurity.securityId);
    expect(ocfResult.data.resulting_security_ids).toContain(resultingStockSecurityId);
  });

  test('creates convertible conversion and reads back as OCF (requires convertible issuance)', async () => {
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

    // A convertible conversion resolves to a stock issuance, so the resulting security needs a stock class + issuance.
    const resultingStockSecurityId = generateTestId('resulting-stock');
    const convertibleConversionData = createTestConvertibleConversionData({
      security_id: convertibleSecurity.securityId,
      resulting_security_ids: [resultingStockSecurityId],
      trigger_id: convertibleSecurity.conversionTriggerId,
    });

    const resultingSecurity = await issueStockSecurities(ctx.ocp, {
      capTableContractId: convertibleSecurity.capTableContractId,
      capTableContractDetails: await getCapTableDetails(
        ctx.ocp,
        convertibleSecurity.capTableContractId,
        issuerSetup.capTableContractDetails.synchronizerId
      ),
      issuerParty: ctx.issuerParty,
      stakeholderId: convertibleSecurity.stakeholderId,
      securityIds: [resultingStockSecurityId],
      issuanceDate: convertibleConversionData.date,
    });

    const batch = ctx.ocp.OpenCapTable.capTable.update({
      capTableContractId: resultingSecurity.capTableContractId,
      capTableContractDetails: resultingSecurity.capTableContractDetails,
      actAs: [ctx.issuerParty],
    });

    const result = await batch.create('convertibleConversion', convertibleConversionData).execute();
    expect(result.createdCids).toHaveLength(1);

    const ocfResult = await ctx.ocp.OpenCapTable.convertibleConversion.get({
      contractId: extractContractIdString(requireFirst(result.createdCids, 'created convertible conversion contract')),
    });

    expect(ocfResult.data.object_type).toBe('TX_CONVERTIBLE_CONVERSION');
    expect(ocfResult.data.security_id).toBe(convertibleSecurity.securityId);
    expect(ocfResult.data.resulting_security_ids).toContain(resultingStockSecurityId);
  });

  test('creates stock conversion and reads back as OCF (requires stock issuance)', async () => {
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

    const resultingSecurityId = generateTestId('resulting-preferred');
    const stockConversionData = createTestStockConversionData({
      security_id: stockSecurity.securityId,
      resulting_security_ids: [resultingSecurityId],
      quantity_converted: '5000',
    });

    const resultingSecurity = await issueStockSecurities(ctx.ocp, {
      capTableContractId: stockSecurity.capTableContractId,
      capTableContractDetails: await getCapTableDetails(
        ctx.ocp,
        stockSecurity.capTableContractId,
        issuerSetup.capTableContractDetails.synchronizerId
      ),
      issuerParty: ctx.issuerParty,
      stakeholderId: stockSecurity.stakeholderId,
      stockClassId: stockSecurity.stockClassId,
      securityIds: [resultingSecurityId],
      issuanceDate: stockConversionData.date,
    });

    const batch = ctx.ocp.OpenCapTable.capTable.update({
      capTableContractId: resultingSecurity.capTableContractId,
      capTableContractDetails: resultingSecurity.capTableContractDetails,
      actAs: [ctx.issuerParty],
    });

    const result = await batch.create('stockConversion', stockConversionData).execute();
    expect(result.createdCids).toHaveLength(1);

    const ocfResult = await ctx.ocp.OpenCapTable.stockConversion.get({
      contractId: extractContractIdString(requireFirst(result.createdCids, 'created stock conversion contract')),
    });

    expect(ocfResult.data.object_type).toBe('TX_STOCK_CONVERSION');
    expect(ocfResult.data.security_id).toBe(stockSecurity.securityId);
    expect(ocfResult.data.quantity_converted).toBe('5000');
    expect(ocfResult.data.resulting_security_ids).toContain(resultingSecurityId);
  });

  test('batch API rejects exercise/conversion data with missing fields', async () => {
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

    expect(() =>
      batch.create('warrantExercise', {
        id: '',
        date: '2024-01-15',
        security_id: 'warrant-sec',
        trigger_id: 'trigger-001',
        resulting_security_ids: ['stock-sec'],
        object_type: 'TX_WARRANT_EXERCISE',
      })
    ).toThrow('warrantExercise.id');

    expect(() =>
      batch.create('convertibleConversion', {
        id: '',
        date: '2024-02-20',
        reason_text: 'Automatic conversion',
        security_id: 'convertible-sec',
        trigger_id: 'trigger-002',
        resulting_security_ids: ['stock-sec'],
        object_type: 'TX_CONVERTIBLE_CONVERSION',
      })
    ).toThrow('convertibleConversion.id');

    expect(() =>
      batch.create('stockConversion', {
        id: '',
        date: '2024-03-10',
        security_id: 'stock-sec',
        quantity_converted: '5000',
        resulting_security_ids: ['preferred-sec'],
        object_type: 'TX_STOCK_CONVERSION',
      })
    ).toThrow('stockConversion.id');
  });
});
