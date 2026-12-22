/**
 * Write an OCF object through the generated DAML codec, read it back, and diff it the way replication does, without a
 * ledger.
 */

import type { OcfEntityType } from '../../src/functions/OpenCapTable/capTable/batchTypes';
import { convertToOcf, decodeDamlEntityData } from '../../src/functions/OpenCapTable/capTable/damlToOcf';
import { buildOcfEditData } from '../../src/functions/OpenCapTable/capTable/generatedBatchOperations';
import { diffOcfObjects } from '../../src/utils/ocfComparison';
import { normalizeOcfData } from '../../src/utils/planSecurityAliases';
import { computeReplicationDiff } from '../../src/utils/replicationHelpers';

type OcfRecord = Record<string, unknown>;

/** The DAML record the SDK would submit for this object. */
export function writeToLedgerData(entityType: OcfEntityType, source: OcfRecord): OcfRecord {
  const operation = buildOcfEditData(...([entityType, source] as unknown as Parameters<typeof buildOcfEditData>));
  return operation.value as unknown as OcfRecord;
}

/** The OCF object the SDK reads for a DAML record. */
export function readFromLedgerData(entityType: OcfEntityType, ledgerData: OcfRecord): OcfRecord {
  return convertToOcf(entityType, decodeDamlEntityData(entityType, ledgerData)) as unknown as OcfRecord;
}

/** How many edits replication would submit for this source object while the ledger holds `ledgerObject`. */
export function replicationEdits(entityType: OcfEntityType, source: OcfRecord, ledgerObject: OcfRecord): number {
  const id = source.id as string;
  const diff = computeReplicationDiff(
    [{ entityType, data: source }],
    {
      capTableContractId: 'cap-table',
      issuerContractId: 'issuer',
      entities: new Map([[entityType, new Set([id])]]),
      contractIds: new Map(),
      securityIds: new Map(),
    },
    { cantonOcfData: new Map([[entityType, new Map([[id, ledgerObject]])]]) }
  );
  expect(diff.creates).toEqual([]);
  expect(diff.deletes).toEqual([]);
  return diff.edits.length;
}

/** Write, read back, and require that replication sees the result as equal to the source. Returns the read object. */
export function expectConvergentRoundTrip(entityType: OcfEntityType, source: OcfRecord): OcfRecord {
  const readBack = readFromLedgerData(entityType, writeToLedgerData(entityType, source));
  expect(replicationEdits(entityType, source, readBack)).toBe(0);
  expect(diffOcfObjects(normalizeOcfData(readBack), normalizeOcfData(source))).toEqual([]);
  return readBack;
}
