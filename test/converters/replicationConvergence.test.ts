/**
 * Replication must submit an edit exactly when the ledger record would change. An edit too few hides a difference; one
 * too many aborts the whole batch, because the contract refuses an edit that changes nothing.
 */

import { isDeepStrictEqual } from 'util';
import { ENTITY_OBJECT_TYPE_MAP } from '../../src/functions/OpenCapTable/capTable/batchTypes';
import { isOcfEditableEntityType, type OcfEntityType } from '../../src/functions/OpenCapTable/capTable/entityTypes';
import { loadFixtureRecords, tryWriteToLedgerData, type OcfRecord } from '../utils/fixtureRecords';
import { readFromLedgerData, replicationEdits } from '../utils/ledgerRoundTrip';

type LeafPath = ReadonlyArray<string | number>;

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
  '0.70000000001',
  '7.00000000000',
  '2024-01-15',
  '2024-01-15T00:00:00.000Z',
  'Text ',
  'Text',
  '   ',
];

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

const RECORDS = loadFixtureRecords();

test('the fixtures cover every entity type that replication writes', () => {
  const written = (Object.keys(ENTITY_OBJECT_TYPE_MAP) as OcfEntityType[]).filter(isOcfEditableEntityType);
  expect([...RECORDS.keys()].sort()).toEqual(written.sort());
});

test.each([...RECORDS])(
  '%s: a source value that changes the ledger record is one edit, any other is none',
  (...args) => {
    const [entityType, records] = args;
    const wrong: string[] = [];
    let compared = 0;
    let changed = 0;

    for (const { name, record: original } of records) {
      // The id is the identity the diff matches on, so a changed one is a create and a delete.
      for (const leaf of stringLeaves(original).filter(([field]) => field !== 'id' && field !== 'object_type')) {
        const written = REPLACEMENTS.flatMap((replacement) => {
          const source = replaceAt(original, leaf, replacement) as OcfRecord;
          const ledgerData = tryWriteToLedgerData(entityType, source);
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
