export * from './buildCapTableCommand';
export * from './types';

// Archive operations
export {
  archiveCapTable,
  buildArchiveCapTableCommand,
  type ArchiveCapTableParams,
  type ArchiveCapTableResult,
} from './archiveCapTable';
export {
  archiveFullCapTable,
  getSystemOperatorPartyId,
  type ArchiveCapTableEntities,
  type ArchiveFullCapTableOptions,
  type ArchiveFullCapTableResult,
} from './archiveFullCapTable';

// Batch API exports
export * from './batchTypes';
export {
  V34_MAX_OBJECTS,
  V34_MAX_VIEW_BYTES,
  V34_WARN_OBJECTS,
  assertCapTableCapacity,
  assessCapTableCapacity,
  countCapTableObjects,
  type CapTableCapacity,
  type CapTableCapacityOptions,
  type CapTableChange,
} from './capacity';
export {
  CapTableBatch,
  buildUpdateCapTableCommand,
  type BatchItemDetails,
  type BatchItemMeta,
  type CapTableBatchCapacityCheck,
  type CapTableBatchParams,
} from './CapTableBatch';
export { buildOcfCreateData, buildOcfDeleteData, buildOcfEditData } from './generatedBatchOperations';
export { convertToDaml } from './ocfToDaml';
export { planCapTableCreateBatches, type PlanCreateBatchesOptions, type PlannedCreateBatch } from './planCreateBatches';

// DAML to OCF conversion (read operations)
export {
  ENTITY_DATA_FIELD_MAP,
  convertToOcf,
  decodeDamlEntityData,
  extractCreateArgument,
  extractEntityData,
  getEntityAsOcf,
  type GetEntityAsOcfResult,
  type SupportedOcfReadType,
} from './damlToOcf';

// CapTable state reader (for replication)
export { FIELD_TO_ENTITY_TYPE, SECURITY_ID_FIELD_TO_ENTITY_TYPE } from './batchTypes';
export {
  classifyIssuerCapTables,
  getCapTableState,
  type CapTableState,
  type CapTableWithArchiveContext,
  type IssuerCapTableClassification,
  type IssuerCapTableStatus,
} from './getCapTableState';
