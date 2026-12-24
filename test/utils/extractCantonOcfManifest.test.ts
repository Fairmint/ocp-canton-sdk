/**
 * Tests for extractCantonOcfManifest: what happens to objects that cannot be read, including an issuer contract that
 * getCapTableState already found stale and excluded from contractIds, and how a large book is read.
 */

import type { LedgerJsonApiClient } from '@fairmint/canton-node-sdk';
import { OcpErrorCodes } from '../../src/errors';
import type { OcfEntityType } from '../../src/functions/OpenCapTable/capTable/entityTypes';
import type { CapTableState } from '../../src/functions/OpenCapTable/capTable/getCapTableState';
import {
  extractCantonOcfManifest,
  extractCantonOcfManifestWithReport,
  type ExtractCantonOcfOptions,
} from '../../src/utils/cantonOcfExtractor';

// Mock all entity-specific getAsOcf functions used by extractCantonOcfManifest
jest.mock('../../src/functions/OpenCapTable/issuer', () => ({
  getIssuerAsOcf: jest.fn(),
}));
jest.mock('../../src/functions/OpenCapTable/stakeholder', () => ({
  getStakeholderAsOcf: jest.fn(),
}));
jest.mock('../../src/functions/OpenCapTable/stockClass', () => ({
  getStockClassAsOcf: jest.fn(),
}));
jest.mock('../../src/functions/OpenCapTable/stockPlan', () => ({
  getStockPlanAsOcf: jest.fn(),
}));
jest.mock('../../src/functions/OpenCapTable/vestingTerms', () => ({
  getVestingTermsAsOcf: jest.fn(),
}));
jest.mock('../../src/functions/OpenCapTable/stockIssuance', () => ({
  getStockIssuanceAsOcf: jest.fn(),
}));
jest.mock('../../src/functions/OpenCapTable/convertibleIssuance', () => ({
  getConvertibleIssuanceAsOcf: jest.fn(),
}));
jest.mock('../../src/functions/OpenCapTable/warrantIssuance', () => ({
  getWarrantIssuanceAsOcf: jest.fn(),
}));
jest.mock('../../src/functions/OpenCapTable/equityCompensationIssuance', () => ({
  getEquityCompensationIssuanceAsOcf: jest.fn(),
}));
jest.mock('../../src/functions/OpenCapTable/equityCompensationExercise', () => ({
  getEquityCompensationExerciseAsOcf: jest.fn(),
}));
jest.mock('../../src/functions/OpenCapTable/stockClassAuthorizedSharesAdjustment', () => ({
  getStockClassAuthorizedSharesAdjustmentAsOcf: jest.fn(),
}));
jest.mock('../../src/functions/OpenCapTable/issuerAuthorizedSharesAdjustment', () => ({
  getIssuerAuthorizedSharesAdjustmentAsOcf: jest.fn(),
}));
jest.mock('../../src/functions/OpenCapTable/stockPlanPoolAdjustment', () => ({
  getStockPlanPoolAdjustmentAsOcf: jest.fn(),
}));
jest.mock('../../src/functions/OpenCapTable/valuation', () => ({
  getValuationAsOcf: jest.fn(),
}));
jest.mock('../../src/functions/OpenCapTable/document', () => ({
  getDocumentAsOcf: jest.fn(),
}));
jest.mock('../../src/functions/OpenCapTable/stockLegendTemplate', () => ({
  getStockLegendTemplateAsOcf: jest.fn(),
}));
jest.mock('../../src/functions/OpenCapTable/capTable/damlToOcf', () => ({
  getEntityAsOcf: jest.fn(),
  SUPPORTED_READ_TYPES: new Set(['stockTransfer']),
}));

// Import after mocks are set up
const { getIssuerAsOcf } = jest.requireMock('../../src/functions/OpenCapTable/issuer');
const { getStakeholderAsOcf } = jest.requireMock('../../src/functions/OpenCapTable/stakeholder');
const { getEntityAsOcf } = jest.requireMock('../../src/functions/OpenCapTable/capTable/damlToOcf');

const mockClient = {} as LedgerJsonApiClient;

function buildCapTableState(overrides: Partial<CapTableState> = {}): CapTableState {
  return {
    capTableContractId: 'cap-table-cid',
    issuerContractId: '',
    entities: new Map(),
    contractIds: new Map(),
    securityIds: new Map(),
    ...overrides,
  };
}

/** Object IDs `cid-00`, `cid-01` and so on, which are also the contract IDs. */
const stakeholderIds = (count: number): string[] =>
  Array.from({ length: count }, (_, index) => `cid-${String(index).padStart(2, '0')}`);

const stateWithStakeholders = (count: number): CapTableState => {
  const ids = stakeholderIds(count);
  return buildCapTableState({
    entities: new Map([['stakeholder', new Set(ids)]]),
    contractIds: new Map([['stakeholder', new Map(ids.map((id) => [id, id]))]]),
  });
};

const readStakeholder = (id: string) => ({ stakeholder: { id, object_type: 'STAKEHOLDER' }, contractId: id });

describe('extractCantonOcfManifest', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('an issuer that getCapTableState did not find', () => {
    // contractIds is empty: getCapTableState leaves an issuer out whose contract the ledger does not return.
    const state = buildCapTableState({ issuerContractId: 'stale-issuer-contract-00ffded09f' });

    it('should fail like any other listed object that is missing', async () => {
      await expect(extractCantonOcfManifest(mockClient, state)).rejects.toMatchObject({
        code: OcpErrorCodes.CONTRACT_NOT_FOUND,
        contractId: 'cap-table-cid',
        message: expect.stringContaining('1 of the 1 objects that the cap table lists: issuer.'),
      });
    });

    it('should be listed as skipped in a partial manifest', async () => {
      const logs: string[] = [];
      const { manifest, skipped } = await extractCantonOcfManifestWithReport(mockClient, state, {
        failOnReadErrors: false,
        logger: (msg: string) => logs.push(msg),
      });

      expect(getIssuerAsOcf).not.toHaveBeenCalled();
      expect(manifest.issuer).toBeNull();
      expect(skipped).toEqual([
        {
          entityType: 'issuer',
          contractId: 'stale-issuer-contract-00ffded09f',
          reason: 'not_found',
          message: expect.any(String),
        },
      ]);
      expect(logs).toEqual([expect.stringContaining('stale-issuer-contract-00ffded09f')]);
    });

    it('should count in the progress of the extraction', async () => {
      getStakeholderAsOcf.mockResolvedValue(readStakeholder('cid-00'));
      const progressOf = async (cantonState: CapTableState) => {
        const progress: Array<{ completed: number; total: number }> = [];
        await extractCantonOcfManifest(mockClient, cantonState, {
          failOnReadErrors: false,
          onProgress: (value) => progress.push(value),
        });
        return progress;
      };

      expect(await progressOf(state)).toEqual([{ completed: 1, total: 1 }]);
      expect(
        await progressOf({ ...stateWithStakeholders(1), issuerContractId: 'stale-issuer-contract-00ffded09f' })
      ).toEqual([
        { completed: 1, total: 2 },
        { completed: 2, total: 2 },
      ]);
    });

    it('should not raise the number of failed reads that stops the extraction', async () => {
      getStakeholderAsOcf.mockRejectedValue(new Error('connect ECONNREFUSED 127.0.0.1:3975'));

      await expect(
        extractCantonOcfManifest(
          mockClient,
          { ...stateWithStakeholders(1), issuerContractId: 'stale-issuer-contract-00ffded09f' },
          { failOnReadErrors: false }
        )
      ).rejects.toMatchObject({ classification: 'network' });
    });
  });

  describe('valid issuer contract reference', () => {
    it('should pass readAs to issuer, child getter, and generic transaction reads', async () => {
      const readAs = ['issuer::party-123'];
      const state = buildCapTableState({
        issuerContractId: 'issuer-cid-123',
        contractIds: new Map([
          ['issuer', new Map([['iss_test', 'issuer-cid-123']])],
          ['stakeholder', new Map([['stakeholder-1', 'stakeholder-cid-1']])],
          ['stockTransfer', new Map([['tx-1', 'stock-transfer-cid-1']])],
        ]),
        entities: new Map([
          ['issuer', new Set(['iss_test'])],
          ['stakeholder', new Set(['stakeholder-1'])],
          ['stockTransfer', new Set(['tx-1'])],
        ]),
      });

      getIssuerAsOcf.mockResolvedValue({
        data: { id: 'iss_test', object_type: 'ISSUER', legal_name: 'Test Corp' },
      });
      getStakeholderAsOcf.mockResolvedValue({
        stakeholder: { id: 'stakeholder-1', object_type: 'STAKEHOLDER', name: { legal_name: 'Holder 1' } },
        contractId: 'stakeholder-cid-1',
      });
      getEntityAsOcf.mockResolvedValue({
        data: {
          id: 'tx-1',
          object_type: 'TX_STOCK_TRANSFER',
          date: '2025-01-01T00:00:00Z',
          security_id: 'sec-1',
        },
        contractId: 'stock-transfer-cid-1',
      });

      const manifest = await extractCantonOcfManifest(mockClient, state, { readAs });

      expect(getIssuerAsOcf).toHaveBeenCalledWith(mockClient, {
        contractId: 'issuer-cid-123',
        readAs,
      });
      expect(getStakeholderAsOcf).toHaveBeenCalledWith(mockClient, {
        contractId: 'stakeholder-cid-1',
        readAs,
      });
      expect(getEntityAsOcf).toHaveBeenCalledWith(mockClient, 'stockTransfer', 'stock-transfer-cid-1', {
        readAs,
      });
      expect(manifest.issuer).toEqual({
        id: 'iss_test',
        object_type: 'ISSUER',
        legal_name: 'Test Corp',
      });
      expect(manifest.stakeholders).toEqual([
        { id: 'stakeholder-1', object_type: 'STAKEHOLDER', name: { legal_name: 'Holder 1' } },
      ]);
      expect(manifest.transactions).toEqual([
        expect.objectContaining({
          id: 'tx-1',
          object_type: 'TX_STOCK_TRANSFER',
        }),
      ]);
    });

    it('should fetch issuer when present in contractIds', async () => {
      const state = buildCapTableState({
        issuerContractId: 'issuer-cid-123',
        contractIds: new Map([['issuer', new Map([['iss_test', 'issuer-cid-123']])]]),
        entities: new Map([['issuer', new Set(['iss_test'])]]),
      });

      getIssuerAsOcf.mockResolvedValue({
        data: { id: 'iss_test', object_type: 'ISSUER', legal_name: 'Test Corp' },
      });

      const manifest = await extractCantonOcfManifest(mockClient, state);

      expect(getIssuerAsOcf).toHaveBeenCalledWith(mockClient, { contractId: 'issuer-cid-123' });
      expect(manifest.issuer).toEqual({
        id: 'iss_test',
        object_type: 'ISSUER',
        legal_name: 'Test Corp',
      });
    });

    it('should retry transient issuer reads before succeeding', async () => {
      const state = buildCapTableState({
        issuerContractId: 'issuer-cid-retry',
        contractIds: new Map([['issuer', new Map([['iss_retry', 'issuer-cid-retry']])]]),
        entities: new Map([['issuer', new Set(['iss_retry'])]]),
      });

      getIssuerAsOcf.mockRejectedValueOnce(new Error('HTTP 503: upstream unavailable')).mockResolvedValueOnce({
        data: { id: 'iss_retry', object_type: 'ISSUER', legal_name: 'Retry Corp' },
      });

      const manifest = await extractCantonOcfManifest(mockClient, state);

      expect(getIssuerAsOcf).toHaveBeenCalledTimes(2);
      expect(manifest.issuer).toEqual({
        id: 'iss_retry',
        object_type: 'ISSUER',
        legal_name: 'Retry Corp',
      });
    });

    it('should skip an issuer 404 in partial mode without a retry', async () => {
      const state = buildCapTableState({
        issuerContractId: 'issuer-cid-456',
        contractIds: new Map([['issuer', new Map([['iss_fail', 'issuer-cid-456']])]]),
        entities: new Map([['issuer', new Set(['iss_fail'])]]),
      });

      getIssuerAsOcf.mockRejectedValue(
        new Error('HTTP 404: CONTRACT_EVENTS_NOT_FOUND (cause: Contract events not found)')
      );

      const logs: string[] = [];
      const manifest = await extractCantonOcfManifest(mockClient, state, {
        failOnReadErrors: false,
        logger: (msg: string) => logs.push(msg),
      });

      expect(getIssuerAsOcf).toHaveBeenCalledTimes(1);
      expect(manifest.issuer).toBeNull();
      expect(logs.some((l) => l.includes('Failed to fetch issuer/iss_fail [not_found]'))).toBe(true);
    });

    it.each([
      [
        'visibility',
        new Error('Contract not visible for requesting party; supply readAs'),
        OcpErrorCodes.AUTHORIZATION_FAILED,
      ],
      ['auth', new Error('HTTP 403: permission denied'), OcpErrorCodes.AUTHORIZATION_FAILED],
      ['schema', new Error('Schema mismatch in issuer create argument'), OcpErrorCodes.SCHEMA_MISMATCH],
      ['network', new Error('connect ECONNREFUSED 127.0.0.1:3975'), OcpErrorCodes.CONNECTION_FAILED],
    ])('should fail loud when issuer fetch hits %s errors', async (_case, issuerReadError, expectedCode) => {
      const state = buildCapTableState({
        issuerContractId: 'issuer-cid-loud',
        contractIds: new Map([['issuer', new Map([['iss_loud', 'issuer-cid-loud']])]]),
        entities: new Map([['issuer', new Set(['iss_loud'])]]),
      });

      getIssuerAsOcf.mockRejectedValue(issuerReadError);

      const expectedAttempts = _case === 'network' ? 2 : 1;
      await expect(extractCantonOcfManifest(mockClient, state)).rejects.toMatchObject({
        code: expectedCode,
        contractId: 'issuer-cid-loud',
        message: `Failed to fetch issuer/iss_loud (${_case})`,
        diagnostics: {
          classification: _case,
          operation: 'extractCantonOcfManifest',
          entityType: 'issuer',
          objectId: 'iss_loud',
          contractId: 'issuer-cid-loud',
          attempts: expectedAttempts,
        },
      });
      expect(getIssuerAsOcf).toHaveBeenCalledTimes(expectedAttempts);
    });

    it('should return partial manifest when failOnReadErrors=false and issuer fetch is non-benign', async () => {
      const state = buildCapTableState({
        issuerContractId: 'issuer-cid-partial',
        contractIds: new Map([['issuer', new Map([['iss_partial', 'issuer-cid-partial']])]]),
        entities: new Map([['issuer', new Set(['iss_partial'])]]),
      });

      getIssuerAsOcf.mockRejectedValue(new Error('HTTP 403: permission denied'));

      const logs: string[] = [];
      const manifest = await extractCantonOcfManifest(mockClient, state, {
        failOnReadErrors: false,
        logger: (msg: string) => logs.push(msg),
      });

      expect(manifest).toMatchObject({ issuer: null });
      expect(logs.some((l) => l.includes('Failed to fetch issuer/iss_partial [auth]'))).toBe(true);
      expect(logs.some((l) => l.includes('Continuing with partial manifest because failOnReadErrors=false'))).toBe(
        true
      );
    });

    it('should fail when an issuer that the state could read is gone', async () => {
      const state = buildCapTableState({
        issuerContractId: 'issuer-cid-789',
        contractIds: new Map([['issuer', new Map([['iss_dead', 'issuer-cid-789']])]]),
        entities: new Map([['issuer', new Set(['iss_dead'])]]),
      });

      getIssuerAsOcf.mockRejectedValue(new Error('HTTP 404: CONTRACT_EVENTS_NOT_FOUND'));

      await expect(extractCantonOcfManifest(mockClient, state)).rejects.toMatchObject({
        code: OcpErrorCodes.CONTRACT_NOT_FOUND,
        contractId: 'cap-table-cid',
        message: expect.stringContaining('1 of the 1 objects that the cap table lists: issuer/iss_dead.'),
      });
    });
  });

  describe('child contract failures', () => {
    it.each([
      [
        'visibility',
        new Error('Contract not visible for requesting party; supply readAs'),
        OcpErrorCodes.AUTHORIZATION_FAILED,
      ],
      ['auth', new Error('HTTP 403: permission denied'), OcpErrorCodes.AUTHORIZATION_FAILED],
      ['schema', new Error('Schema mismatch in stakeholder create argument'), OcpErrorCodes.SCHEMA_MISMATCH],
      ['network', new Error('connect ECONNREFUSED 127.0.0.1:3975'), OcpErrorCodes.CONNECTION_FAILED],
    ])('should fail loud when child fetch hits %s errors', async (_case, childReadError, expectedCode) => {
      const state = buildCapTableState({
        contractIds: new Map([['stakeholder', new Map([['stakeholder-1', 'stakeholder-cid-1']])]]),
        entities: new Map([['stakeholder', new Set(['stakeholder-1'])]]),
      });

      getStakeholderAsOcf.mockRejectedValue(childReadError);

      const expectedAttempts = _case === 'network' ? 2 : 1;
      await expect(extractCantonOcfManifest(mockClient, state)).rejects.toMatchObject({
        code: expectedCode,
        contractId: 'stakeholder-cid-1',
        message: `Failed to fetch stakeholder/stakeholder-1 (${_case})`,
        diagnostics: {
          classification: _case,
          operation: 'extractCantonOcfManifest',
          entityType: 'stakeholder',
          objectId: 'stakeholder-1',
          contractId: 'stakeholder-cid-1',
          attempts: expectedAttempts,
        },
      });
      expect(getStakeholderAsOcf).toHaveBeenCalledTimes(expectedAttempts);
    });

    it('should return partial manifest when failOnReadErrors=false and child fetch is non-benign', async () => {
      const state = buildCapTableState({
        contractIds: new Map([['stakeholder', new Map([['stakeholder-1', 'stakeholder-cid-1']])]]),
        entities: new Map([['stakeholder', new Set(['stakeholder-1'])]]),
      });

      getStakeholderAsOcf.mockRejectedValue(new Error('Schema mismatch in stakeholder create argument'));

      const logs: string[] = [];
      const manifest = await extractCantonOcfManifest(mockClient, state, {
        failOnReadErrors: false,
        logger: (msg: string) => logs.push(msg),
      });

      expect(manifest.stakeholders).toEqual([]);
      expect(logs.some((l) => l.includes('Failed to fetch stakeholder/stakeholder-1 [schema]'))).toBe(true);
      expect(logs.some((l) => l.includes('Continuing with partial manifest because failOnReadErrors=false'))).toBe(
        true
      );
    });

    it('should fail loud with contract diagnostics when a transaction has a malformed date', async () => {
      const state = buildCapTableState({
        contractIds: new Map([['stockTransfer', new Map([['tx-invalid', 'stock-transfer-invalid-cid']])]]),
        entities: new Map([['stockTransfer', new Set(['tx-invalid'])]]),
      });

      getEntityAsOcf.mockResolvedValue({
        data: {
          id: 'tx-invalid',
          object_type: 'TX_STOCK_TRANSFER',
          date: '2024-02-30',
          security_id: 'security-invalid',
        },
        contractId: 'stock-transfer-invalid-cid',
      });

      await expect(extractCantonOcfManifest(mockClient, state)).rejects.toMatchObject({
        code: OcpErrorCodes.SCHEMA_MISMATCH,
        contractId: 'stock-transfer-invalid-cid',
        message: 'Failed to fetch stockTransfer/tx-invalid (schema)',
        diagnostics: {
          classification: 'schema',
          operation: 'extractCantonOcfManifest',
          entityType: 'stockTransfer',
          objectId: 'tx-invalid',
          contractId: 'stock-transfer-invalid-cid',
          attempts: 1,
        },
      });
      expect(getEntityAsOcf).toHaveBeenCalledTimes(1);
    });

    it('should skip malformed transaction dates in partial mode and sort the valid transactions', async () => {
      const state = buildCapTableState({
        contractIds: new Map([
          [
            'stockTransfer',
            new Map([
              ['tx-later', 'stock-transfer-later-cid'],
              ['tx-invalid', 'stock-transfer-invalid-cid'],
              ['tx-earlier', 'stock-transfer-earlier-cid'],
            ]),
          ],
        ]),
        entities: new Map([['stockTransfer', new Set(['tx-later', 'tx-invalid', 'tx-earlier'])]]),
      });

      getEntityAsOcf.mockImplementation((_client: LedgerJsonApiClient, _entityType: string, contractId: string) => {
        const transactionsByContractId: Record<string, Record<string, unknown>> = {
          'stock-transfer-later-cid': {
            id: 'tx-later',
            object_type: 'TX_STOCK_TRANSFER',
            date: '2025-01-03',
            security_id: 'security-1',
          },
          'stock-transfer-invalid-cid': {
            id: 'tx-invalid',
            object_type: 'TX_STOCK_TRANSFER',
            date: 'not-a-date',
            security_id: 'security-1',
          },
          'stock-transfer-earlier-cid': {
            id: 'tx-earlier',
            object_type: 'TX_STOCK_TRANSFER',
            date: '2025-01-01',
            security_id: 'security-1',
          },
        };
        return { data: transactionsByContractId[contractId], contractId };
      });

      const logs: string[] = [];
      const manifest = await extractCantonOcfManifest(mockClient, state, {
        failOnReadErrors: false,
        logger: (msg: string) => logs.push(msg),
      });

      expect(manifest.transactions.map((transaction) => transaction.id)).toEqual(['tx-earlier', 'tx-later']);
      expect(logs.some((l) => l.includes('Failed to fetch stockTransfer/tx-invalid [schema]'))).toBe(true);
      expect(logs.some((l) => l.includes('Continuing with partial manifest because failOnReadErrors=false'))).toBe(
        true
      );
      expect(getEntityAsOcf).toHaveBeenCalledTimes(3);
    });
  });

  describe('objects the ledger does not return', () => {
    const NOT_FOUND = new Error('HTTP 404: CONTRACT_EVENTS_NOT_FOUND');
    const getEventsByContractId = jest.fn();
    const client = { getEventsByContractId } as unknown as LedgerJsonApiClient;
    const state = stateWithStakeholders(12);

    beforeEach(() => {
      getStakeholderAsOcf.mockImplementation(async (_client: unknown, { contractId }: { contractId: string }) =>
        contractId < 'cid-04' ? Promise.resolve(readStakeholder(contractId)) : Promise.reject(NOT_FOUND)
      );
    });

    it.each([
      [
        'was updated since',
        { archived: { archivedEvent: {} } },
        'stale_cap_table_state',
        'Read the state again and retry.',
      ],
      ['is still active', { created: {} }, 'missing_cap_table_objects', 'They may be pruned, or not visible'],
    ])('names them in one error when the cap table %s', async (_case, anchorEvents, classification, hint) => {
      getEventsByContractId.mockReset().mockResolvedValue(anchorEvents);

      await expect(extractCantonOcfManifest(client, state, { readAs: ['reader'] })).rejects.toMatchObject({
        code: OcpErrorCodes.CONTRACT_NOT_FOUND,
        contractId: 'cap-table-cid',
        classification,
        message:
          'The ledger does not return 8 of the 12 objects that the cap table lists: stakeholder/cid-04, ' +
          `stakeholder/cid-05, stakeholder/cid-06, stakeholder/cid-07, stakeholder/cid-08 and 3 more. ${
            classification === 'stale_cap_table_state' ? 'The cap table was updated after its state was read. ' : ''
          }${hint}${classification === 'stale_cap_table_state' ? '' : ' to the reading parties.'}`,
      });
      expect(getStakeholderAsOcf).toHaveBeenCalledTimes(12);
      expect(getEventsByContractId).toHaveBeenCalledTimes(1);
      expect(getEventsByContractId).toHaveBeenCalledWith({ contractId: 'cap-table-cid', readAs: ['reader'] });
    });

    it('still names them when the cap table cannot be read either', async () => {
      getEventsByContractId.mockReset().mockRejectedValue(new Error('HTTP 503'));

      await expect(extractCantonOcfManifest(client, state)).rejects.toMatchObject({
        code: OcpErrorCodes.CONTRACT_NOT_FOUND,
        classification: 'missing_cap_table_objects',
        context: expect.objectContaining({ missingCount: 8, totalCount: 12, capTableActive: 'unknown' }),
      });
    });

    it('lists them, and any other object skipped, in a partial report', async () => {
      getEventsByContractId.mockReset();
      getStakeholderAsOcf.mockImplementation((_client: unknown, { contractId }: { contractId: string }) => {
        if (contractId === 'cid-02') throw NOT_FOUND;
        if (contractId === 'cid-07') throw new Error('Schema mismatch in stakeholder create argument');
        return readStakeholder(contractId);
      });

      const { manifest, skipped } = await extractCantonOcfManifestWithReport(client, state, {
        failOnReadErrors: false,
      });

      expect(manifest.stakeholders).toHaveLength(10);
      expect(skipped).toEqual([
        {
          entityType: 'stakeholder',
          objectId: 'cid-02',
          contractId: 'cid-02',
          reason: 'not_found',
          message: NOT_FOUND.message,
        },
        expect.objectContaining({ objectId: 'cid-07', reason: 'schema' }),
      ]);
      expect(getEventsByContractId).not.toHaveBeenCalled();
    });
  });

  describe('reading a large book', () => {
    /** A read that ends when the test says so. */
    function holdReads() {
      const pending = new Map<string, () => void>();
      getStakeholderAsOcf.mockImplementation(
        async (_client: unknown, { contractId }: { contractId: string }) =>
          new Promise((resolve) => {
            pending.set(contractId, () => {
              pending.delete(contractId);
              resolve(readStakeholder(contractId));
            });
          })
      );
      return pending;
    }
    const nextTurn = async () => new Promise((resolve) => setImmediate(resolve));

    it('reads a bounded number at a time and keeps the cap table order, whichever read ends first', async () => {
      const pending = holdReads();
      const progress: Array<{ completed: number; total: number }> = [];
      const extraction = extractCantonOcfManifest(mockClient, stateWithStakeholders(12), {
        concurrency: 4,
        onProgress: (value) => progress.push(value),
      });

      let mostPending = 0;
      while (progress.length < 12) {
        mostPending = Math.max(mostPending, pending.size);
        [...pending.values()].pop()?.();
        await nextTurn();
      }

      expect(mostPending).toBe(4);
      expect((await extraction).stakeholders.map(({ id }) => id)).toEqual(stakeholderIds(12));
      expect(progress).toEqual(stakeholderIds(12).map((_id, index) => ({ completed: index + 1, total: 12 })));
    });

    it('reads 10 at a time by default', async () => {
      const pending = holdReads();
      const extraction = extractCantonOcfManifest(mockClient, stateWithStakeholders(12));

      expect(pending.size).toBe(10);
      while (pending.size > 0) {
        [...pending.values()].forEach((finish) => finish());
        await nextTurn();
      }
      await extraction;
    });

    it('starts no further read after a failure', async () => {
      getStakeholderAsOcf.mockImplementation((_client: unknown, { contractId }: { contractId: string }) => {
        if (contractId === 'cid-02') throw new Error('HTTP 403: permission denied');
        return readStakeholder(contractId);
      });

      await expect(
        extractCantonOcfManifest(mockClient, stateWithStakeholders(12), { concurrency: 1 })
      ).rejects.toMatchObject({ message: 'Failed to fetch stakeholder/cid-02 (auth)' });
      await nextTurn();
      expect(getStakeholderAsOcf).toHaveBeenCalledTimes(3);
    });

    it('rejects with the reason of an aborted signal without waiting for the reads', async () => {
      const pending = holdReads();
      const controller = new AbortController();
      const onProgress = jest.fn();
      const extraction = extractCantonOcfManifest(mockClient, stateWithStakeholders(12), {
        concurrency: 2,
        signal: controller.signal,
        onProgress,
      });
      const reason = new Error('Shutting down');
      controller.abort(reason);

      await expect(extraction).rejects.toBe(reason);
      [...pending.values()].forEach((finish) => finish());
      await nextTurn();
      expect(getStakeholderAsOcf).toHaveBeenCalledTimes(2);
      expect(onProgress).not.toHaveBeenCalled();

      await expect(
        extractCantonOcfManifest(mockClient, stateWithStakeholders(1), { signal: controller.signal })
      ).rejects.toBe(reason);
      expect(getStakeholderAsOcf).toHaveBeenCalledTimes(2);
    });

    it('does not wait for the read that explains missing objects when aborted', async () => {
      getStakeholderAsOcf.mockRejectedValue(new Error('HTTP 404: CONTRACT_EVENTS_NOT_FOUND'));
      const controller = new AbortController();
      const reason = new Error('Shutting down');
      const getEventsByContractId = jest.fn(async () => {
        setImmediate(() => controller.abort(reason));
        return new Promise(() => {});
      });

      await expect(
        extractCantonOcfManifest(
          { getEventsByContractId } as unknown as LedgerJsonApiClient,
          stateWithStakeholders(1),
          {
            signal: controller.signal,
          }
        )
      ).rejects.toBe(reason);
      expect(getEventsByContractId).toHaveBeenCalledTimes(1);
    });

    it('ends the wait before a retry when aborted', async () => {
      getStakeholderAsOcf.mockRejectedValue(new Error('HTTP 503: upstream unavailable'));
      const controller = new AbortController();
      const reason = new Error('Shutting down');

      await expect(
        extractCantonOcfManifest(mockClient, stateWithStakeholders(1), {
          signal: controller.signal,
          logger: (message) => {
            if (message.includes('retrying')) setImmediate(() => controller.abort(reason));
          },
        })
      ).rejects.toBe(reason);
      expect(getStakeholderAsOcf).toHaveBeenCalledTimes(1);
    });

    it('stops a partial extraction when reads keep failing for a network reason', async () => {
      getStakeholderAsOcf.mockRejectedValue(new Error('connect ECONNREFUSED 127.0.0.1:3975'));

      await expect(
        extractCantonOcfManifestWithReport(mockClient, stateWithStakeholders(12), {
          failOnReadErrors: false,
          concurrency: 3,
          maxConsecutiveNetworkFailures: 3,
        })
      ).rejects.toMatchObject({
        code: OcpErrorCodes.CONNECTION_FAILED,
        classification: 'network',
        message: expect.stringMatching(/^Stopped after 3 reads in a row failed\. Failed to fetch stakeholder\/cid-0\d/),
      });
      // Three objects with one retry each, and the two that the workers took up before the third failure
      expect(getStakeholderAsOcf).toHaveBeenCalledTimes(8);
    });

    it('survives a blip that fails every read under way, at the default concurrency', async () => {
      getStakeholderAsOcf.mockImplementation((_client: unknown, { contractId }: { contractId: string }) => {
        if (contractId < 'cid-10') throw new Error('HTTP 503: upstream unavailable');
        return readStakeholder(contractId);
      });

      const { manifest, skipped } = await extractCantonOcfManifestWithReport(mockClient, stateWithStakeholders(20), {
        failOnReadErrors: false,
      });

      expect(manifest.stakeholders.map(({ id }) => id)).toEqual(stakeholderIds(20).slice(10));
      expect(skipped.map(({ objectId }) => objectId)).toEqual(stakeholderIds(10));
    });

    it('stops a partial extraction by default when three rounds of reads fail', async () => {
      getStakeholderAsOcf.mockRejectedValue(new Error('HTTP 503: upstream unavailable'));

      await expect(
        extractCantonOcfManifest(mockClient, stateWithStakeholders(20), { failOnReadErrors: false, concurrency: 2 })
      ).rejects.toMatchObject({ message: expect.stringMatching(/^Stopped after 6 reads in a row failed\./) });
    }, 15_000);

    it('stops a partial extraction when every object of a small book fails for a network reason', async () => {
      let lastFailure = 'HTTP 503: upstream unavailable';
      getStakeholderAsOcf.mockImplementation((_client: unknown, { contractId }: { contractId: string }) => {
        throw new Error(contractId === 'cid-03' ? lastFailure : 'HTTP 503: upstream unavailable');
      });
      const extraction = async () =>
        extractCantonOcfManifestWithReport(mockClient, stateWithStakeholders(4), { failOnReadErrors: false });

      await expect(extraction()).rejects.toMatchObject({
        code: OcpErrorCodes.CONNECTION_FAILED,
        classification: 'network',
        message: expect.stringMatching(/^Stopped after 4 reads in a row failed\./),
      });

      // Any other answer shows that the ledger is there.
      lastFailure = 'HTTP 404: CONTRACT_EVENTS_NOT_FOUND';
      expect((await extraction()).skipped).toHaveLength(4);
    }, 15_000);

    it.each<[string, () => unknown]>([
      [
        'throw',
        () => {
          throw new Error('The stream is closed');
        },
      ],
      ['reject', async () => Promise.reject(new Error('The stream is closed'))],
    ])('ignores progress and log hooks that %s', async (_case, hook) => {
      getStakeholderAsOcf.mockImplementation((_client: unknown, { contractId }: { contractId: string }) => {
        if (contractId === 'cid-01') throw new Error('HTTP 404: CONTRACT_EVENTS_NOT_FOUND');
        return readStakeholder(contractId);
      });

      const manifest = await extractCantonOcfManifest(mockClient, stateWithStakeholders(3), {
        failOnReadErrors: false,
        logger: hook,
        onProgress: hook,
      });

      expect(manifest.stakeholders).toHaveLength(2);
    });

    it.each<[string, () => unknown, string[]]>([
      ['a successful read', () => readStakeholder('cid-01'), ['network', 'network']],
      [
        'any other failure',
        () => {
          throw new Error('HTTP 404: CONTRACT_EVENTS_NOT_FOUND');
        },
        ['network', 'not_found', 'network'],
      ],
    ])('starts the count of network failures again after %s', async (_case, secondRead, reasons) => {
      getStakeholderAsOcf.mockImplementation((_client: unknown, { contractId }: { contractId: string }) => {
        if (contractId === 'cid-01') return secondRead();
        throw new Error('connect ECONNREFUSED 127.0.0.1:3975');
      });

      const { skipped } = await extractCantonOcfManifestWithReport(mockClient, stateWithStakeholders(3), {
        failOnReadErrors: false,
        concurrency: 1,
        maxConsecutiveNetworkFailures: 2,
      });

      expect(skipped.map(({ reason }) => reason)).toEqual(reasons);
    });

    it.each<ExtractCantonOcfOptions>([
      { concurrency: 0 },
      { concurrency: 1.5 },
      { maxConsecutiveNetworkFailures: Number.NaN },
    ])('refuses %j', async (options) => {
      await expect(extractCantonOcfManifest(mockClient, stateWithStakeholders(1), options)).rejects.toMatchObject({
        code: OcpErrorCodes.OUT_OF_RANGE,
        fieldPath: Object.keys(options)[0],
      });
      expect(getStakeholderAsOcf).not.toHaveBeenCalled();
    });
  });

  it('refuses an entity type that it cannot place in the manifest', async () => {
    const state = buildCapTableState({
      contractIds: new Map([['newThing' as OcfEntityType, new Map([['thing-1', 'thing-cid-1']])]]),
    });

    await expect(extractCantonOcfManifest(mockClient, state)).rejects.toMatchObject({
      code: OcpErrorCodes.SCHEMA_MISMATCH,
      message: 'Failed to fetch newThing/thing-1 (schema)',
    });
  });

  describe('empty state', () => {
    it('should return empty manifest when no issuerContractId and no contractIds', async () => {
      const state = buildCapTableState();

      const manifest = await extractCantonOcfManifest(mockClient, state);

      expect(getIssuerAsOcf).not.toHaveBeenCalled();
      expect(manifest.issuer).toBeNull();
      expect(manifest.stakeholders).toEqual([]);
      expect(manifest.transactions).toEqual([]);
    });
  });
});
