/**
 * Merge the deprecated `current_relationship` into `current_relationships`, the only one of the two the contract stores.
 *
 * The array is kept as given, in its order and with its repeats. A legacy value that the array lacks is appended rather
 * than lost, to an empty array too: OCF does not say that an empty array overrules the deprecated field.
 */
export function mergeStakeholderRelationships<Relationship extends string>(
  relationships: readonly Relationship[] | null | undefined,
  legacyRelationship: Relationship | null | undefined
): Relationship[] {
  if (!legacyRelationship) return [...(relationships ?? [])];
  if (!relationships) return [legacyRelationship];
  if (relationships.includes(legacyRelationship)) return [...relationships];
  return [...relationships, legacyRelationship];
}
