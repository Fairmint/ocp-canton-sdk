import type { OcfEntityType } from '../functions/OpenCapTable/capTable/entityTypes';
import type { UpdateOperation } from '../types/register';
import { createdRecords, referencesOf, type NamedRecord, type RecordName } from './references';
import type { RegisterIndex } from './registerIndex';

/** A record that an update leaves naming one it deletes. */
export interface OrphanedReference {
  from: RecordName;
  to: RecordName;
}

/** What other records name by ID. The ledger keeps count of what names a security, but not of what names these. */
const NAMED_TYPES: ReadonlySet<OcfEntityType> = new Set<OcfEntityType>([
  'stakeholder',
  'stockClass',
  'stockClassSplit',
  'stockLegendTemplate',
  'stockPlan',
  'vestingTerms',
]);

const keyOf = ({ entityType, objectId }: RecordName): string => JSON.stringify([entityType, objectId]);

const nameOf = ({ entityType, data }: NamedRecord): RecordName => ({
  entityType,
  objectId: (data as { id: string }).id,
});

/**
 * The records that an update leaves naming one it deletes. The ledger cannot list what names a record, so it accepts
 * the delete. An index without record data (`retainPayloads: false`) only shows what the update itself writes.
 */
export function findOrphanedReferences(
  index: RegisterIndex,
  operations: readonly UpdateOperation[]
): OrphanedReference[] {
  const deleted = new Set<string>();
  const written = new Map<string, NamedRecord>();
  for (const operation of operations) {
    if (operation.kind === 'delete') {
      const key = keyOf({ entityType: operation.type, objectId: operation.objectId });
      deleted.add(key);
      written.delete(key);
      continue;
    }
    const records =
      operation.kind === 'edit' ? [{ entityType: operation.type, data: operation.data }] : createdRecords(operation);
    for (const record of records) {
      const key = keyOf(nameOf(record));
      deleted.delete(key);
      written.set(key, record);
    }
  }
  if (![...deleted].some((key) => NAMED_TYPES.has((JSON.parse(key) as [OcfEntityType])[0]))) return [];

  const left = [...written.values()];
  for (const record of index.records()) {
    const key = keyOf(record);
    if (record.data !== null && !deleted.has(key) && !written.has(key)) {
      left.push({ entityType: record.entityType, data: record.data });
    }
  }
  return left.flatMap((record) =>
    referencesOf(record.entityType, record.data)
      .records.filter((name) => deleted.has(keyOf(name)))
      .map((to) => ({ from: nameOf(record), to }))
  );
}
