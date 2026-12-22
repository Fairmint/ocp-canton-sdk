/**
 * Replication helpers for cap table synchronization.
 *
 * Provides utilities for:
 * - Mapping categorized OCF types to SDK entity types
 * - Computing replication diffs between source and Canton state
 * - Human-readable labels for display
 *
 * @module replicationHelpers
 */

import { isOcfLedgerWrittenEntityType, type OcfEntityType } from '../functions/OpenCapTable/capTable/entityTypes';
import type { CantonRecordIndex, CantonSecurityHolder } from '../functions/OpenCapTable/capTable/types';
import type { OcfManifest } from './cantonOcfExtractor';
import {
  DEFAULT_DEPRECATED_FIELDS,
  DEFAULT_INTERNAL_FIELDS,
  ocfCompare,
  ocfDeepEqual,
  type OcfComparisonOptions,
} from './ocfComparison';
import { normalizeObjectType, normalizeOcfData } from './planSecurityAliases';

// Preserve the public utils import path while keeping the protocol-native guard implementation centralized.
export { isOcfEntityType } from '../functions/OpenCapTable/capTable/entityTypes';

// ============================================================================
// Categorized Type Mapping
// ============================================================================

/**
 * Object type mappings shared between DIRECT_TYPE_MAP and OBJECT_SUBTYPE_MAP.
 * These types can be stored either directly (e.g., type='DOCUMENT') or
 * categorized (e.g., type='OBJECT', subtype='DOCUMENT').
 *
 * IMPORTANT: Add new object types here to ensure both direct and categorized
 * formats are supported consistently.
 */
const OBJECT_TYPES: Record<string, OcfEntityType> = {
  DOCUMENT: 'document',
  FINANCING: 'financing',
  VESTING_TERMS: 'vestingTerms',
  STOCK_LEGEND_TEMPLATE: 'stockLegendTemplate',
  VALUATION: 'valuation',
};

/**
 * Direct category type to OcfEntityType mappings.
 * These types use the category directly as the type identifier.
 *
 * Note: Some databases store object types directly (DOCUMENT, VESTING_TERMS, etc.)
 * rather than using the OBJECT category with subtypes. Both formats are supported.
 */
const DIRECT_TYPE_MAP: Record<string, OcfEntityType> = {
  // Core entity types
  ISSUER: 'issuer',
  STAKEHOLDER: 'stakeholder',
  STOCK_CLASS: 'stockClass',
  STOCK_PLAN: 'stockPlan',
  // Object types (some DBs store these directly instead of OBJECT/subtype)
  ...OBJECT_TYPES,
};

/**
 * OBJECT subtype to OcfEntityType mappings.
 * These use category='OBJECT' with the actual type in the subtype field.
 */
const OBJECT_SUBTYPE_MAP: Record<string, OcfEntityType> = {
  ...OBJECT_TYPES,
};

/**
 * TRANSACTION subtype to OcfEntityType mappings.
 * These use category='TRANSACTION' with the actual type in the subtype field.
 * Subtypes use TX_ prefix with UPPER_SNAKE_CASE, SDK uses camelCase.
 *
 * Exported so that other modules can derive the inverse mapping programmatically
 * rather than maintaining duplicate data.
 */
export const TRANSACTION_SUBTYPE_MAP: Record<string, OcfEntityType> = {
  // Stock Transactions (9 types)
  TX_STOCK_ISSUANCE: 'stockIssuance',
  TX_STOCK_CANCELLATION: 'stockCancellation',
  TX_STOCK_TRANSFER: 'stockTransfer',
  TX_STOCK_ACCEPTANCE: 'stockAcceptance',
  TX_STOCK_CONVERSION: 'stockConversion',
  TX_STOCK_REPURCHASE: 'stockRepurchase',
  TX_STOCK_REISSUANCE: 'stockReissuance',
  TX_STOCK_RETRACTION: 'stockRetraction',
  TX_STOCK_CONSOLIDATION: 'stockConsolidation',

  // Equity Compensation (8 types)
  TX_EQUITY_COMPENSATION_ISSUANCE: 'equityCompensationIssuance',
  TX_EQUITY_COMPENSATION_CANCELLATION: 'equityCompensationCancellation',
  TX_EQUITY_COMPENSATION_TRANSFER: 'equityCompensationTransfer',
  TX_EQUITY_COMPENSATION_ACCEPTANCE: 'equityCompensationAcceptance',
  TX_EQUITY_COMPENSATION_EXERCISE: 'equityCompensationExercise',
  TX_EQUITY_COMPENSATION_RELEASE: 'equityCompensationRelease',
  TX_EQUITY_COMPENSATION_REPRICING: 'equityCompensationRepricing',
  TX_EQUITY_COMPENSATION_RETRACTION: 'equityCompensationRetraction',

  // Convertibles (6 types)
  TX_CONVERTIBLE_ISSUANCE: 'convertibleIssuance',
  TX_CONVERTIBLE_CANCELLATION: 'convertibleCancellation',
  TX_CONVERTIBLE_TRANSFER: 'convertibleTransfer',
  TX_CONVERTIBLE_ACCEPTANCE: 'convertibleAcceptance',
  TX_CONVERTIBLE_CONVERSION: 'convertibleConversion',
  TX_CONVERTIBLE_RETRACTION: 'convertibleRetraction',

  // Warrants (6 types)
  TX_WARRANT_ISSUANCE: 'warrantIssuance',
  TX_WARRANT_CANCELLATION: 'warrantCancellation',
  TX_WARRANT_TRANSFER: 'warrantTransfer',
  TX_WARRANT_ACCEPTANCE: 'warrantAcceptance',
  TX_WARRANT_EXERCISE: 'warrantExercise',
  TX_WARRANT_RETRACTION: 'warrantRetraction',

  // Stock Class Adjustments (4 types)
  TX_STOCK_CLASS_AUTHORIZED_SHARES_ADJUSTMENT: 'stockClassAuthorizedSharesAdjustment',
  TX_STOCK_CLASS_CONVERSION_RATIO_ADJUSTMENT: 'stockClassConversionRatioAdjustment',
  TX_STOCK_CLASS_SPLIT: 'stockClassSplit',
  TX_ISSUER_AUTHORIZED_SHARES_ADJUSTMENT: 'issuerAuthorizedSharesAdjustment',

  // Stock Plan Events (2 types)
  TX_STOCK_PLAN_POOL_ADJUSTMENT: 'stockPlanPoolAdjustment',
  TX_STOCK_PLAN_RETURN_TO_POOL: 'stockPlanReturnToPool',

  // Vesting Events (3 types)
  TX_VESTING_ACCELERATION: 'vestingAcceleration',
  TX_VESTING_EVENT: 'vestingEvent',
  TX_VESTING_START: 'vestingStart',

  // Stakeholder Events (2 types)
  CE_STAKEHOLDER_RELATIONSHIP: 'stakeholderRelationshipChangeEvent',
  CE_STAKEHOLDER_STATUS: 'stakeholderStatusChangeEvent',

  // Holds (2 types, Fairmint OCF extension): written by the register itself, never by replication
  TX_STOCK_HOLD: 'stockHold',
  TX_STOCK_HOLD_CANCELLATION: 'stockHoldCancellation',
};

/** Read only mappings owned by the registry object, never inherited prototype properties. */
function getOwnEntityType(mapping: Readonly<Record<string, OcfEntityType>>, key: string): OcfEntityType | undefined {
  return Object.prototype.hasOwnProperty.call(mapping, key) ? mapping[key] : undefined;
}

/**
 * Map categorized OCF type/subtype to OcfEntityType.
 *
 * OCF data may be organized into categories:
 * - Direct types: STAKEHOLDER, STOCK_CLASS, STOCK_PLAN as the category
 * - Object subtypes: category='OBJECT', actual type in subtype
 * - Transaction subtypes: category='TRANSACTION', actual type in subtype (TX_ prefix)
 *
 * @param categoryType - The OCF category (STAKEHOLDER, OBJECT, TRANSACTION, etc.)
 * @param subtype - The subtype for OBJECT and TRANSACTION categories
 * @returns The corresponding OcfEntityType, or null if not supported
 *
 * @example
 * ```typescript
 * mapCategorizedTypeToEntityType('STAKEHOLDER', null); // 'stakeholder'
 * mapCategorizedTypeToEntityType('DOCUMENT', null); // 'document' (direct type)
 * mapCategorizedTypeToEntityType('OBJECT', 'DOCUMENT'); // 'document' (categorized)
 * mapCategorizedTypeToEntityType('TRANSACTION', 'TX_STOCK_ISSUANCE'); // 'stockIssuance'
 * ```
 */
export function mapCategorizedTypeToEntityType(categoryType: string, subtype: string | null): OcfEntityType | null {
  // Direct mappings
  const directType = getOwnEntityType(DIRECT_TYPE_MAP, categoryType);
  if (directType !== undefined) {
    return directType;
  }

  // Object subtypes
  if (categoryType === 'OBJECT' && subtype) {
    return getOwnEntityType(OBJECT_SUBTYPE_MAP, subtype) ?? null;
  }

  // Transaction subtypes
  if (categoryType === 'TRANSACTION' && subtype) {
    return getOwnEntityType(TRANSACTION_SUBTYPE_MAP, subtype) ?? null;
  }

  return null;
}

// ============================================================================
// Human-Readable Labels
// ============================================================================

/**
 * Human-readable labels for each entity type: [singular, plural].
 */
const ENTITY_TYPE_LABELS: Record<OcfEntityType, [string, string]> = {
  // Core Objects (8 types)
  issuer: ['Issuer', 'Issuers'], // edit-only, not in CapTable maps
  stakeholder: ['Stakeholder', 'Stakeholders'],
  stockClass: ['Stock Class', 'Stock Classes'],
  stockPlan: ['Stock Plan', 'Stock Plans'],
  vestingTerms: ['Vesting Terms', 'Vesting Terms'],
  stockLegendTemplate: ['Stock Legend Template', 'Stock Legend Templates'],
  document: ['Document', 'Documents'],
  financing: ['Financing', 'Financings'],
  valuation: ['Valuation', 'Valuations'],

  // Stock Transactions (9 types)
  stockIssuance: ['Stock Issuance', 'Stock Issuances'],
  stockCancellation: ['Stock Cancellation', 'Stock Cancellations'],
  stockTransfer: ['Stock Transfer', 'Stock Transfers'],
  stockAcceptance: ['Stock Acceptance', 'Stock Acceptances'],
  stockConversion: ['Stock Conversion', 'Stock Conversions'],
  stockRepurchase: ['Stock Repurchase', 'Stock Repurchases'],
  stockReissuance: ['Stock Reissuance', 'Stock Reissuances'],
  stockRetraction: ['Stock Retraction', 'Stock Retractions'],
  stockConsolidation: ['Stock Consolidation', 'Stock Consolidations'],

  // Equity Compensation (8 types)
  equityCompensationIssuance: ['Equity Compensation Issuance', 'Equity Compensation Issuances'],
  equityCompensationCancellation: ['Equity Compensation Cancellation', 'Equity Compensation Cancellations'],
  equityCompensationTransfer: ['Equity Compensation Transfer', 'Equity Compensation Transfers'],
  equityCompensationAcceptance: ['Equity Compensation Acceptance', 'Equity Compensation Acceptances'],
  equityCompensationExercise: ['Equity Compensation Exercise', 'Equity Compensation Exercises'],
  equityCompensationRelease: ['Equity Compensation Release', 'Equity Compensation Releases'],
  equityCompensationRepricing: ['Equity Compensation Repricing', 'Equity Compensation Repricings'],
  equityCompensationRetraction: ['Equity Compensation Retraction', 'Equity Compensation Retractions'],

  // Convertibles (6 types)
  convertibleIssuance: ['Convertible Issuance', 'Convertible Issuances'],
  convertibleCancellation: ['Convertible Cancellation', 'Convertible Cancellations'],
  convertibleTransfer: ['Convertible Transfer', 'Convertible Transfers'],
  convertibleAcceptance: ['Convertible Acceptance', 'Convertible Acceptances'],
  convertibleConversion: ['Convertible Conversion', 'Convertible Conversions'],
  convertibleRetraction: ['Convertible Retraction', 'Convertible Retractions'],

  // Warrants (6 types)
  warrantIssuance: ['Warrant Issuance', 'Warrant Issuances'],
  warrantCancellation: ['Warrant Cancellation', 'Warrant Cancellations'],
  warrantTransfer: ['Warrant Transfer', 'Warrant Transfers'],
  warrantAcceptance: ['Warrant Acceptance', 'Warrant Acceptances'],
  warrantExercise: ['Warrant Exercise', 'Warrant Exercises'],
  warrantRetraction: ['Warrant Retraction', 'Warrant Retractions'],

  // Stock Class Adjustments (4 types)
  stockClassAuthorizedSharesAdjustment: [
    'Stock Class Authorized Shares Adjustment',
    'Stock Class Authorized Shares Adjustments',
  ],
  stockClassConversionRatioAdjustment: [
    'Stock Class Conversion Ratio Adjustment',
    'Stock Class Conversion Ratio Adjustments',
  ],
  stockClassSplit: ['Stock Class Split', 'Stock Class Splits'],
  issuerAuthorizedSharesAdjustment: ['Issuer Authorized Shares Adjustment', 'Issuer Authorized Shares Adjustments'],

  // Stock Plan Events (2 types)
  stockPlanPoolAdjustment: ['Stock Plan Pool Adjustment', 'Stock Plan Pool Adjustments'],
  stockPlanReturnToPool: ['Stock Plan Return to Pool', 'Stock Plan Returns to Pool'],

  // Vesting Events (3 types)
  vestingAcceleration: ['Vesting Acceleration', 'Vesting Accelerations'],
  vestingEvent: ['Vesting Event', 'Vesting Events'],
  vestingStart: ['Vesting Start', 'Vesting Starts'],

  // Stakeholder Events (2 types)
  stakeholderRelationshipChangeEvent: ['Stakeholder Relationship Change', 'Stakeholder Relationship Changes'],
  stakeholderStatusChangeEvent: ['Stakeholder Status Change', 'Stakeholder Status Changes'],

  // Holds (2 types, Fairmint OCF extension)
  stockHold: ['Stock Hold', 'Stock Holds'],
  stockHoldCancellation: ['Stock Hold Cancellation', 'Stock Hold Cancellations'],
};

/**
 * Get a human-readable label for an entity type with count.
 *
 * @param type - The OcfEntityType
 * @param count - The count (determines singular vs plural)
 * @returns Human-readable string like "3 Stock Classes" or "1 Stakeholder"
 *
 * @example
 * ```typescript
 * getEntityTypeLabel('stockClass', 1); // "1 Stock Class"
 * getEntityTypeLabel('stockClass', 3); // "3 Stock Classes"
 * getEntityTypeLabel('stakeholder', 0); // "0 Stakeholders"
 * ```
 */
export function getEntityTypeLabel(type: OcfEntityType, count: number): string {
  const labels = ENTITY_TYPE_LABELS[type];
  const [singular, plural] = labels;
  return `${count} ${count === 1 ? singular : plural}`;
}

// ============================================================================
// Canton OCF Data Map Builder
// ============================================================================

/**
 * Build a CantonOcfDataMap from an OCF manifest.
 *
 * Converts the array-based manifest structure into a nested Map structure
 * that can be used for efficient lookup during replication diff computation.
 *
 * @param manifest - OCF manifest from extractCantonOcfManifest
 * @returns Map of entityType → Map of canonical object ID → OCF data object
 * @throws Error if any object is missing a valid 'id' field or has an unsupported object_type
 *
 * @example
 * ```typescript
 * import { extractCantonOcfManifest } from './cantonOcfExtractor';
 *
 * const manifest = await extractCantonOcfManifest(client, recordIndex);
 * const cantonOcfData = buildCantonOcfDataMap(manifest);
 * const diff = computeReplicationDiff(sourceItems, recordIndex, { cantonOcfData });
 * ```
 */
export function buildCantonOcfDataMap(manifest: OcfManifest): CantonOcfDataMap {
  const result: CantonOcfDataMap = new Map();

  // Helper to add an item to the map with validation
  const addItem = (entityType: OcfEntityType, item: Record<string, unknown>, context: string): void => {
    const { id } = item;
    if (typeof id !== 'string') {
      throw new Error(`Invalid ${context}: missing or invalid 'id' field. Got: ${JSON.stringify(id)}`);
    }

    let typeMap = result.get(entityType);
    if (!typeMap) {
      typeMap = new Map();
      result.set(entityType, typeMap);
    }
    typeMap.set(id, item);
  };

  // Process issuer (special case - single item, not array)
  if (manifest.issuer) {
    addItem('issuer', manifest.issuer, 'issuer');
  }

  // Process core objects
  for (const stakeholder of manifest.stakeholders) {
    addItem('stakeholder', stakeholder, 'stakeholder');
  }
  for (const stockClass of manifest.stockClasses) {
    addItem('stockClass', stockClass, 'stockClass');
  }
  for (const stockPlan of manifest.stockPlans) {
    addItem('stockPlan', stockPlan, 'stockPlan');
  }
  for (const vestingTerms of manifest.vestingTerms) {
    addItem('vestingTerms', vestingTerms, 'vestingTerms');
  }
  for (const valuation of manifest.valuations) {
    addItem('valuation', valuation, 'valuation');
  }
  for (const document of manifest.documents) {
    addItem('document', document, 'document');
  }
  for (const financing of manifest.financings) {
    addItem('financing', financing, 'financing');
  }
  for (const stockLegendTemplate of manifest.stockLegendTemplates) {
    addItem('stockLegendTemplate', stockLegendTemplate, 'stockLegendTemplate');
  }

  // Process transactions - categorize by object_type using existing TRANSACTION_SUBTYPE_MAP
  for (const tx of manifest.transactions) {
    const objectType = tx['object_type'];
    if (typeof objectType !== 'string') {
      throw new Error(
        `Invalid transaction: missing or invalid 'object_type' field. Got: ${JSON.stringify(objectType)}`
      );
    }

    // Normalize TX_PLAN_SECURITY_* to TX_EQUITY_COMPENSATION_* for lookup
    // Canton can return schema-supported PlanSecurity types that map to EquityCompensation
    const normalizedObjectType = normalizeObjectType(objectType);

    // Check if the normalized object type is a known transaction type
    const entityType = getOwnEntityType(TRANSACTION_SUBTYPE_MAP, normalizedObjectType);
    if (entityType === undefined) {
      throw new Error(`Unsupported transaction object_type: ${objectType}`);
    }
    addItem(entityType, tx, `transaction (${objectType})`);
  }

  return result;
}

// ============================================================================
// Replication Diff
// ============================================================================

/** The deprecated fields of every object but a stock plan, where `stock_class_id` is required or meaningful. */
const NON_PLAN_DEPRECATED_FIELDS = DEFAULT_DEPRECATED_FIELDS.filter((field) => field !== 'stock_class_id');

/**
 * How replication compares a record of `entityType` with the one on Canton: internal database fields are ignored, and
 * deprecated fields only where OCF deprecates them. `stock_class_id` is deprecated on a stock plan alone, where
 * `normalizeOcfData` folds it into `stock_class_ids`, so a lot, grant, valuation or class adjustment moved to another
 * class differs. Pass it to `ocfCompare`, with both sides through `normalizeOcfData`, to compare as the diff does.
 */
export function replicationComparison(entityType: OcfEntityType): OcfComparisonOptions {
  return {
    ignoredFields: DEFAULT_INTERNAL_FIELDS,
    deprecatedFields: entityType === 'stockPlan' ? DEFAULT_DEPRECATED_FIELDS : NON_PLAN_DEPRECATED_FIELDS,
  };
}

/**
 * Issuance entity types. A security_id is unique across all four of them on a cap table: the ledger refuses an issuance
 * that claims one any other issuance holds, whatever its instrument.
 */
const ISSUANCE_ENTITY_TYPES: ReadonlySet<OcfEntityType> = new Set([
  'stockIssuance',
  'convertibleIssuance',
  'equityCompensationIssuance',
  'warrantIssuance',
]);

/**
 * A single item to be synced to Canton.
 */
export interface ReplicationItem {
  /** Canonical OCF object ID */
  id: string;
  /** Entity type (SDK format) */
  entityType: OcfEntityType;
  /** Operation to perform */
  operation: 'create' | 'edit' | 'delete';
  /** OCF data for create/edit operations */
  data?: unknown;
  /**
   * For an edit, the fields that differ, as `ocfCompare` describes them (source value first). They quote cap table
   * data, so treat them as you treat `data`.
   */
  differences?: readonly string[];
}

/**
 * A source item representing the desired OCF state.
 *
 * Canonical identity is derived from `data.id`, not passed separately.
 */
export interface SourceReplicationItem {
  /** Entity type (SDK format) */
  entityType: OcfEntityType;
  /** OCF data containing the canonical object ID at `data.id` */
  data: unknown;
}

/**
 * Two issuances that claim one security_id: two source items, or a proposed create and an issuance on Canton.
 * The ledger refuses either: a security_id belongs to one issuance of the cap table, whatever its instrument.
 */
export interface SecurityIdConflict {
  /** The canonical OCF object ID of the source item that claims a taken security_id */
  id: string;
  /** The entity type of the conflicting item */
  entityType: OcfEntityType;
  /** The security_id value that is already taken */
  securityId: string;
  /** Where the other claim is: another source item, or only on Canton */
  origin: 'source' | 'canton';
  /** The object that holds the security_id. */
  heldBy: { entityType: OcfEntityType; id: string };
  /** Human-readable description of the conflict */
  message: string;
}

/** A source item left out of the diff because an earlier one has the same entity type and object ID. */
export interface DuplicateSourceItem {
  /** Entity type (SDK format) */
  entityType: OcfEntityType;
  /** The repeated canonical OCF object ID */
  id: string;
  /**
   * Whether the repeat holds the same data as the first item, apart from the ignored fields. When false, its data is
   * lost unless the source is fixed.
   */
  identical: boolean;
}

/** The source and the cap table do not name the same issuer. */
export interface IssuerMismatch {
  /**
   * - `missing_in_source`: the source has no issuer.
   * - `different_id`: the source has an issuer with another ID, so it may describe another company.
   * - `missing_on_canton`: the state has no issuer to compare with, because the ledger did not return its contract.
   */
  kind: 'missing_in_source' | 'different_id' | 'missing_on_canton';
  /** The issuer in the source. For `different_id`, the first one that is not the issuer on Canton. */
  sourceId?: string;
  /** The issuer of the cap table */
  cantonId?: string;
  /** Human-readable description of the mismatch */
  message: string;
}

/**
 * Result of comparing source state (desired) to Canton state (actual).
 */
export interface ReplicationDiff {
  /** Items in source but not in Canton - need to be created */
  creates: ReplicationItem[];
  /** Items in both - may need to be edited */
  edits: ReplicationItem[];
  /** Items in Canton but not in source - need to be deleted */
  deletes: ReplicationItem[];
  /** Total number of operations (creates + edits + deletes) */
  total: number;
  /**
   * Security IDs claimed twice, across all four issuance types: by two source items, or by a create and an issuance on
   * Canton that this diff does not also delete or give another security_id. The ledger refuses such a write. The
   * conflicting items are still included in the operations (they represent real source-vs-Canton diffs), but callers
   * should handle conflicts before submitting.
   */
  conflicts: SecurityIdConflict[];
  /** Source items skipped because an earlier item has the same entity type and object ID; the first one wins. */
  duplicates: DuplicateSourceItem[];
  /**
   * Set when the issuer cannot be compared. A cap table has one issuer for life, which the contract only lets you edit,
   * so the diff never creates or deletes one. Without this field the difference would go unseen: check it before
   * submitting anything.
   */
  issuerMismatch?: IssuerMismatch;
}

/**
 * Canton OCF data map for deep comparison.
 * Maps entityType to a map of canonical object ID to OCF data object.
 */
export type CantonOcfDataMap = Map<OcfEntityType, Map<string, Record<string, unknown>>>;

/**
 * Options for computing the replication diff.
 */
export interface ComputeReplicationDiffOptions {
  /**
   * Canton OCF data for deep comparison.
   * When provided, items that exist in both source and Canton are compared using
   * semantic OCF equality (ocfDeepEqual). Only items with actual data differences
   * are marked for edit.
   *
   * The map should be structured as: Map<OcfEntityType, Map<objectId, ocfDataObject>>
   *
   * This enables propagating database corrections to Canton without blindly updating
   * all existing items.
   *
   * When not provided, only creates are detected (no edits).
   */
  cantonOcfData?: CantonOcfDataMap;

  /**
   * Enable detailed diff logging for diagnostics.
   * When true, logs field-level differences for items marked as edits.
   * Default: false (opt-in to avoid leaking sensitive data in production logs)
   */
  reportDifferences?: boolean;

  /**
   * Fields to ignore at any depth, besides those `replicationComparison` ignores. Pass `['vestings']` when the source
   * computes that array instead of recording it.
   */
  ignoredFields?: readonly string[];
}

function describeSourceValue(value: unknown): string {
  if (value === null) {
    return 'null';
  }
  if (Array.isArray(value)) {
    return 'array';
  }
  return typeof value;
}

function getSourceDataObject(item: SourceReplicationItem): Record<string, unknown> {
  if (typeof item.data !== 'object' || item.data === null || Array.isArray(item.data)) {
    throw new Error(
      `Invalid source data for entityType="${item.entityType}": expected object, got ${describeSourceValue(item.data)}`
    );
  }

  return item.data as Record<string, unknown>;
}

function getSourceObjectId(item: SourceReplicationItem, data: Record<string, unknown>): string {
  const { id } = data;

  if (typeof id !== 'string' || id.length === 0) {
    throw new Error(
      `Invalid source data for entityType="${item.entityType}": missing or invalid canonical object id at "data.id"`
    );
  }

  return id;
}

/** The security_id of an issuance, or `undefined` for any other object. */
function getIssuanceSecurityId(entityType: OcfEntityType, data: Record<string, unknown>): string | undefined {
  if (!ISSUANCE_ENTITY_TYPES.has(entityType)) return undefined;
  const securityId = data.security_id;
  return typeof securityId === 'string' && securityId.length > 0 ? securityId : undefined;
}

function isIdenticalSourceData(
  entityType: OcfEntityType,
  a: Record<string, unknown>,
  b: Record<string, unknown>,
  ignoredFields: readonly string[]
): boolean {
  try {
    const comparison = replicationComparison(entityType);
    return ocfDeepEqual(normalizeOcfData(a), normalizeOcfData(b), {
      ...comparison,
      ignoredFields: [...(comparison.ignoredFields ?? []), ...ignoredFields],
    });
  } catch {
    // Normalization refuses data that contradicts itself. The repeat is skipped either way, so report it as different.
    return false;
  }
}

function findIssuerMismatch(
  sourceIds: ReadonlySet<string> | undefined,
  cantonIds: ReadonlySet<string> | undefined
): IssuerMismatch | undefined {
  const [cantonId] = cantonIds ?? [];
  const sourceId = [...(sourceIds ?? [])].find((id) => id !== cantonId);
  if (cantonId === undefined) {
    const compared =
      sourceId === undefined ? 'issuer, and neither has the source' : `issuer to compare issuer id="${sourceId}" with`;
    return {
      kind: 'missing_on_canton',
      ...(sourceId === undefined ? {} : { sourceId }),
      message:
        `The Canton state has no ${compared}. Every cap table has one, so the ledger did not return its contract. ` +
        `Read the state again.`,
    };
  }
  if (sourceId !== undefined) {
    return {
      kind: 'different_id',
      sourceId,
      cantonId,
      message:
        `The source has issuer id="${sourceId}", but the cap table belongs to issuer id="${cantonId}", ` +
        `which cannot be replaced.`,
    };
  }
  if (sourceIds?.has(cantonId)) return undefined;
  return {
    kind: 'missing_in_source',
    cantonId,
    message: `The source has no issuer. The cap table keeps issuer id="${cantonId}", which cannot be deleted.`,
  };
}

/**
 * Compute what needs to be synced to Canton.
 *
 * Compares a list of source items (desired state) against Canton state (actual state)
 * and returns operations needed to synchronize them. The database is the source of truth:
 * items in DB but not Canton are created, items in Canton but not DB are deleted. The issuer is only ever edited; see
 * {@link ReplicationDiff.issuerMismatch}.
 *
 * It only reads its arguments, so it serves as a dry run: inspect `edits[].differences`, `issuerMismatch`, `conflicts`
 * and `duplicates` before submitting anything.
 *
 * @param sourceItems - OCF items from any source (desired state)
 * @param cantonState - Records currently on the Canton book (`RegisterIndex.toRecordIndex()`)
 * @param options - Sync options
 * @returns Replication diff with creates, edits, and deletes
 *
 * @example
 * ```typescript
 * const sourceItems = [
 *   { entityType: 'stakeholder', data: { id: 'stakeholder-1', ... } },
 *   { entityType: 'stockClass', data: { id: 'stock-class-1', ... } },
 * ];
 * const diff = computeReplicationDiff(sourceItems, index.toRecordIndex());
 * // diff.creates = items in source but not Canton
 * // diff.edits = items in both with data differences
 * // diff.deletes = items in Canton but not source
 * ```
 */
export function computeReplicationDiff(
  sourceItems: SourceReplicationItem[],
  cantonState: CantonRecordIndex,
  options: ComputeReplicationDiffOptions = {}
): ReplicationDiff {
  const { cantonOcfData, reportDifferences = false, ignoredFields = [] } = options;

  const creates: ReplicationItem[] = [];
  const edits: ReplicationItem[] = [];
  const deletes: ReplicationItem[] = [];
  const conflicts: SecurityIdConflict[] = [];
  const duplicates: DuplicateSourceItem[] = [];

  // Track source items by type for delete detection
  const sourceIdsByType = new Map<OcfEntityType, Set<string>>();

  // Track seen items to prevent duplicate create/edit operations
  const seenItems = new Map<string, Record<string, unknown>>();

  // For each security_id, the source item that holds it: the first one on Canton, or else the first one. And the items
  // whose clash is already reported
  const securityIdClaims = new Map<string, { entityType: OcfEntityType; id: string; existsInCanton: boolean }>();
  const reportedClashes = new Set<string>();

  // Process each source item
  for (const item of sourceItems) {
    const sourceData = getSourceDataObject(item);
    const objectId = getSourceObjectId(item, sourceData);

    const { entityType } = item;

    // The register writes the hold pair itself, under derived IDs: replication never creates, edits or deletes it.
    if (isOcfLedgerWrittenEntityType(entityType)) {
      continue;
    }

    // Skip duplicate items with the same canonical object ID and entity type.
    const itemKey = `${entityType}:${objectId}`;
    const firstData = seenItems.get(itemKey);
    if (firstData) {
      duplicates.push({
        entityType,
        id: objectId,
        identical: isIdenticalSourceData(entityType, firstData, sourceData, ignoredFields),
      });
      continue;
    }
    seenItems.set(itemKey, sourceData);

    // Track for delete detection.
    let typeIds = sourceIdsByType.get(entityType);
    if (!typeIds) {
      typeIds = new Set();
      sourceIdsByType.set(entityType, typeIds);
    }
    typeIds.add(objectId);

    const cantonIds = cantonState.entities.get(entityType) ?? new Set();
    const existsInCanton = cantonIds.has(objectId);

    const securityId = getIssuanceSecurityId(entityType, sourceData);
    if (securityId !== undefined) {
      const claim = { entityType, id: objectId, existsInCanton };
      const earlierClaim = securityIdClaims.get(securityId);
      if (!earlierClaim || (existsInCanton && !earlierClaim.existsInCanton)) securityIdClaims.set(securityId, claim);
      if (earlierClaim) {
        // Report the item that is still to be created, whichever order the source lists them in.
        const [holder, claimant] =
          existsInCanton && !earlierClaim.existsInCanton ? [claim, earlierClaim] : [earlierClaim, claim];
        reportedClashes.add(`${claimant.entityType}:${claimant.id}`);
        conflicts.push({
          id: claimant.id,
          entityType: claimant.entityType,
          securityId,
          origin: 'source',
          heldBy: { entityType: holder.entityType, id: holder.id },
          message:
            `${getEntityTypeLabel(claimant.entityType, 1)} id="${claimant.id}" has security_id="${securityId}", ` +
            `which the source also gives to ${getEntityTypeLabel(holder.entityType, 1)} id="${holder.id}".`,
        });
      }
    }

    if (!existsInCanton) {
      // The contract cannot create an issuer; findIssuerMismatch reports this one.
      if (entityType === 'issuer') continue;
      // Item in source but not Canton → CREATE
      creates.push({
        id: objectId,
        entityType: item.entityType,
        operation: 'create',
        data: item.data,
      });
    } else if (cantonOcfData) {
      // Deep comparison: compare actual OCF data to detect changes
      const cantonTypeData = cantonOcfData.get(entityType);
      const cantonItemData = cantonTypeData?.get(objectId);

      if (cantonItemData === undefined) {
        // cantonOcfData was provided but this item's data wasn't found
        // This indicates cantonOcfData is incomplete or inconsistent with cantonState.entities
        throw new Error(
          `Inconsistent cantonOcfData: missing OCF data for entityType="${entityType}", ` +
            `id="${objectId}" even though the ID exists in cantonState.entities. ` +
            `Ensure cantonOcfData is built from the same Canton state.`
        );
      }

      // Normalize both objects before comparison:
      // - object_type aliases (TX_PLAN_SECURITY_* → TX_EQUITY_COMPENSATION_*)
      // - quantity_source defaults (add/strip UNSPECIFIED based on quantity presence)
      const normalizedSourceData = normalizeOcfData(sourceData);
      const normalizedCantonData = normalizeOcfData(cantonItemData);

      // Compare source data with Canton data using semantic OCF equality
      const comparison = replicationComparison(entityType);
      const { equal, differences } = ocfCompare(normalizedSourceData, normalizedCantonData, {
        ...comparison,
        ignoredFields: [...(comparison.ignoredFields ?? []), ...ignoredFields],
        reportDifferences,
      });

      if (!equal) {
        // Data differs → EDIT
        edits.push({
          id: objectId,
          entityType: item.entityType,
          operation: 'edit',
          data: item.data,
          differences,
        });
      }
      // If equal, skip (data is already in sync)
    }
    // If no cantonOcfData provided and item exists in Canton, skip (no edit detection)
  }

  // Detect deletes (in Canton but not in source)
  // DB is source of truth - anything on Canton but not in DB must be removed
  for (const [entityType, cantonIds] of cantonState.entities) {
    // The issuer is never deleted, and the ledger writes the hold pair itself.
    if (entityType === 'issuer' || isOcfLedgerWrittenEntityType(entityType)) continue;
    const sourceIds = sourceIdsByType.get(entityType) ?? new Set();
    for (const cantonId of cantonIds) {
      if (!sourceIds.has(cantonId)) {
        // Item in Canton but not source → DELETE
        deletes.push({
          id: cantonId,
          entityType,
          operation: 'delete',
        });
      }
    }
  }

  // Compare the creates with Canton once the deletes and edits that free a security_id are known. They are written
  // first.
  const deletedItems = new Set(deletes.map(({ entityType, id }) => `${entityType}:${id}`));
  const editedItems = new Set(edits.map(({ entityType, id }) => `${entityType}:${id}`));
  const isFreed = (holder: CantonSecurityHolder, securityId: string): boolean => {
    const holderKey = `${holder.entityType}:${holder.id}`;
    if (deletedItems.has(holderKey)) return true;
    if (!editedItems.has(holderKey)) return false;
    // An id that is not text names no other security, so it frees nothing.
    const newSecurityId = getIssuanceSecurityId(holder.entityType, seenItems.get(holderKey) ?? {});
    return newSecurityId !== undefined && newSecurityId !== securityId;
  };

  for (const { entityType, id } of creates) {
    const itemKey = `${entityType}:${id}`;
    const securityId = getIssuanceSecurityId(entityType, seenItems.get(itemKey) ?? {});
    if (securityId === undefined || reportedClashes.has(itemKey)) continue;
    const holder = cantonState.securityIds.get(securityId);
    if (holder === undefined || isFreed(holder, securityId)) continue;
    conflicts.push({
      id,
      entityType,
      securityId,
      origin: 'canton',
      heldBy: { entityType: holder.entityType, id: holder.id },
      message:
        `${getEntityTypeLabel(entityType, 1)} id="${id}" has security_id="${securityId}", which already exists on ` +
        `Canton under ${getEntityTypeLabel(holder.entityType, 1)} id="${holder.id}".`,
    });
  }

  const issuerMismatch = findIssuerMismatch(sourceIdsByType.get('issuer'), cantonState.entities.get('issuer'));

  return {
    creates,
    edits,
    deletes,
    total: creates.length + edits.length + deletes.length,
    conflicts,
    duplicates,
    ...(issuerMismatch ? { issuerMismatch } : {}),
  };
}
