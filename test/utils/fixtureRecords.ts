import * as fs from 'fs';
import * as path from 'path';
import { OcpError } from '../../src/errors';
import { ENTITY_OBJECT_TYPE_MAP } from '../../src/functions/OpenCapTable/capTable/batchTypes';
import type { OcfEntityType } from '../../src/functions/OpenCapTable/capTable/entityTypes';
import { normalizeObjectType } from '../../src/utils/planSecurityAliases';
import { writeToLedgerData } from './ledgerRoundTrip';

export type OcfRecord = Record<string, unknown>;

export interface FixtureRecord {
  /** The file, for a failure message */
  name: string;
  record: OcfRecord;
}

const FIXTURES_DIR = path.join(__dirname, '../fixtures');
const ENTITY_TYPE_BY_OBJECT_TYPE = new Map(
  Object.entries(ENTITY_OBJECT_TYPE_MAP).map(([entityType, objectType]) => [
    objectType as string,
    entityType as OcfEntityType,
  ])
);

function jsonFiles(directory: string): string[] {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) return jsonFiles(file);
    return entry.name.endsWith('.json') ? [file] : [];
  });
}

/** The ledger record for an object, or `undefined` when the SDK refuses to write it. */
export function tryWriteToLedgerData(entityType: OcfEntityType, source: OcfRecord): OcfRecord | undefined {
  try {
    return writeToLedgerData(entityType, source);
  } catch (error) {
    if (error instanceof OcpError) return undefined;
    throw error;
  }
}

/** Every fixture object that the SDK can write, by entity type. */
export function loadFixtureRecords(): Map<OcfEntityType, FixtureRecord[]> {
  const records = new Map<OcfEntityType, FixtureRecord[]>();
  for (const directory of ['production', 'synthetic']) {
    for (const file of jsonFiles(path.join(FIXTURES_DIR, directory))) {
      const { _source, ...record } = JSON.parse(fs.readFileSync(file, 'utf-8')) as OcfRecord;
      const entityType = ENTITY_TYPE_BY_OBJECT_TYPE.get(normalizeObjectType(record.object_type as string));
      if (entityType === undefined) throw new Error(`No entity type for ${file}`);
      if (tryWriteToLedgerData(entityType, record) === undefined) continue;
      const name = path.relative(FIXTURES_DIR, file);
      records.set(entityType, [...(records.get(entityType) ?? []), { name, record }]);
    }
  }
  return records;
}
