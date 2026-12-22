/**
 * Replication subpath — sanctioned public surface for OCF replication, verification,
 * extraction, and comparison helpers.
 *
 * Import this subpath when building cap-table replication or verification tooling:
 *
 * ```typescript
 * import {
 *   extractCantonOcfManifest,
 *   computeReplicationDiff,
 *   ocfCompare,
 * } from '@open-captable-protocol/canton/replication';
 * ```
 *
 * Symbols that are part of the core SDK surface (OcpClient, CapTableBatch, entity
 * types, environment, errors, etc.) remain on the root import
 * `@open-captable-protocol/canton` and are NOT re-exported from this subpath.
 * Consumers that need both should import each symbol from its canonical home.
 */

// ── Cap table lifecycle ─────────────────────────────────────────────────────

export { archiveCapTable } from './functions/OpenCapTable/capTable/archiveCapTable';
export { getSystemOperatorPartyId } from './functions/OpenCapTable/capTable/archiveFullCapTable';
export { classifyIssuerCapTables, getCapTableState } from './functions/OpenCapTable/capTable/getCapTableState';

// ── Size and batches of a write (OpenCapTable-v34 only) ─────────────────────

export {
  V34_MAX_OBJECTS,
  V34_MAX_VIEW_BYTES,
  V34_WARN_OBJECTS,
  assertCapTableCapacity,
  assessCapTableCapacity,
  countCapTableObjects,
  type CapTableCapacity,
  type CapTableChange,
} from './functions/OpenCapTable/capTable/capacity';
export {
  planCapTableCreateBatches,
  type PlanCreateBatchesOptions,
  type PlannedCreateBatch,
} from './functions/OpenCapTable/capTable/planCreateBatches';

// ── Batch / registry constants (DAML-registry-derived, consumer-visible) ───

export {
  ENTITY_OBJECT_TYPE_MAP,
  FIELD_TO_ENTITY_TYPE,
  SECURITY_ID_FIELD_TO_ENTITY_TYPE,
} from './functions/OpenCapTable/capTable/batchTypes';

// ── Canton factory ──────────────────────────────────────────────────────────

export {
  createFactory,
  type CreateFactoryParams,
  type CreateFactoryResult,
} from './functions/OpenCapTable/factory/createFactory';

// ── Replication diff ────────────────────────────────────────────────────────

export {
  TRANSACTION_SUBTYPE_MAP,
  buildCantonOcfDataMap,
  computeReplicationDiff,
  getEntityTypeLabel,
  mapCategorizedTypeToEntityType,
  replicationComparison,
  type CantonOcfDataMap,
  type ComputeReplicationDiffOptions,
  type DuplicateSourceItem,
  type IssuerMismatch,
  type ReplicationDiff,
  type ReplicationItem,
  type SecurityIdConflict,
  type SourceReplicationItem,
} from './utils/replicationHelpers';

// ── OCF manifest extraction ─────────────────────────────────────────────────

export {
  countManifestObjects,
  extractCantonOcfManifest,
  extractCantonOcfManifestWithReport,
  sortTransactions,
  type ExtractCantonOcfOptions,
  type ExtractionProgress,
  type OcfExtractionReport,
  type OcfManifest,
  type SkippedCantonObject,
} from './utils/cantonOcfExtractor';

// ── OCF comparison and diff ─────────────────────────────────────────────────

export {
  DEFAULT_DEPRECATED_FIELDS,
  DEFAULT_INTERNAL_FIELDS,
  SCHEMA_DEFAULT_EQUIVALENCE_RULES,
  createOcfMismatchError,
  diffOcfObjects,
  isOcfMismatchError,
  isSchemaDefaultEquivalent,
  isSchemaDefaultEquivalentWithContext,
  ocfCompare,
  ocfDeepEqual,
  stripInternalFields,
  type OcfComparisonOptions,
  type OcfComparisonResult,
  type OcfMismatchError,
  type SchemaDefaultEquivalencePathMatcher,
  type SchemaDefaultEquivalenceRule,
} from './utils/ocfComparison';

// ── Type/object-type normalisation ──────────────────────────────────────────

export { normalizeEntityType, normalizeObjectType, normalizeOcfData } from './utils/planSecurityAliases';

// ── OCF schema parsing ──────────────────────────────────────────────────────

export { getOcfSchema, parseOcfEntityInput, parseOcfObject } from './utils/ocfZodSchemas';

// ── Human-readable labels ───────────────────────────────────────────────────

export { getOcfTypeLabel } from './utils/ocfHelpers';

// ── Template identity helpers ───────────────────────────────────────────────

export { matchesTemplateIdentity } from './utils/templateIdentity';
