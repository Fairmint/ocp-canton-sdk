/**
 * Merge the deprecated `current_relationship` into `current_relationships`, the only one of the two the contract stores.
 *
 * The array is kept as given, in its order and with its repeats. A legacy value that a non-empty array lacks is
 * appended rather than lost. An explicit empty array stays empty and the legacy value is dropped: the current field says
 * that the stakeholder has no relationship, which overrules the deprecated one.
 */
export function mergeStakeholderRelationships<Relationship extends string>(
  relationships: readonly Relationship[] | null | undefined,
  legacyRelationship: Relationship | null | undefined
): Relationship[] {
  if (!legacyRelationship) return [...(relationships ?? [])];
  if (!relationships) return [legacyRelationship];
  if (relationships.length === 0 || relationships.includes(legacyRelationship)) return [...relationships];
  return [...relationships, legacyRelationship];
}
