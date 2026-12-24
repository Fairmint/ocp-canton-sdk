import { buildIntegrationTestClientConfig } from '@fairmint/canton-dev-tools/testing';
import { OcpClient } from '../../src/OcpClient';
import { createLedgerAndValidatorClients } from '../utils/cantonNodeSdkCompat';

describe('quickstart smoke', () => {
  jest.setTimeout(120_000);

  test('connects and returns /v2/version', async () => {
    const { ledger, validator } = createLedgerAndValidatorClients(buildIntegrationTestClientConfig());
    const ocp = new OcpClient({
      ledger,
      validator,
    });

    const version = await ocp.ledger.getVersion();

    expect(typeof version.version).toBe('string');
    expect(version.version.length).toBeGreaterThan(0);
  });
});
