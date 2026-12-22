import { buildIntegrationTestClientConfig } from '@fairmint/canton-dev-tools/testing';
import type { DisclosedContract } from '@fairmint/canton-node-sdk';
import { OcpClient } from '../../../src/OcpClient';
import { requireFirst } from '../../../src/utils/requireDefined';
import { createLedgerAndValidatorClients } from '../../utils/cantonNodeSdkCompat';
import { createFeaturedAppRight, deployAndCreateFactory, type DeploymentResult } from './contractDeployment';

export interface IntegrationTestContext {
  ocp: OcpClient;
  issuerParty: string;
  systemOperatorParty: string;
  featuredAppRight: DisclosedContract;
  ocpFactoryContractId: string;
  deployment: DeploymentResult;
}

interface HarnessState {
  ocp: OcpClient | null;
  issuerParty: string | null;
  systemOperatorParty: string | null;
  featuredAppRight: DisclosedContract | null;
  ocpFactoryContractId: string | null;
  validatorApiAvailable: boolean;
  deployment: DeploymentResult | null;
  initialized: boolean;
  initError: Error | null;
}

// Held on the global object because Jest isolates modules per suite: the harness must initialize only once.
declare global {
  var __integrationTestHarnessState: HarnessState | undefined;
}

const state: HarnessState = global.__integrationTestHarnessState ?? {
  ocp: null,
  issuerParty: null,
  systemOperatorParty: null,
  featuredAppRight: null,
  ocpFactoryContractId: null,
  validatorApiAvailable: false,
  deployment: null,
  initialized: false,
  initError: null,
};

global.__integrationTestHarnessState = state;

async function initializeHarness(): Promise<void> {
  if (state.initialized) {
    if (state.initError) throw state.initError;
    return;
  }

  try {
    console.log('\n🔧 Initializing integration test harness...\n');

    const { ledger: ledgerClient, validator: validatorClient } = createLedgerAndValidatorClients(
      buildIntegrationTestClientConfig()
    );
    state.ocp = new OcpClient({
      ledger: ledgerClient,
      validator: validatorClient,
    });

    console.log('👥 Discovering authenticated party...');

    const partiesResponse = await state.ocp.ledger.listParties({});
    const partyDetails = (partiesResponse as { partyDetails?: typeof partiesResponse.partyDetails }).partyDetails ?? [];

    if (partyDetails.length === 0) {
      throw new Error('No parties found. Make sure cn-quickstart is running and parties are allocated.');
    }

    // On cn-quickstart LocalNet the authenticated party is app_provider.
    const appProviderParty = partyDetails.find(
      (p) => p.party.toLowerCase().includes('app_provider') || p.party.toLowerCase().includes('provider')
    );
    const authenticatedParty = appProviderParty?.party ?? requireFirst(partyDetails, 'authenticated party').party;

    console.log(`   Available parties: ${partyDetails.map((p) => p.party.split('::')[0]).join(', ')}`);
    console.log(`   Using party: ${authenticatedParty}`);

    // Issuer and system operator are the same party: we can only act as the authenticated one.
    state.issuerParty = authenticatedParty;
    state.systemOperatorParty = authenticatedParty;

    // getEventsByContractId uses the client's party ID for visibility filtering.
    state.ocp.ledger.setPartyId(authenticatedParty);

    // Shared-secret mode does not grant the ledger-api-user CanActAs for the app_provider party; OAuth2 mode does.
    const authMode = process.env.OCP_TEST_AUTH_MODE;
    if (authMode === 'shared-secret') {
      console.log('🔑 Ensuring user rights for shared-secret mode...');
      const userId = 'ledger-api-user';

      const rightsResponse = await state.ocp.ledger.listUserRights({ userId });
      const currentRights = rightsResponse.rights ?? [];
      const hasActAs = currentRights.some(
        (r) => r.kind !== undefined && 'CanActAs' in r.kind && r.kind.CanActAs.value.party === authenticatedParty
      );

      if (!hasActAs) {
        console.log(`   Granting CanActAs for ${authenticatedParty.split('::')[0]}...`);
        await state.ocp.ledger.grantUserRights({
          userId,
          rights: [{ kind: { CanActAs: { value: { party: authenticatedParty } } } }],
        });
        console.log('   Rights granted successfully');
      } else {
        console.log('   User already has CanActAs rights');
      }
    }

    console.log('🔍 Getting DSO party ID and synchronizer ID...');
    const dsoResponse = await validatorClient.getDsoPartyId();
    const dsoPartyId = dsoResponse.dso_party_id;
    const amuletRules = await validatorClient.getAmuletRules();
    const synchronizerId = amuletRules.amulet_rules.domain_id;
    console.log(`   DSO party: ${dsoPartyId}`);
    console.log(`   Synchronizer: ${synchronizerId}`);

    // Always create a fresh one: an existing contract may carry a stale template ID after a DAML rebuild.
    console.log(`📋 Creating fresh FeaturedAppRight for ${state.issuerParty}...`);
    let featuredAppRightResult: Awaited<ReturnType<typeof createFeaturedAppRight>>;
    try {
      featuredAppRightResult = await createFeaturedAppRight(state.ocp.ledger, state.issuerParty, validatorClient);
      console.log(`   Created FeaturedAppRight: ${featuredAppRightResult.contractId}`);
    } catch (createErr) {
      const errorMessage = createErr instanceof Error ? createErr.message : String(createErr);
      throw new Error(
        `FeaturedAppRight creation failed.\n\n` +
          `Details: ${errorMessage}\n\n` +
          `Make sure cn-quickstart LocalNet is running and healthy.`
      );
    }

    state.featuredAppRight = {
      templateId: featuredAppRightResult.templateId,
      contractId: featuredAppRightResult.contractId,
      createdEventBlob: featuredAppRightResult.createdEventBlob,
      synchronizerId: featuredAppRightResult.synchronizerId,
    };
    state.validatorApiAvailable = true;
    console.log(`   FeaturedAppRight contract: ${featuredAppRightResult.contractId}`);

    console.log('📦 Deploying contracts and creating OcpFactory...');
    state.deployment = await deployAndCreateFactory(state.ocp.ledger, state.issuerParty);
    state.ocpFactoryContractId = state.deployment.ocpFactoryContractId;
    console.log(`   OcpFactory contract: ${state.ocpFactoryContractId}`);
    console.log(`   Packages deployed: ${state.deployment.packageIds.length}`);

    console.log('\n✅ Integration test harness initialized successfully!\n');
    state.initialized = true;
  } catch (error) {
    state.initError = error instanceof Error ? error : new Error(String(error));
    state.initialized = true;
    console.error('\n❌ Integration test harness initialization failed:', state.initError.message, '\n');
    throw state.initError;
  }
}

/** @throws Error if the harness has not been initialized or failed to initialize */
export function getTestContext(): IntegrationTestContext {
  if (!state.initialized) {
    throw new Error('Test harness not initialized. Call initializeHarness() first.');
  }

  if (state.initError) {
    throw state.initError;
  }

  if (!state.ocp || !state.issuerParty || !state.systemOperatorParty || !state.featuredAppRight || !state.deployment) {
    throw new Error('Test harness not fully initialized. Check initialization logs for errors.');
  }

  return {
    ocp: state.ocp,
    issuerParty: state.issuerParty,
    systemOperatorParty: state.systemOperatorParty,
    featuredAppRight: state.featuredAppRight,
    ocpFactoryContractId: state.deployment.ocpFactoryContractId,
    deployment: state.deployment,
  };
}

/**
 * Define an integration suite that shares one harness. A suite fails, rather than skips, when LocalNet is not running.
 *
 * @param testFn - Defines the tests; call the getter it receives inside a test, after setup has run
 */
export function createIntegrationTestSuite(
  name: string,
  testFn: (getContext: () => IntegrationTestContext) => void
): void {
  describe(name, () => {
    jest.setTimeout(300_000);

    beforeAll(async () => {
      await initializeHarness();
    });

    testFn(() => getTestContext());
  });
}

/** @internal */
export function resetHarnessState(): void {
  state.ocp = null;
  state.issuerParty = null;
  state.systemOperatorParty = null;
  state.featuredAppRight = null;
  state.ocpFactoryContractId = null;
  state.validatorApiAvailable = false;
  state.deployment = null;
  state.initialized = false;
  state.initError = null;
}
