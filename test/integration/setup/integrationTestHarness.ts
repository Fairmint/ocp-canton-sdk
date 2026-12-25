import { buildIntegrationTestClientConfig } from '@fairmint/canton-dev-tools/testing';
import type { OcpClient } from '../../../src/OcpClient';
import type { OcpFactoryIdentity } from '../../../src/types/setup';
import { createLedgerJsonApiClient } from '../../utils/cantonNodeSdkCompat';
import { allocateTestParties, createTestFactory, deployOcpPackages, type DeploymentResult } from './contractDeployment';

export interface IntegrationTestContext {
  ocp: OcpClient;
  issuerParty: string;
  systemOperatorParty: string;
  /** The transfer agent party: the only party that writes a book. */
  transferAgentParty: string;
  /** The factory every cap table of the run comes from. */
  factory: OcpFactoryIdentity;
  /** The ledger user the client is authenticated as; it acts as the three parties. */
  userId: string;
  /** Deployment result with the package IDs on the ledger. */
  deployment: DeploymentResult;
}

interface HarnessState {
  context: IntegrationTestContext | null;
  initialized: boolean;
  initError: Error | null;
}

// Held on the global object because Jest isolates modules per suite: the harness must initialize only once.
declare global {
  var __integrationTestHarnessState: HarnessState | undefined;
}

const state: HarnessState = global.__integrationTestHarnessState ?? {
  context: null,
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
    console.log('\nInitializing integration test harness...\n');

    // Shared-secret mode authenticates as a ParticipantAdmin user: it uploads DARs and allocates parties
    // (see setupSharedSecretEnv.ts)
    const ledger = createLedgerJsonApiClient(buildIntegrationTestClientConfig());

    console.log('Deploying OCP packages...');
    const deployment = await deployOcpPackages(ledger);

    console.log('Allocating parties...');
    const parties = await allocateTestParties(ledger);
    console.log(`   Issuer: ${parties.issuerParty}`);
    console.log(`   System operator: ${parties.systemOperatorParty}`);
    console.log(`   Transfer agent: ${parties.transferAgentParty}`);

    console.log('Creating OcpFactory...');
    const { ocp, factory, contractId } = await createTestFactory(ledger, parties);
    console.log(`   OcpFactory ${factory.factoryId}: ${contractId}`);

    state.context = {
      ocp,
      issuerParty: parties.issuerParty,
      systemOperatorParty: parties.systemOperatorParty,
      transferAgentParty: parties.transferAgentParty,
      factory,
      userId: parties.userId,
      deployment,
    };

    console.log('\nIntegration test harness initialized successfully!\n');
    state.initialized = true;
  } catch (error) {
    state.initError = error instanceof Error ? error : new Error(String(error));
    state.initialized = true;
    console.error('\nIntegration test harness initialization failed:', state.initError.message, '\n');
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

  if (!state.context) {
    throw new Error('Test harness not fully initialized. Check initialization logs for errors.');
  }

  return state.context;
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
  state.context = null;
  state.initialized = false;
  state.initError = null;
}
