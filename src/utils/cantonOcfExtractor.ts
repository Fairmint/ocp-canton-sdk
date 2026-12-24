/**
 * Extract full OCF data from Canton for verification and comparison.
 *
 * Provides utilities to fetch all OCF objects from Canton and transform them
 * into a manifest format for cap table processing.
 *
 * The returned manifest structure is compatible with external OCF processing tools
 * like buildCaptableInput/processCapTable from the fairmint/api repository.
 *
 * @module cantonOcfExtractor
 */

import { setTimeout as sleep } from 'node:timers/promises';

import type { LedgerJsonApiClient } from '@fairmint/canton-node-sdk';
import { OcpErrorCodes } from '../errors/codes';
import { OcpContractError } from '../errors/OcpContractError';
import { OcpValidationError } from '../errors/OcpValidationError';
import { getEntityAsOcf } from '../functions/OpenCapTable/capTable/damlToOcf';
import type { OcfEntityType } from '../functions/OpenCapTable/capTable/entityTypes';
import type { CapTableState } from '../functions/OpenCapTable/capTable/getCapTableState';
import { getConvertibleIssuanceAsOcf } from '../functions/OpenCapTable/convertibleIssuance';
import { getDocumentAsOcf } from '../functions/OpenCapTable/document';
import { getEquityCompensationExerciseAsOcf } from '../functions/OpenCapTable/equityCompensationExercise';
import { getEquityCompensationIssuanceAsOcf } from '../functions/OpenCapTable/equityCompensationIssuance';
import { getIssuerAsOcf } from '../functions/OpenCapTable/issuer';
import { getIssuerAuthorizedSharesAdjustmentAsOcf } from '../functions/OpenCapTable/issuerAuthorizedSharesAdjustment';
import { getStakeholderAsOcf } from '../functions/OpenCapTable/stakeholder';
import { getStockClassAsOcf } from '../functions/OpenCapTable/stockClass';
import { getStockClassAuthorizedSharesAdjustmentAsOcf } from '../functions/OpenCapTable/stockClassAuthorizedSharesAdjustment';
import { getStockIssuanceAsOcf } from '../functions/OpenCapTable/stockIssuance';
import { getStockLegendTemplateAsOcf } from '../functions/OpenCapTable/stockLegendTemplate';
import { getStockPlanAsOcf } from '../functions/OpenCapTable/stockPlan';
import { getStockPlanPoolAdjustmentAsOcf } from '../functions/OpenCapTable/stockPlanPoolAdjustment';
import { getValuationAsOcf } from '../functions/OpenCapTable/valuation';
import { getVestingTermsAsOcf } from '../functions/OpenCapTable/vestingTerms';
import { getWarrantIssuanceAsOcf } from '../functions/OpenCapTable/warrantIssuance';
import { runBestEffort } from './bestEffort';
import {
  analyzeContractReadFailure,
  contractReadFailureCode,
  createDiagnosedContractReadError,
  type ContractReadFailureKind,
} from './contractReadDiagnostics';
import { ledgerReadScope } from './readScope';
import { tryIsoDateToDateString } from './typeConversions';
import { requirePositiveInteger } from './validation';

// ===== Transaction Sorting =====
// These utilities ensure Canton transactions are sorted consistently with DB data.
// The cap table engine processes transactions in array order, so sorting is critical.
// Exported for unit testing - sorting correctness is critical for cap table verification.

/**
 * Safe timestamp helper that can return null.
 * Used when we need to distinguish "missing" from "zero".
 */
export function getTimestampOrNull(input: unknown): number | null {
  if (input == null) return null;
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) return null;
    return Number.isNaN(new Date(input).getTime()) ? null : input;
  }
  if (typeof input === 'string') {
    const ms = new Date(input).getTime();
    return Number.isNaN(ms) ? null : ms;
  }
  return null;
}

/**
 * Compute intra-day ordering weight for a transaction.
 *
 * Lower weights are processed first within the same day.
 * This ensures domain-correct ordering: issuances before exercises,
 * acceptances before splits, transfers before conversions, etc.
 *
 * Weights are ported from libs/api/service-ocp/utils/transactionSort.js
 * to ensure parity between DB and Canton data processing.
 *
 * Re-papered issuances (issuances whose security_id is produced by a
 * transfer/conversion/exercise/release/reissuance) must sort AFTER their parent
 * transaction. The cap-table engine treats an issuance as minting unless its
 * parent transfer/conversion already ran and set nonMintingIssuances; an
 * issuance processed before its parent therefore double-counts supply and
 * raises MISORDERED_REPAPERED_ISSUANCES. The DB loader implements this via
 * the weight-36 bump in libs/api transactionSort.js; this port keeps Canton
 * manifest ordering aligned with it. See Fairmint/api 6385c985 and
 * Fairmint/ocp-canton-sdk 66c936cc (unmerged).
 */
export const REPAPERED_ISSUANCE_WEIGHT = 36;

/** Parent transaction types whose resulting securities are re-papered by companion issuances. */
const REPAPER_PARENT_TYPES: ReadonlySet<string> = new Set([
  'TX_CONVERTIBLE_CONVERSION',
  'TX_WARRANT_EXERCISE',
  'TX_EQUITY_COMPENSATION_EXERCISE',
  'TX_EQUITY_COMPENSATION_RELEASE',
  'TX_PLAN_SECURITY_RELEASE',
  'TX_STOCK_TRANSFER',
  'TX_STOCK_CONVERSION',
  'TX_CONVERTIBLE_TRANSFER',
  'TX_WARRANT_TRANSFER',
  'TX_EQUITY_COMPENSATION_TRANSFER',
  'TX_PLAN_SECURITY_TRANSFER',
  'TX_STOCK_REISSUANCE',
]);

const ISSUANCE_OBJECT_TYPES: ReadonlySet<string> = new Set([
  'TX_STOCK_ISSUANCE',
  'TX_EQUITY_COMPENSATION_ISSUANCE',
  'TX_PLAN_SECURITY_ISSUANCE',
  'TX_WARRANT_ISSUANCE',
  'TX_CONVERTIBLE_ISSUANCE',
]);

/**
 * Build the set of security IDs that are produced by conversions, exercises,
 * transfers, releases, and reissuances (via resulting_security_ids and
 * balance_security_id).
 *
 * Issuances for these security IDs are "re-papered" and must sort AFTER their
 * parent transaction to avoid being treated as minting (double-counting).
 *
 * Deliberately locked 1:1 to the DB loader's parent list in
 * libs/api/service-ocp/utils/transactionSort.js (buildConversionResultSecurityIds).
 * This sort must mirror DB ordering exactly, or portals that process cleanly on
 * the DB side would newly diverge on the Canton side. Expanding the parent set
 * (e.g. TX_STOCK_CONSOLIDATION, which reads the singular resulting_security_id,
 * or TX_PLAN_SECURITY_EXERCISE) must happen in libs/api first, in lockstep.
 */
export function buildConversionResultSecurityIds(transactions: ReadonlyArray<Record<string, unknown>>): Set<string> {
  const ids = new Set<string>();
  for (const tx of transactions) {
    const objectType = typeof tx['object_type'] === 'string' ? tx['object_type'] : undefined;
    if (objectType === undefined || !REPAPER_PARENT_TYPES.has(objectType)) continue;
    const resulting = tx['resulting_security_ids'];
    if (Array.isArray(resulting)) {
      for (const id of resulting) {
        if (typeof id === 'string' && id.length > 0) ids.add(id);
      }
    }
    if (typeof tx['balance_security_id'] === 'string' && tx['balance_security_id'].length > 0) {
      ids.add(tx['balance_security_id']);
    }
  }
  return ids;
}

/**
 * Effective intra-day weight for a transaction given the set of re-papered security IDs.
 *
 * An issuance whose security_id was produced by a parent transaction sorts after
 * that parent (weight 36) instead of with plain creations (weight 10).
 */
export function effectiveTxWeight(
  tx: Record<string, unknown>,
  conversionResultSecurityIds?: ReadonlySet<string>
): number {
  const baseWeight = txWeight(tx);
  if (
    conversionResultSecurityIds !== undefined &&
    conversionResultSecurityIds.size > 0 &&
    baseWeight === 10 &&
    ISSUANCE_OBJECT_TYPES.has(typeof tx['object_type'] === 'string' ? tx['object_type'] : '') &&
    typeof tx['security_id'] === 'string' &&
    conversionResultSecurityIds.has(tx['security_id'])
  ) {
    return REPAPERED_ISSUANCE_WEIGHT;
  }
  return baseWeight;
}

/**
 * Compute intra-day ordering weight for a transaction.
 *
 * Lower weights are processed first within the same day.
 * This ensures domain-correct ordering: issuances before exercises,
 * acceptances before splits, transfers before conversions, etc.
 *
 * Weights are ported from libs/api/service-ocp/utils/transactionSort.js
 * to ensure parity between DB and Canton data processing.
 */
export function txWeight(tx: Record<string, unknown>): number {
  switch (tx.object_type) {
    // Administrative adjustments early in the day
    case 'TX_ISSUER_AUTHORIZED_SHARES_ADJUSTMENT':
    case 'TX_STOCK_CLASS_AUTHORIZED_SHARES_ADJUSTMENT':
    case 'TX_STOCK_PLAN_POOL_ADJUSTMENT':
    case 'TX_STOCK_PLAN_RETURN_TO_POOL':
      return 5;

    // Reissuance must run before child issuances
    case 'TX_STOCK_REISSUANCE':
      return 9;

    // Creations first
    case 'TX_STOCK_ISSUANCE':
    case 'TX_EQUITY_COMPENSATION_ISSUANCE':
    case 'TX_PLAN_SECURITY_ISSUANCE': // schema-supported OCF alias
    case 'TX_WARRANT_ISSUANCE':
    case 'TX_CONVERTIBLE_ISSUANCE':
      return 10;

    // Acceptances after issuances, before splits
    case 'TX_STOCK_ACCEPTANCE':
    case 'TX_WARRANT_ACCEPTANCE':
    case 'TX_EQUITY_COMPENSATION_ACCEPTANCE':
    case 'TX_PLAN_SECURITY_ACCEPTANCE': // schema-supported OCF alias
      return 11;

    // Vesting events
    case 'TX_VESTING_START':
      return 12;
    case 'TX_VESTING_EVENT':
      return 13;
    case 'TX_VESTING_ACCELERATION':
      return 14;

    // Splits after vesting, before transfers
    case 'TX_STOCK_CLASS_SPLIT':
      return 15;

    // Retractions after splits, before transfers
    case 'TX_STOCK_RETRACTION':
    case 'TX_WARRANT_RETRACTION':
    case 'TX_CONVERTIBLE_RETRACTION':
    case 'TX_EQUITY_COMPENSATION_RETRACTION':
    case 'TX_PLAN_SECURITY_RETRACTION': // schema-supported OCF alias
      return 16;

    // Consolidation after retractions, before transfers
    case 'TX_STOCK_CONSOLIDATION':
      return 17;

    // Ratio adjustments after consolidation, before transfers
    case 'TX_STOCK_CLASS_CONVERSION_RATIO_ADJUSTMENT':
      return 18;

    // Repricing after ratio adjustments, before transfers
    case 'TX_EQUITY_COMPENSATION_REPRICING':
      return 19;

    // Transfers - neutral moves
    case 'TX_STOCK_TRANSFER':
    case 'TX_WARRANT_TRANSFER':
    case 'TX_CONVERTIBLE_TRANSFER':
    case 'TX_EQUITY_COMPENSATION_TRANSFER':
    case 'TX_PLAN_SECURITY_TRANSFER': // schema-supported OCF alias
      return 20;

    // Convertible acceptance requires preceding transfer
    case 'TX_CONVERTIBLE_ACCEPTANCE':
      return 22;

    // Releases before exercises
    case 'TX_EQUITY_COMPENSATION_RELEASE':
    case 'TX_PLAN_SECURITY_RELEASE': // schema-supported OCF alias
      return 25;

    // Exercises that may mint resulting stock
    case 'TX_EQUITY_COMPENSATION_EXERCISE':
    case 'TX_PLAN_SECURITY_EXERCISE': // schema-supported OCF alias
    case 'TX_WARRANT_EXERCISE':
      return 30;

    // Conversions after exercises
    case 'TX_STOCK_CONVERSION':
    case 'TX_CONVERTIBLE_CONVERSION':
      return 35;

    // Reductions after issuances
    case 'TX_STOCK_REPURCHASE':
    case 'TX_STOCK_CANCELLATION':
    case 'TX_EQUITY_COMPENSATION_CANCELLATION':
    case 'TX_PLAN_SECURITY_CANCELLATION': // schema-supported OCF alias
    case 'TX_WARRANT_CANCELLATION':
    case 'TX_CONVERTIBLE_CANCELLATION':
      return 40;

    // Stakeholder events - process after transactions that might create/modify stakes
    case 'CE_STAKEHOLDER_RELATIONSHIP':
    case 'CE_STAKEHOLDER_STATUS':
      return 45;

    // Unknown types at the end
    default:
      return 50;
  }
}

const SORT_ERROR_VALUE_LIMIT = 96;

function boundedSortErrorValue(value: string): string {
  const rendered = JSON.stringify(value);
  return rendered.length <= SORT_ERROR_VALUE_LIMIT ? rendered : `${rendered.slice(0, SORT_ERROR_VALUE_LIMIT - 3)}...`;
}

/**
 * Build a composite sort key for deterministic same-day ordering.
 *
 * Key structure: day|weight|group|created|id
 * This ensures:
 * - Same-day transactions are ordered by domain weight
 * - Within same weight, grouped by security_id for locality
 * - Within same group, ordered by created timestamp
 * - Final tiebreaker by transaction id for determinism
 *
 * @throws OcpValidationError if tx.date is missing or invalid - fail fast on malformed records
 */
export function buildTransactionSortKey(
  tx: Record<string, unknown>,
  conversionResultSecurityIds?: ReadonlySet<string>
): string {
  const day = tryIsoDateToDateString(tx.date);
  if (day === null) {
    const txId = boundedSortErrorValue(typeof tx.id === 'string' ? tx.id : 'unknown');
    const txType = boundedSortErrorValue(typeof tx.object_type === 'string' ? tx.object_type : 'unknown');
    const isMissing = tx.date === null || tx.date === undefined;
    const isInvalidType = !isMissing && typeof tx.date !== 'string';
    const code = isMissing
      ? OcpErrorCodes.REQUIRED_FIELD_MISSING
      : isInvalidType
        ? OcpErrorCodes.INVALID_TYPE
        : OcpErrorCodes.INVALID_FORMAT;
    const reason = isMissing ? 'missing' : isInvalidType ? 'not a string' : 'invalid';
    const renderedDate = typeof tx.date === 'string' ? boundedSortErrorValue(tx.date) : `<${typeof tx.date}>`;
    throw new OcpValidationError(
      'tx.date',
      `Transaction has ${reason} date - id: ${txId}, object_type: ${txType}, date: ${renderedDate}`,
      {
        code,
        expectedType: 'YYYY-MM-DD or RFC 3339 date-time string with Z or numeric offset',
        receivedValue: tx.date,
      }
    );
  }
  const weight = effectiveTxWeight(tx, conversionResultSecurityIds).toString().padStart(3, '0');
  const group = typeof tx.security_id === 'string' ? tx.security_id : '_no_security_';

  const createdMs = getTimestampOrNull(tx.createdAt ?? tx.created_at);
  const created = createdMs !== null ? new Date(createdMs).toISOString() : '9999-12-31T23:59:59.999Z';

  // Safe string conversion for transaction ID
  const id = typeof tx.id === 'string' ? tx.id : '';

  return `${day}|${weight}|${group}|${created}|${id}`;
}

/**
 * Sort transactions with domain-aware same-day ordering.
 *
 * This ensures Canton transactions are sorted consistently with DB data.
 * The cap table engine processes transactions in array order, so this
 * sorting is critical for producing identical outputs.
 *
 * Uses decorate-sort-undecorate pattern to avoid recomputing sort keys
 * during comparisons, which is more efficient for large transaction lists.
 */
export function sortTransactions(transactions: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  // Re-papered issuances (whose security_id is produced by a transfer/conversion/exercise/release)
  // must sort AFTER their parent transaction so the engine marks them non-minting.
  const conversionResultSecurityIds = buildConversionResultSecurityIds(transactions);

  // Decorate: precompute sort keys once per transaction
  const decorated = transactions.map((tx) => ({
    tx,
    key: buildTransactionSortKey(tx, conversionResultSecurityIds),
  }));

  // Sort by precomputed key
  decorated.sort((a, b) => a.key.localeCompare(b.key));

  // Undecorate: return transactions in sorted order
  return decorated.map((item) => item.tx);
}

/**
 * Validate a transaction's sort boundary when it is read.
 *
 * Extraction handles conversion failures per source contract. Validating here keeps
 * malformed dates inside that same failure boundary, so partial extraction can skip
 * only the invalid contract instead of failing later while sorting the whole manifest.
 */
function validatedTransaction(transaction: Record<string, unknown>): Record<string, unknown> {
  // Validation only (fail fast on malformed dates); the effective weight context
  // is computed once across the full transaction set inside sortTransactions.
  buildTransactionSortKey(transaction);
  return transaction;
}

/**
 * Entity types that are classified as transactions for buildCaptableInput.
 * All entity types except core objects and a few non-transaction types.
 */
const TRANSACTION_ENTITY_TYPES: Set<OcfEntityType> = new Set([
  // Stock Transactions
  'stockIssuance',
  'stockTransfer',
  'stockCancellation',
  'stockRetraction',
  'stockRepurchase',
  'stockAcceptance',
  'stockReissuance',
  'stockConversion',
  'stockConsolidation',
  // Stock Class Adjustments
  'stockClassAuthorizedSharesAdjustment',
  'stockClassConversionRatioAdjustment',
  'stockClassSplit',
  'issuerAuthorizedSharesAdjustment',
  // Stock Plan Events
  'stockPlanPoolAdjustment',
  'stockPlanReturnToPool',
  // Convertible Transactions
  'convertibleIssuance',
  'convertibleTransfer',
  'convertibleCancellation',
  'convertibleRetraction',
  'convertibleAcceptance',
  'convertibleConversion',
  // Warrant Transactions
  'warrantIssuance',
  'warrantTransfer',
  'warrantCancellation',
  'warrantAcceptance',
  'warrantExercise',
  'warrantRetraction',
  // Equity Compensation Transactions
  'equityCompensationIssuance',
  'equityCompensationTransfer',
  'equityCompensationCancellation',
  'equityCompensationRetraction',
  'equityCompensationAcceptance',
  'equityCompensationRelease',
  'equityCompensationExercise',
  'equityCompensationRepricing',
  // Stakeholder Events
  'stakeholderRelationshipChangeEvent',
  'stakeholderStatusChangeEvent',
  // Vesting Events
  'vestingAcceleration',
  'vestingEvent',
  'vestingStart',
]);

/**
 * OCF manifest structure compatible with processCapTable / buildCaptableInput.
 */
export interface OcfManifest {
  issuer: Record<string, unknown> | null;
  stockClasses: Array<Record<string, unknown>>;
  stockPlans: Array<Record<string, unknown>>;
  stakeholders: Array<Record<string, unknown>>;
  transactions: Array<Record<string, unknown>>;
  vestingTerms: Array<Record<string, unknown>>;
  valuations: Array<Record<string, unknown>>;
  documents: Array<Record<string, unknown>>;
  financings: Array<Record<string, unknown>>;
  stockLegendTemplates: Array<Record<string, unknown>>;
}

/**
 * Options for extracting OCF data from Canton.
 */
export interface ExtractCantonOcfOptions {
  /** Log progress to console. Default: false */
  verbose?: boolean;
  /** Callback for logging (defaults to console.log when verbose). An error in it is ignored. */
  logger?: (message: string) => void;
  /** Optional Canton read scope for issuer-visible child contracts */
  readAs?: string[];
  /**
   * Whether an object that the cap table lists but cannot be read or converted fails the extraction. Default: true.
   *
   * A failed read or conversion throws at once. Contracts that the ledger does not return are collected, and the
   * extraction throws one CONTRACT_NOT_FOUND error at the end. Its classification says whether the cap table was
   * updated since `cantonState` was read (`stale_cap_table_state`: read the state again and retry) or is still active
   * (`missing_cap_table_objects`: the objects are pruned or not visible to the reader). Without that error a caller
   * would take a missing object for one to create.
   *
   * Set to false to log and skip such objects, returning a partial manifest. `extractCantonOcfManifestWithReport`
   * lists what was skipped.
   */
  failOnReadErrors?: boolean;
  /** How many contracts to read at the same time. Default: 10. The manifest does not depend on it. */
  concurrency?: number;
  /** Stops the extraction, which then rejects with the signal's reason. */
  signal?: AbortSignal;
  /** Called after each object is read or skipped. An error in it is ignored. */
  onProgress?: (progress: ExtractionProgress) => void;
  /**
   * How many reads in a row may fail for a network reason, each after its retry, before a partial extraction throws
   * too. Default: three times `concurrency`. During an outage a "partial" manifest would hold almost nothing, but a blip
   * fails all the reads under way together. Whatever the limit, it also throws when every listed object fails so. With
   * `failOnReadErrors` the first such failure throws anyway.
   */
  maxConsecutiveNetworkFailures?: number;
}

/** How far an extraction has come. */
export interface ExtractionProgress {
  /** Objects read or skipped so far */
  completed: number;
  /** Objects that the cap table lists, an issuer that `getCapTableState` did not find included */
  total: number;
}

/** An object that the cap table lists and a partial manifest lacks. */
export interface SkippedCantonObject {
  entityType: OcfEntityType;
  /** Absent for an issuer that `getCapTableState` did not find: only the issuer's own contract holds its ID. */
  objectId?: string;
  contractId: string;
  /** Why the object could not be read; `not_found` when the ledger returned no contract. */
  reason: ContractReadFailureKind;
  /** The message of the underlying error */
  message: string;
}

/** A manifest with the objects it lacks. */
export interface OcfExtractionReport {
  manifest: OcfManifest;
  /** In cap table order. Always empty when `failOnReadErrors` is true, which throws instead. */
  skipped: SkippedCantonObject[];
}

const DEFAULT_EXTRACTION_CONCURRENCY = 10;
/** The default stop threshold in rounds of parallel reads. */
const NETWORK_FAILURE_ROUNDS = 3;
const MAX_READ_ATTEMPTS = 2;
const READ_RETRY_DELAY_MS = 2000;
/** How many missing objects an error message names. */
const MISSING_OBJECT_SAMPLE_SIZE = 5;

type OcfRecord = Record<string, unknown>;

interface ListedObject {
  entityType: OcfEntityType;
  objectId: string;
  contractId: string;
}

interface ManifestEntry {
  section: keyof OcfManifest;
  data: OcfRecord;
}

type EntityReader = (
  client: LedgerJsonApiClient,
  params: { contractId: string; readAs?: string[] }
) => Promise<ManifestEntry>;

const manifestEntry = (section: keyof OcfManifest, data: object): ManifestEntry => ({
  section,
  data: data as OcfRecord,
});
const transactionEntry = (data: object): ManifestEntry =>
  manifestEntry('transactions', validatedTransaction(data as OcfRecord));

/** The entity types with a read function of their own. The generic dispatcher reads the other transactions. */
const ENTITY_READERS: Partial<Record<OcfEntityType, EntityReader>> = {
  issuer: async (client, params) => manifestEntry('issuer', (await getIssuerAsOcf(client, params)).data),
  stakeholder: async (client, params) =>
    manifestEntry('stakeholders', (await getStakeholderAsOcf(client, params)).stakeholder),
  stockClass: async (client, params) =>
    manifestEntry('stockClasses', (await getStockClassAsOcf(client, params)).stockClass),
  stockPlan: async (client, params) => manifestEntry('stockPlans', (await getStockPlanAsOcf(client, params)).stockPlan),
  vestingTerms: async (client, params) =>
    manifestEntry('vestingTerms', (await getVestingTermsAsOcf(client, params)).vestingTerms),
  valuation: async (client, params) => manifestEntry('valuations', (await getValuationAsOcf(client, params)).valuation),
  document: async (client, params) => manifestEntry('documents', (await getDocumentAsOcf(client, params)).document),
  financing: async (client, { contractId, ...readScope }) =>
    manifestEntry('financings', (await getEntityAsOcf(client, 'financing', contractId, readScope)).data),
  stockLegendTemplate: async (client, params) =>
    manifestEntry('stockLegendTemplates', (await getStockLegendTemplateAsOcf(client, params)).stockLegendTemplate),
  stockIssuance: async (client, params) =>
    transactionEntry((await getStockIssuanceAsOcf(client, params)).stockIssuance),
  convertibleIssuance: async (client, params) =>
    transactionEntry((await getConvertibleIssuanceAsOcf(client, params)).event),
  warrantIssuance: async (client, params) =>
    transactionEntry((await getWarrantIssuanceAsOcf(client, params)).warrantIssuance),
  equityCompensationIssuance: async (client, params) =>
    transactionEntry((await getEquityCompensationIssuanceAsOcf(client, params)).event),
  equityCompensationExercise: async (client, params) =>
    transactionEntry((await getEquityCompensationExerciseAsOcf(client, params)).event),
  stockClassAuthorizedSharesAdjustment: async (client, params) =>
    transactionEntry((await getStockClassAuthorizedSharesAdjustmentAsOcf(client, params)).event),
  issuerAuthorizedSharesAdjustment: async (client, params) =>
    transactionEntry((await getIssuerAuthorizedSharesAdjustmentAsOcf(client, params)).event),
  stockPlanPoolAdjustment: async (client, params) =>
    transactionEntry((await getStockPlanPoolAdjustmentAsOcf(client, params)).event),
};

/** Read one contract as OCF, with the manifest section it belongs to. */
async function readManifestEntry(
  client: LedgerJsonApiClient,
  { entityType, contractId }: ListedObject,
  readScope: ReturnType<typeof ledgerReadScope>
): Promise<ManifestEntry> {
  const readEntity = ENTITY_READERS[entityType];
  if (readEntity) return readEntity(client, { contractId, ...readScope });

  // Never leave a type out of the manifest without a word: a diff would create or delete all of its objects.
  if (!TRANSACTION_ENTITY_TYPES.has(entityType)) {
    throw new OcpValidationError('entityType', `Extraction does not support ${entityType}`, {
      code: OcpErrorCodes.UNKNOWN_ENTITY_TYPE,
      receivedValue: entityType,
    });
  }
  const data: OcfRecord = { ...(await getEntityAsOcf(client, entityType, contractId, readScope)).data };
  if (typeof data.object_type !== 'string') {
    throw new OcpValidationError('object_type', `Converter returned a transaction without object_type: ${entityType}`, {
      code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
    });
  }
  return transactionEntry(data);
}

/**
 * Run `work` on each item with at most `concurrency` at a time. The first failure, or an aborted `signal`, rejects at
 * once and starts no further item; the signal passed to `work` then ends its waits.
 */
async function forEachConcurrently<Item>(
  items: readonly Item[],
  concurrency: number,
  signal: AbortSignal | undefined,
  work: (item: Item, index: number, signal: AbortSignal) => Promise<void>
): Promise<void> {
  signal?.throwIfAborted();
  const stop = new AbortController();
  const stopped = new Promise<never>((_resolve, reject) => {
    stop.signal.addEventListener('abort', () => reject(stop.signal.reason as Error), { once: true });
  });
  const forwardAbort = (): void => stop.abort(signal?.reason);
  signal?.addEventListener('abort', forwardAbort, { once: true });

  let nextIndex = 0;
  const runWorker = async (): Promise<void> => {
    while (!stop.signal.aborted && nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      try {
        await work(items[index] as Item, index, stop.signal);
      } catch (error) {
        stop.abort(error);
      }
    }
  };

  try {
    const workers = Array.from({ length: Math.min(concurrency, items.length) }, runWorker);
    await Promise.race([Promise.all(workers), stopped]);
  } finally {
    signal?.removeEventListener('abort', forwardAbort);
  }
}

/** The result of `work`, or a rejection as soon as `signal` is aborted. */
async function unlessAborted<Result>(signal: AbortSignal | undefined, work: () => Promise<Result>): Promise<Result> {
  if (!signal) return work();
  signal.throwIfAborted();
  const done = new AbortController();
  const aborted = new Promise<never>((_resolve, reject) => {
    const abort = (): void => reject(signal.reason as Error);
    signal.addEventListener('abort', abort, { once: true, signal: done.signal });
  });
  try {
    return await Promise.race([work(), aborted]);
  } finally {
    done.abort();
  }
}

/** Whether the ledger still holds the cap table that a state was read from, or `undefined` when it does not say. */
async function isCapTableActive(
  client: LedgerJsonApiClient,
  { capTableContractId }: CapTableState,
  readScope: ReturnType<typeof ledgerReadScope>
): Promise<boolean | undefined> {
  try {
    const events = await client.getEventsByContractId({ contractId: capTableContractId, ...readScope });
    return !events.archived;
  } catch {
    // The missing objects are the error to report; this read only explains them.
    return undefined;
  }
}

async function missingObjectsError(
  client: LedgerJsonApiClient,
  cantonState: CapTableState,
  readScope: ReturnType<typeof ledgerReadScope>,
  missing: readonly SkippedCantonObject[],
  total: number
): Promise<OcpContractError> {
  const isActive = await isCapTableActive(client, cantonState, readScope);
  const names = missing
    .slice(0, MISSING_OBJECT_SAMPLE_SIZE)
    .map(({ entityType, objectId }) => (objectId === undefined ? entityType : `${entityType}/${objectId}`));
  const more = missing.length > names.length ? ` and ${missing.length - names.length} more` : '';
  const explanation =
    isActive === false
      ? 'The cap table was updated after its state was read. Read the state again and retry.'
      : 'They may be pruned, or not visible to the reading parties.';
  return new OcpContractError(
    `The ledger does not return ${missing.length} of the ${total} objects that the cap table lists: ` +
      `${names.join(', ')}${more}. ${explanation}`,
    {
      code: OcpErrorCodes.CONTRACT_NOT_FOUND,
      contractId: cantonState.capTableContractId,
      classification: isActive === false ? 'stale_cap_table_state' : 'missing_cap_table_objects',
      context: {
        operation: 'extractCantonOcfManifest',
        missingCount: missing.length,
        totalCount: total,
        missingObjects: names,
        capTableActive: isActive ?? 'unknown',
      },
    }
  );
}

/**
 * Extract all OCF objects from Canton and return them in manifest format.
 *
 * This function fetches all entities from a CapTable contract and transforms
 * them into an OCF manifest structure suitable for cap table processing.
 *
 * @param client - LedgerJsonApiClient instance
 * @param cantonState - CapTableState from getCapTableState
 * @param options - Extraction options
 * @returns OCF manifest with all objects grouped by category
 *
 * @example
 * ```typescript
 * import { getCapTableState, extractCantonOcfManifest } from '@open-captable-protocol/canton/replication';
 *
 * const cantonState = await getCapTableState(client, issuerPartyId);
 * if (cantonState) {
 *   const manifest = await extractCantonOcfManifest(client, cantonState);
 *   // manifest.stakeholders, manifest.stockClasses, manifest.transactions, etc.
 * }
 * ```
 */
export async function extractCantonOcfManifest(
  client: LedgerJsonApiClient,
  cantonState: CapTableState,
  options: ExtractCantonOcfOptions = {}
): Promise<OcfManifest> {
  return (await extractCantonOcfManifestWithReport(client, cantonState, options)).manifest;
}

/**
 * Extract like `extractCantonOcfManifest`, and also list the objects that a partial manifest lacks. Do not compute a
 * replication diff from a manifest with skipped objects: it cannot compare them.
 */
export async function extractCantonOcfManifestWithReport(
  client: LedgerJsonApiClient,
  cantonState: CapTableState,
  options: ExtractCantonOcfOptions = {}
): Promise<OcfExtractionReport> {
  const { verbose = false, failOnReadErrors = true, readAs, signal, onProgress } = options;
  const concurrency = requirePositiveInteger(options.concurrency ?? DEFAULT_EXTRACTION_CONCURRENCY, 'concurrency');
  const maxConsecutiveNetworkFailures = requirePositiveInteger(
    options.maxConsecutiveNetworkFailures ?? NETWORK_FAILURE_ROUNDS * concurrency,
    'maxConsecutiveNetworkFailures'
  );
  // eslint-disable-next-line no-console
  const logger = options.logger ?? (verbose ? (msg: string) => console.log(msg) : () => {});
  const log = (message: string): void => runBestEffort(() => logger(message));
  const readScope = ledgerReadScope({ readAs });

  // The cap table names its issuer by contract only. getCapTableState leaves the issuer out of contractIds when the
  // ledger does not return that contract, so there is nothing left to read: it is a missing object like any other.
  const missingIssuer: SkippedCantonObject[] =
    cantonState.issuerContractId && !cantonState.contractIds.get('issuer')?.size
      ? [
          {
            entityType: 'issuer',
            contractId: cantonState.issuerContractId,
            reason: 'not_found',
            message: 'The ledger did not return the issuer contract when the cap table state was read',
          },
        ]
      : [];

  const listedObjects = [...cantonState.contractIds].flatMap(([entityType, idToContractId]) =>
    [...idToContractId].map(([objectId, contractId]): ListedObject => ({ entityType, objectId, contractId }))
  );
  const total = listedObjects.length;
  // Results are kept by position, so the manifest does not depend on which read finishes first.
  const entries = new Array<ManifestEntry | undefined>(total);
  const skippedByPosition = new Array<SkippedCantonObject | undefined>(total);
  let completed = 0;
  const reportCompleted = (): void => {
    completed += 1;
    const progress = { completed, total: total + missingIssuer.length };
    runBestEffort(() => onProgress?.(progress));
  };
  let consecutiveNetworkFailures = 0;

  for (const { contractId, message } of missingIssuer) {
    log(`  ⚠️ No issuer [not_found]: ${message} (${contractId})`);
    reportCompleted();
  }

  await forEachConcurrently(listedObjects, concurrency, signal, async (listed, index, stopSignal) => {
    const { entityType, objectId, contractId } = listed;
    const name = `${entityType}/${objectId}`;

    for (let attempts = 1; entries[index] === undefined; attempts += 1) {
      try {
        entries[index] = await readManifestEntry(client, listed, readScope);
        consecutiveNetworkFailures = 0;
      } catch (error) {
        const cause = error instanceof Error ? error : new Error(String(error));
        const { classification, retryable, benignMissing } = analyzeContractReadFailure(error);
        if (attempts < MAX_READ_ATTEMPTS && retryable) {
          log(`  ⏳ Transient error fetching ${name}, retrying in ${READ_RETRY_DELAY_MS / 1000}s...`);
          await sleep(READ_RETRY_DELAY_MS, undefined, { signal: stopSignal });
          continue;
        }

        log(`  ⚠️ Failed to fetch ${name} [${classification}]: ${cause.message}`);
        consecutiveNetworkFailures = classification === 'network' ? consecutiveNetworkFailures + 1 : 0;
        // A small book has too few objects to reach the limit, so all of them failing is an outage as well.
        const isOutage = consecutiveNetworkFailures >= Math.min(maxConsecutiveNetworkFailures, total);
        if (isOutage || (failOnReadErrors && !benignMissing)) {
          const failure = `Failed to fetch ${name} (${classification})`;
          throw createDiagnosedContractReadError({
            message: failOnReadErrors
              ? failure
              : `Stopped after ${consecutiveNetworkFailures} reads in a row failed. ${failure}`,
            contractId,
            code: contractReadFailureCode(classification),
            cause,
            diagnostics: {
              classification,
              operation: 'extractCantonOcfManifest',
              entityType,
              objectId,
              contractId,
              attempts,
              ...readScope,
            },
          });
        }
        if (!failOnReadErrors) log('  -> Continuing with partial manifest because failOnReadErrors=false');
        skippedByPosition[index] = { ...listed, reason: classification, message: cause.message };
        break;
      }
    }

    if (stopSignal.aborted) return;
    reportCompleted();
  });

  const skipped = [...missingIssuer, ...skippedByPosition.filter((item) => item !== undefined)];
  if (failOnReadErrors && skipped.length > 0) {
    throw await unlessAborted(signal, async () =>
      missingObjectsError(client, cantonState, readScope, skipped, total + missingIssuer.length)
    );
  }

  const manifest: OcfManifest = {
    issuer: null,
    stockClasses: [],
    stockPlans: [],
    stakeholders: [],
    transactions: [],
    vestingTerms: [],
    valuations: [],
    documents: [],
    financings: [],
    stockLegendTemplates: [],
  };
  for (const entry of entries) {
    if (entry === undefined) continue;
    if (entry.section === 'issuer') {
      manifest.issuer = entry.data;
    } else {
      manifest[entry.section].push(entry.data);
    }
  }

  // Sort transactions by date with domain-aware same-day ordering
  // This matches the DB loader behavior (buildCaptableInput uses sortTransactions)
  // and is critical for consistent cap table processing results
  manifest.transactions = sortTransactions(manifest.transactions);

  return { manifest, skipped };
}

/**
 * Count the total number of OCF objects in a manifest.
 *
 * Accepts Partial<OcfManifest> to handle partial manifests (e.g. from buildCaptableInput
 * which may omit valuations, documents, or stockLegendTemplates).
 */
export function countManifestObjects(manifest: Partial<OcfManifest>): number {
  let count = manifest.issuer ? 1 : 0;
  count += (manifest.stakeholders ?? []).length;
  count += (manifest.stockClasses ?? []).length;
  count += (manifest.stockPlans ?? []).length;
  count += (manifest.vestingTerms ?? []).length;
  count += (manifest.transactions ?? []).length;
  count += (manifest.valuations ?? []).length;
  count += (manifest.documents ?? []).length;
  count += (manifest.financings ?? []).length;
  count += (manifest.stockLegendTemplates ?? []).length;
  return count;
}
