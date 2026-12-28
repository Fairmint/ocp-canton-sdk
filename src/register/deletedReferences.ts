import type { UpdateOperation } from '../types/register';
import { createdRecords, ISSUANCE_TYPES, referencesOf, type NamedRecord, type RecordName } from './references';
import type { RegisterIndex } from './registerIndex';

/** A record that an update leaves naming one it deletes. */
export interface OrphanedReference {
  from: RecordName;
  to: RecordName;
}

const keyOf = ({ entityType, objectId }: RecordName): string => JSON.stringify([entityType, objectId]);

const nameOf = ({ entityType, data }: NamedRecord): RecordName => ({
  entityType,
  objectId: (data as { id: string }).id,
});

/**
 * The records that an update leaves naming one it deletes. The ledger keeps count of what names a security, but cannot list what names a record, so it accepts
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
  if (deleted.size === 0) return [];

  const left = [...written.values()];
  for (const record of index.records()) {
    const key = keyOf(record);
    if (record.data !== null && !deleted.has(key) && !written.has(key)) {
      left.push({ entityType: record.entityType, data: record.data });
    }
  }
  const isLeft = (name: RecordName): boolean =>
    !deleted.has(keyOf(name)) && (written.has(keyOf(name)) || index.record(name.entityType, name.objectId) !== null);
  return left.flatMap((record) => {
    const { records, issuanceIds } = referencesOf(record.entityType, record.data);
    // A financing names no type, so another issuance with the ID still satisfies it
    const issuances = issuanceIds.flatMap((objectId) => {
      const named = [...ISSUANCE_TYPES].map((entityType) => ({ entityType, objectId }));
      return named.some(isLeft) ? [] : named;
    });
    return [...records, ...issuances]
      .filter((name) => deleted.has(keyOf(name)))
      .map((to) => ({ from: nameOf(record), to }));
  });
}
