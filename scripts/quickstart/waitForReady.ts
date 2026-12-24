/**
 * Waits for the LocalNet Ledger JSON API to be ready, using shared-secret auth like `npm run localnet*`.
 *
 * Usage: npx ts-node scripts/quickstart/waitForReady.ts
 */

import { buildIntegrationTestClientConfig, retry } from '@fairmint/canton-dev-tools/testing';
import { createLedgerJsonApiClient } from '../../test/utils/cantonNodeSdkCompat';

/** Dev Tools helpers default to OAuth2 unless a shared secret is set. */
function ensureSharedSecretTestEnv(): void {
  process.env.FAIRMINT_TEST_SHARED_SECRET ??=
    process.env.OCP_TEST_SHARED_SECRET && process.env.OCP_TEST_SHARED_SECRET.length > 0
      ? process.env.OCP_TEST_SHARED_SECRET
      : 'unsafe';
}

ensureSharedSecretTestEnv();

export { buildIntegrationTestClientConfig as buildQuickstartClientConfig } from '@fairmint/canton-dev-tools/testing';

export async function waitForLedgerJsonApiReady(params?: {
  timeoutMs?: number;
  pollIntervalMs?: number;
}): Promise<void> {
  ensureSharedSecretTestEnv();
  const timeoutMs = params?.timeoutMs ?? 120_000;
  const pollIntervalMs = params?.pollIntervalMs ?? 2_000;

  const client = createLedgerJsonApiClient(buildIntegrationTestClientConfig());

  await retry(async () => client.getVersion(), {
    timeoutMs,
    pollIntervalMs,
    description: 'Ledger JSON API readiness',
  });
}

async function main(): Promise<void> {
  await waitForLedgerJsonApiReady();
  console.log('Ledger JSON API is ready');
}

if (require.main === module) {
  // eslint-disable-next-line @typescript-eslint/no-floating-promises
  main();
}
