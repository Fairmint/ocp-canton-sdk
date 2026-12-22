/**
 * Replication must submit an edit exactly when the ledger record would change. An edit too few hides a difference; one
 * too many aborts the whole batch, because the v34 contract refuses an edit that changes nothing.
 */

import * as fs from 'fs';
import * as path from 'path';
import { isDeepStrictEqual } from 'util';
import { OcpError } from '../../src/errors';
import { ENTITY_OBJECT_TYPE_MAP } from '../../src/functions/OpenCapTable/capTable/batchTypes';
import type { OcfEntityType } from '../../src/functions/OpenCapTable/capTable/entityTypes';
import { normalizeObjectType } from '../../src/utils/planSecurityAliases';
import { readFromLedgerData, replicationEdits, writeToLedgerData } from '../utils/ledgerRoundTrip';

type OcfRecord = Record<string, unknown>;
type LeafPath = ReadonlyArray<string | number>;

const FIXTURES_DIR = path.join(__dirname, '../fixtures');
const ENTITY_TYPE_BY_OBJECT_TYPE = new Map(
  Object.entries(ENTITY_OBJECT_TYPE_MAP).map(([entityType, objectType]) => [
    objectType as string,
    entityType as OcfEntityType,
  ])
);

/** Texts and decimals that a loose comparison confuses with one another, and dates. */
const REPLACEMENTS = [
  '7',
  '007',
  '7.0',
  ' 7',
  '7 ',
  '+7',
  '0x7',
  '7e0',
  '0.7',
  '.7',
  '9007199254740992',
  '9007199254740993',
  '10000000000.0000000001',
  '2024-01-15',
  '2024-01-15T00:00:00.000Z',
  'Text ',
  'Text',
  '   ',
];

function fixtureFiles(directory: string): string[] {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) return fixtureFiles(file);
    return entry.name.endsWith('.json') ? [file] : [];
  });
}

function loadRecords(): Map<OcfEntityType, Array<[string, OcfRecord]>> {
  const records = new Map<OcfEntityType, Array<[string, OcfRecord]>>();
  for (const directory of ['production', 'synthetic']) {
    for (const file of fixtureFiles(path.join(FIXTURES_DIR, directory))) {
      const { _source, ...record } = JSON.parse(fs.readFileSync(file, 'utf-8')) as OcfRecord;
      const entityType = ENTITY_TYPE_BY_OBJECT_TYPE.get(normalizeObjectType(record.object_type as string));
      if (entityType === undefined) throw new Error(`No entity type for ${file}`);
      if (tryWrite(entityType, record) === undefined) continue;
      records.set(entityType, [...(records.get(entityType) ?? []), [path.relative(FIXTURES_DIR, file), record]]);
    }
  }
  return records;
}

function stringLeaves(value: unknown, prefix: LeafPath = []): LeafPath[] {
  if (typeof value === 'string') return [prefix];
  if (Array.isArray(value)) return value.flatMap((item, index) => stringLeaves(item, [...prefix, index]));
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, item]) => stringLeaves(item, [...prefix, key]));
}

function replaceAt(value: unknown, [head, ...rest]: LeafPath, replacement: string): unknown {
  if (head === undefined) return replacement;
  if (Array.isArray(value)) {
    return value.map((item: unknown, index) => (index === head ? replaceAt(item, rest, replacement) : item));
  }
  const record = value as OcfRecord;
  return { ...record, [head]: replaceAt(record[head], rest, replacement) };
}

/** The ledger record for an object, or `undefined` when the SDK refuses to write it. */
function tryWrite(entityType: OcfEntityType, source: OcfRecord): OcfRecord | undefined {
  try {
    return writeToLedgerData(entityType, source);
  } catch (error) {
    if (error instanceof OcpError) return undefined;
    throw error;
  }
}

const RECORDS = loadRecords();

test('the fixtures cover every entity type', () => {
  expect([...RECORDS.keys()].sort()).toEqual([...ENTITY_TYPE_BY_OBJECT_TYPE.values()].sort());
});

test.each([...RECORDS])(
  '%s: a source value that changes the ledger record is one edit, any other is none',
  (...args) => {
    const [entityType, records] = args;
    const wrong: string[] = [];
    let compared = 0;
    let changed = 0;

    for (const [name, original] of records) {
      // The id is the identity the diff matches on, so a changed one is a create and a delete.
      for (const leaf of stringLeaves(original).filter(([field]) => field !== 'id' && field !== 'object_type')) {
        const written = REPLACEMENTS.flatMap((replacement) => {
          const source = replaceAt(original, leaf, replacement) as OcfRecord;
          const ledgerData = tryWrite(entityType, source);
          if (ledgerData === undefined) return [];
          return [{ replacement, source, ledgerData, readBack: readFromLedgerData(entityType, ledgerData) }];
        });

        for (const a of written) {
          for (const b of written) {
            const expected = isDeepStrictEqual(a.ledgerData, b.ledgerData) ? 0 : 1;
            compared += 1;
            changed += expected;
            if (replicationEdits(entityType, a.source, b.readBack) !== expected) {
              wrong.push(
                `${name} ${leaf.join('.')}: source ${a.replacement}, ledger ${b.replacement}, want ${expected}`
              );
            }
          }
        }
      }
    }

    expect(wrong).toEqual([]);
    expect(compared).toBeGreaterThan(changed);
    expect(changed).toBeGreaterThan(0);
  }
);
