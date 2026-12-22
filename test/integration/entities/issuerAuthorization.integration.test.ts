/**
 * Authorize, withdraw, and re-authorize an issuer.
 *
 * Uses the harness's authorizeIssuerWithFactory because LocalNet has no bundled factory: it is deployed per run.
 */

import { createIntegrationTestSuite } from '../setup';
import { authorizeIssuerWithFactory } from '../setup/contractDeployment';

createIntegrationTestSuite('IssuerAuthorization operations', (getContext) => {
  test('authorizes an issuer using the harness factory', async () => {
    const ctx = getContext();

    const authResult = await authorizeIssuerWithFactory(
      ctx.ocp.ledger,
      ctx.ocpFactoryContractId,
      ctx.systemOperatorParty,
      ctx.issuerParty
    );

    expect(authResult.contractId).toBeDefined();
    expect(authResult.templateId).toBeDefined();
    expect(authResult.createdEventBlob).toBeDefined();
    expect(authResult.synchronizerId).toBeDefined();
  });

  test('withdraws authorization', async () => {
    const ctx = getContext();

    const authResult = await authorizeIssuerWithFactory(
      ctx.ocp.ledger,
      ctx.ocpFactoryContractId,
      ctx.systemOperatorParty,
      ctx.issuerParty
    );

    // The system operator owns the authorization.
    const withdrawResult = await ctx.ocp.OpenCapTable.issuerAuthorization.withdraw({
      issuerAuthorizationContractId: authResult.contractId,
      systemOperatorParty: ctx.systemOperatorParty,
    });

    expect(withdrawResult.updateId).toBeDefined();
  });

  test('can re-authorize after withdrawal', async () => {
    const ctx = getContext();

    const authResult1 = await authorizeIssuerWithFactory(
      ctx.ocp.ledger,
      ctx.ocpFactoryContractId,
      ctx.systemOperatorParty,
      ctx.issuerParty
    );

    await ctx.ocp.OpenCapTable.issuerAuthorization.withdraw({
      issuerAuthorizationContractId: authResult1.contractId,
      systemOperatorParty: ctx.systemOperatorParty,
    });

    const authResult2 = await authorizeIssuerWithFactory(
      ctx.ocp.ledger,
      ctx.ocpFactoryContractId,
      ctx.systemOperatorParty,
      ctx.issuerParty
    );

    expect(authResult2.contractId).toBeDefined();
    expect(authResult2.contractId).not.toBe(authResult1.contractId);
  });
});
