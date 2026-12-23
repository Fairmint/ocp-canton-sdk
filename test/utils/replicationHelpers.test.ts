/**
 * Tests for replication helpers for cap table synchronization.
 */

import type { OcfEntityType } from '../../src/functions/OpenCapTable/capTable/batchTypes';
import type { CantonRecordIndex, CantonSecurityHolder } from '../../src/functions/OpenCapTable/capTable/types';
import type { OcfManifest } from '../../src/utils/cantonOcfExtractor';
import {
  buildCantonOcfDataMap,
  type CantonOcfDataMap,
  computeReplicationDiff,
  type ComputeReplicationDiffOptions,
  getEntityTypeLabel,
  mapCategorizedTypeToEntityType,
  type SourceReplicationItem,
  TRANSACTION_SUBTYPE_MAP,
} from '../../src/utils/replicationHelpers';
import { requireFirst } from '../../src/utils/requireDefined';
import { validateOcfObject } from './ocfSchemaValidator';

// ============================================================================
// TRANSACTION_SUBTYPE_MAP Tests
// ============================================================================

describe('TRANSACTION_SUBTYPE_MAP', () => {
  it('has correct count of transaction types', () => {
    // 9 stock + 8 equity comp + 6 convertible + 6 warrant + 4 stock class adj + 2 stock plan + 3 vesting + 2 stakeholder
    // + 2 holds (Fairmint OCF extension)
    expect(Object.keys(TRANSACTION_SUBTYPE_MAP)).toHaveLength(42);
  });

  describe('Stock Transactions (9 types)', () => {
    const stockTypes: Array<[string, OcfEntityType]> = [
      ['TX_STOCK_ISSUANCE', 'stockIssuance'],
      ['TX_STOCK_CANCELLATION', 'stockCancellation'],
      ['TX_STOCK_TRANSFER', 'stockTransfer'],
      ['TX_STOCK_ACCEPTANCE', 'stockAcceptance'],
      ['TX_STOCK_CONVERSION', 'stockConversion'],
      ['TX_STOCK_REPURCHASE', 'stockRepurchase'],
      ['TX_STOCK_REISSUANCE', 'stockReissuance'],
      ['TX_STOCK_RETRACTION', 'stockRetraction'],
      ['TX_STOCK_CONSOLIDATION', 'stockConsolidation'],
    ];

    it.each(stockTypes)('maps %s to %s', (objectType, entityType) => {
      expect(TRANSACTION_SUBTYPE_MAP[objectType]).toBe(entityType);
    });
  });

  describe('Equity Compensation Transactions (8 types)', () => {
    const equityCompTypes: Array<[string, OcfEntityType]> = [
      ['TX_EQUITY_COMPENSATION_ISSUANCE', 'equityCompensationIssuance'],
      ['TX_EQUITY_COMPENSATION_CANCELLATION', 'equityCompensationCancellation'],
      ['TX_EQUITY_COMPENSATION_TRANSFER', 'equityCompensationTransfer'],
      ['TX_EQUITY_COMPENSATION_ACCEPTANCE', 'equityCompensationAcceptance'],
      ['TX_EQUITY_COMPENSATION_EXERCISE', 'equityCompensationExercise'],
      ['TX_EQUITY_COMPENSATION_RELEASE', 'equityCompensationRelease'],
      ['TX_EQUITY_COMPENSATION_REPRICING', 'equityCompensationRepricing'],
      ['TX_EQUITY_COMPENSATION_RETRACTION', 'equityCompensationRetraction'],
    ];

    it.each(equityCompTypes)('maps %s to %s', (objectType, entityType) => {
      expect(TRANSACTION_SUBTYPE_MAP[objectType]).toBe(entityType);
    });
  });

  describe('Convertible Transactions (6 types)', () => {
    const convertibleTypes: Array<[string, OcfEntityType]> = [
      ['TX_CONVERTIBLE_ISSUANCE', 'convertibleIssuance'],
      ['TX_CONVERTIBLE_CANCELLATION', 'convertibleCancellation'],
      ['TX_CONVERTIBLE_TRANSFER', 'convertibleTransfer'],
      ['TX_CONVERTIBLE_ACCEPTANCE', 'convertibleAcceptance'],
      ['TX_CONVERTIBLE_CONVERSION', 'convertibleConversion'],
      ['TX_CONVERTIBLE_RETRACTION', 'convertibleRetraction'],
    ];

    it.each(convertibleTypes)('maps %s to %s', (objectType, entityType) => {
      expect(TRANSACTION_SUBTYPE_MAP[objectType]).toBe(entityType);
    });
  });

  describe('Warrant Transactions (6 types)', () => {
    const warrantTypes: Array<[string, OcfEntityType]> = [
      ['TX_WARRANT_ISSUANCE', 'warrantIssuance'],
      ['TX_WARRANT_CANCELLATION', 'warrantCancellation'],
      ['TX_WARRANT_TRANSFER', 'warrantTransfer'],
      ['TX_WARRANT_ACCEPTANCE', 'warrantAcceptance'],
      ['TX_WARRANT_EXERCISE', 'warrantExercise'],
      ['TX_WARRANT_RETRACTION', 'warrantRetraction'],
    ];

    it.each(warrantTypes)('maps %s to %s', (objectType, entityType) => {
      expect(TRANSACTION_SUBTYPE_MAP[objectType]).toBe(entityType);
    });
  });

  describe('Stock Class Adjustments (4 types)', () => {
    const adjustmentTypes: Array<[string, OcfEntityType]> = [
      ['TX_STOCK_CLASS_AUTHORIZED_SHARES_ADJUSTMENT', 'stockClassAuthorizedSharesAdjustment'],
      ['TX_STOCK_CLASS_CONVERSION_RATIO_ADJUSTMENT', 'stockClassConversionRatioAdjustment'],
      ['TX_STOCK_CLASS_SPLIT', 'stockClassSplit'],
      ['TX_ISSUER_AUTHORIZED_SHARES_ADJUSTMENT', 'issuerAuthorizedSharesAdjustment'],
    ];

    it.each(adjustmentTypes)('maps %s to %s', (objectType, entityType) => {
      expect(TRANSACTION_SUBTYPE_MAP[objectType]).toBe(entityType);
    });
  });

  describe('Stock Plan Events (2 types)', () => {
    const stockPlanTypes: Array<[string, OcfEntityType]> = [
      ['TX_STOCK_PLAN_POOL_ADJUSTMENT', 'stockPlanPoolAdjustment'],
      ['TX_STOCK_PLAN_RETURN_TO_POOL', 'stockPlanReturnToPool'],
    ];

    it.each(stockPlanTypes)('maps %s to %s', (objectType, entityType) => {
      expect(TRANSACTION_SUBTYPE_MAP[objectType]).toBe(entityType);
    });
  });

  describe('Vesting Events (3 types)', () => {
    const vestingTypes: Array<[string, OcfEntityType]> = [
      ['TX_VESTING_ACCELERATION', 'vestingAcceleration'],
      ['TX_VESTING_EVENT', 'vestingEvent'],
      ['TX_VESTING_START', 'vestingStart'],
    ];

    it.each(vestingTypes)('maps %s to %s', (objectType, entityType) => {
      expect(TRANSACTION_SUBTYPE_MAP[objectType]).toBe(entityType);
    });
  });

  describe('Hold Transactions (2 types, Fairmint OCF extension)', () => {
    const holdTypes: Array<[string, OcfEntityType]> = [
      ['TX_STOCK_HOLD', 'stockHold'],
      ['TX_STOCK_HOLD_CANCELLATION', 'stockHoldCancellation'],
    ];

    it.each(holdTypes)('maps %s to %s', (objectType, entityType) => {
      expect(TRANSACTION_SUBTYPE_MAP[objectType]).toBe(entityType);
    });
  });

  describe('Stakeholder Events', () => {
    const stakeholderTypes: Array<[string, OcfEntityType]> = [
      ['CE_STAKEHOLDER_RELATIONSHIP', 'stakeholderRelationshipChangeEvent'],
      ['CE_STAKEHOLDER_STATUS', 'stakeholderStatusChangeEvent'],
    ];

    it.each(stakeholderTypes)('maps %s to %s', (objectType, entityType) => {
      expect(TRANSACTION_SUBTYPE_MAP[objectType]).toBe(entityType);
    });
  });

  it('does not map non-schema stakeholder event names', () => {
    expect(TRANSACTION_SUBTYPE_MAP['TX_STAKEHOLDER_RELATIONSHIP_CHANGE_EVENT']).toBeUndefined();
    expect(TRANSACTION_SUBTYPE_MAP['TX_STAKEHOLDER_STATUS_CHANGE_EVENT']).toBeUndefined();
  });

  it('keeps schema-supported PlanSecurity aliases out of the canonical lookup map', () => {
    // PlanSecurity values normalize to EquityCompensation before this canonical map is consulted.
    expect(TRANSACTION_SUBTYPE_MAP['TX_PLAN_SECURITY_ISSUANCE']).toBeUndefined();
    expect(TRANSACTION_SUBTYPE_MAP['TX_PLAN_SECURITY_EXERCISE']).toBeUndefined();
    expect(TRANSACTION_SUBTYPE_MAP['TX_PLAN_SECURITY_CANCELLATION']).toBeUndefined();
  });
});

// ============================================================================
// mapCategorizedTypeToEntityType Tests
// ============================================================================

describe('mapCategorizedTypeToEntityType', () => {
  describe('direct type mappings', () => {
    it('maps STAKEHOLDER to stakeholder', () => {
      expect(mapCategorizedTypeToEntityType('STAKEHOLDER', null)).toBe('stakeholder');
    });

    it('maps STOCK_CLASS to stockClass', () => {
      expect(mapCategorizedTypeToEntityType('STOCK_CLASS', null)).toBe('stockClass');
    });

    it('maps STOCK_PLAN to stockPlan', () => {
      expect(mapCategorizedTypeToEntityType('STOCK_PLAN', null)).toBe('stockPlan');
    });

    it('maps DOCUMENT directly (some DBs store this way)', () => {
      expect(mapCategorizedTypeToEntityType('DOCUMENT', null)).toBe('document');
    });

    it('maps FINANCING directly', () => {
      expect(mapCategorizedTypeToEntityType('FINANCING', null)).toBe('financing');
    });

    it('maps VESTING_TERMS directly', () => {
      expect(mapCategorizedTypeToEntityType('VESTING_TERMS', null)).toBe('vestingTerms');
    });

    it('maps VALUATION directly', () => {
      expect(mapCategorizedTypeToEntityType('VALUATION', null)).toBe('valuation');
    });

    it('maps STOCK_LEGEND_TEMPLATE directly', () => {
      expect(mapCategorizedTypeToEntityType('STOCK_LEGEND_TEMPLATE', null)).toBe('stockLegendTemplate');
    });
  });

  describe('OBJECT category subtypes', () => {
    it('maps OBJECT/DOCUMENT to document', () => {
      expect(mapCategorizedTypeToEntityType('OBJECT', 'DOCUMENT')).toBe('document');
    });

    it('maps OBJECT/FINANCING to financing', () => {
      expect(mapCategorizedTypeToEntityType('OBJECT', 'FINANCING')).toBe('financing');
    });

    it('maps OBJECT/VESTING_TERMS to vestingTerms', () => {
      expect(mapCategorizedTypeToEntityType('OBJECT', 'VESTING_TERMS')).toBe('vestingTerms');
    });

    it('maps OBJECT/VALUATION to valuation', () => {
      expect(mapCategorizedTypeToEntityType('OBJECT', 'VALUATION')).toBe('valuation');
    });

    it('maps OBJECT/STOCK_LEGEND_TEMPLATE to stockLegendTemplate', () => {
      expect(mapCategorizedTypeToEntityType('OBJECT', 'STOCK_LEGEND_TEMPLATE')).toBe('stockLegendTemplate');
    });

    it('returns null for unknown OBJECT subtype', () => {
      expect(mapCategorizedTypeToEntityType('OBJECT', 'UNKNOWN')).toBeNull();
    });

    it('does not treat inherited object properties as OBJECT subtypes', () => {
      expect(mapCategorizedTypeToEntityType('OBJECT', 'toString')).toBeNull();
    });

    it('returns null for OBJECT without subtype', () => {
      expect(mapCategorizedTypeToEntityType('OBJECT', null)).toBeNull();
    });
  });

  describe('TRANSACTION category subtypes', () => {
    it('maps TRANSACTION/TX_STOCK_ISSUANCE to stockIssuance', () => {
      expect(mapCategorizedTypeToEntityType('TRANSACTION', 'TX_STOCK_ISSUANCE')).toBe('stockIssuance');
    });

    it('maps TRANSACTION/TX_EQUITY_COMPENSATION_EXERCISE to equityCompensationExercise', () => {
      expect(mapCategorizedTypeToEntityType('TRANSACTION', 'TX_EQUITY_COMPENSATION_EXERCISE')).toBe(
        'equityCompensationExercise'
      );
    });

    it('maps TRANSACTION/TX_CONVERTIBLE_ISSUANCE to convertibleIssuance', () => {
      expect(mapCategorizedTypeToEntityType('TRANSACTION', 'TX_CONVERTIBLE_ISSUANCE')).toBe('convertibleIssuance');
    });

    it('maps TRANSACTION/CE_STAKEHOLDER_STATUS to stakeholderStatusChangeEvent', () => {
      expect(mapCategorizedTypeToEntityType('TRANSACTION', 'CE_STAKEHOLDER_STATUS')).toBe(
        'stakeholderStatusChangeEvent'
      );
    });

    it('returns null for unknown TRANSACTION subtype', () => {
      expect(mapCategorizedTypeToEntityType('TRANSACTION', 'TX_UNKNOWN')).toBeNull();
    });

    it('does not treat inherited object properties as TRANSACTION subtypes', () => {
      expect(mapCategorizedTypeToEntityType('TRANSACTION', 'toString')).toBeNull();
    });

    it('returns null for TRANSACTION without subtype', () => {
      expect(mapCategorizedTypeToEntityType('TRANSACTION', null)).toBeNull();
    });
  });

  describe('unknown types', () => {
    it('returns null for unknown category type', () => {
      expect(mapCategorizedTypeToEntityType('UNKNOWN', null)).toBeNull();
    });

    it('does not treat inherited object properties as direct types', () => {
      expect(mapCategorizedTypeToEntityType('toString', null)).toBeNull();
    });

    it('returns null for empty string', () => {
      expect(mapCategorizedTypeToEntityType('', null)).toBeNull();
    });
  });
});

// ============================================================================
// getEntityTypeLabel Tests
// ============================================================================

describe('getEntityTypeLabel', () => {
  describe('singular labels (count = 1)', () => {
    it('returns singular for stakeholder', () => {
      expect(getEntityTypeLabel('stakeholder', 1)).toBe('1 Stakeholder');
    });

    it('returns singular for stockClass', () => {
      expect(getEntityTypeLabel('stockClass', 1)).toBe('1 Stock Class');
    });

    it('returns singular for stockIssuance', () => {
      expect(getEntityTypeLabel('stockIssuance', 1)).toBe('1 Stock Issuance');
    });

    it('returns singular for financing', () => {
      expect(getEntityTypeLabel('financing', 1)).toBe('1 Financing');
    });
  });

  describe('plural labels (count != 1)', () => {
    it('returns plural for zero', () => {
      expect(getEntityTypeLabel('stakeholder', 0)).toBe('0 Stakeholders');
    });

    it('returns plural for multiple', () => {
      expect(getEntityTypeLabel('stockClass', 3)).toBe('3 Stock Classes');
    });

    it('returns plural for large numbers', () => {
      expect(getEntityTypeLabel('stockIssuance', 100)).toBe('100 Stock Issuances');
    });
  });

  describe('hold labels', () => {
    it('labels the hold pair', () => {
      expect(getEntityTypeLabel('stockHold', 1)).toBe('1 Stock Hold');
      expect(getEntityTypeLabel('stockHold', 2)).toBe('2 Stock Holds');
      expect(getEntityTypeLabel('stockHoldCancellation', 1)).toBe('1 Stock Hold Cancellation');
      expect(getEntityTypeLabel('stockHoldCancellation', 3)).toBe('3 Stock Hold Cancellations');
    });
  });

  describe('special plural forms', () => {
    it('handles vestingTerms (same singular/plural)', () => {
      expect(getEntityTypeLabel('vestingTerms', 1)).toBe('1 Vesting Terms');
      expect(getEntityTypeLabel('vestingTerms', 3)).toBe('3 Vesting Terms');
    });

    it('handles stockPlanReturnToPool plural', () => {
      expect(getEntityTypeLabel('stockPlanReturnToPool', 1)).toBe('1 Stock Plan Return to Pool');
      expect(getEntityTypeLabel('stockPlanReturnToPool', 3)).toBe('3 Stock Plan Returns to Pool');
    });
  });
});

// ============================================================================
// buildCantonOcfDataMap Tests
// ============================================================================

describe('buildCantonOcfDataMap', () => {
  const createEmptyManifest = (): OcfManifest => ({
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
  });

  describe('issuer handling', () => {
    it('adds issuer to the map when present', () => {
      const manifest = createEmptyManifest();
      manifest.issuer = { id: 'issuer-1', legal_name: 'Test Corp' };

      const result = buildCantonOcfDataMap(manifest);

      expect(result.get('issuer')?.get('issuer-1')).toEqual({
        id: 'issuer-1',
        legal_name: 'Test Corp',
      });
    });

    it('skips issuer when null', () => {
      const manifest = createEmptyManifest();
      manifest.issuer = null;

      const result = buildCantonOcfDataMap(manifest);

      expect(result.get('issuer')).toBeUndefined();
    });

    it('throws when issuer has no id', () => {
      const manifest = createEmptyManifest();
      manifest.issuer = { legal_name: 'Test Corp' };

      expect(() => buildCantonOcfDataMap(manifest)).toThrow("Invalid issuer: missing or invalid 'id' field");
    });
  });

  describe('core objects', () => {
    it('adds stakeholders to the map', () => {
      const manifest = createEmptyManifest();
      manifest.stakeholders = [
        { id: 'sh-1', name: 'Alice' },
        { id: 'sh-2', name: 'Bob' },
      ];

      const result = buildCantonOcfDataMap(manifest);

      expect(result.get('stakeholder')?.size).toBe(2);
      expect(result.get('stakeholder')?.get('sh-1')).toEqual({ id: 'sh-1', name: 'Alice' });
      expect(result.get('stakeholder')?.get('sh-2')).toEqual({ id: 'sh-2', name: 'Bob' });
    });

    it('adds stockClasses to the map', () => {
      const manifest = createEmptyManifest();
      manifest.stockClasses = [{ id: 'sc-1', name: 'Common' }];

      const result = buildCantonOcfDataMap(manifest);

      expect(result.get('stockClass')?.get('sc-1')).toEqual({ id: 'sc-1', name: 'Common' });
    });

    it('adds stockPlans to the map', () => {
      const manifest = createEmptyManifest();
      manifest.stockPlans = [{ id: 'sp-1', plan_name: '2024 Plan' }];

      const result = buildCantonOcfDataMap(manifest);

      expect(result.get('stockPlan')?.get('sp-1')).toEqual({ id: 'sp-1', plan_name: '2024 Plan' });
    });

    it('adds vestingTerms to the map', () => {
      const manifest = createEmptyManifest();
      manifest.vestingTerms = [{ id: 'vt-1', name: '4-year cliff' }];

      const result = buildCantonOcfDataMap(manifest);

      expect(result.get('vestingTerms')?.get('vt-1')).toEqual({ id: 'vt-1', name: '4-year cliff' });
    });

    it('adds valuations to the map', () => {
      const manifest = createEmptyManifest();
      manifest.valuations = [{ id: 'val-1', price_per_share: { amount: '10.00', currency: 'USD' } }];

      const result = buildCantonOcfDataMap(manifest);

      expect(result.get('valuation')?.get('val-1')).toBeDefined();
    });

    it('adds documents to the map', () => {
      const manifest = createEmptyManifest();
      manifest.documents = [{ id: 'doc-1', name: 'Stock Purchase Agreement' }];

      const result = buildCantonOcfDataMap(manifest);

      expect(result.get('document')?.get('doc-1')).toEqual({ id: 'doc-1', name: 'Stock Purchase Agreement' });
    });

    it('adds financings to the map', () => {
      const manifest = createEmptyManifest();
      manifest.financings = [{ id: 'financing-1', issuance_ids: ['issuance-1'] }];

      const result = buildCantonOcfDataMap(manifest);

      expect(result.get('financing')?.get('financing-1')).toEqual({
        id: 'financing-1',
        issuance_ids: ['issuance-1'],
      });
    });

    it('adds stockLegendTemplates to the map', () => {
      const manifest = createEmptyManifest();
      manifest.stockLegendTemplates = [{ id: 'slt-1', name: 'Rule 144' }];

      const result = buildCantonOcfDataMap(manifest);

      expect(result.get('stockLegendTemplate')?.get('slt-1')).toEqual({ id: 'slt-1', name: 'Rule 144' });
    });

    it('throws when core object has no id', () => {
      const manifest = createEmptyManifest();
      manifest.stakeholders = [{ name: 'No ID Stakeholder' }];

      expect(() => buildCantonOcfDataMap(manifest)).toThrow("Invalid stakeholder: missing or invalid 'id' field");
    });
  });

  describe('transactions', () => {
    it('categorizes stock transactions by object_type', () => {
      const manifest = createEmptyManifest();
      manifest.transactions = [
        { id: 'tx-1', object_type: 'TX_STOCK_ISSUANCE', date: '2024-01-01' },
        { id: 'tx-2', object_type: 'TX_STOCK_TRANSFER', date: '2024-02-01' },
      ];

      const result = buildCantonOcfDataMap(manifest);

      expect(result.get('stockIssuance')?.get('tx-1')).toEqual({
        id: 'tx-1',
        object_type: 'TX_STOCK_ISSUANCE',
        date: '2024-01-01',
      });
      expect(result.get('stockTransfer')?.get('tx-2')).toEqual({
        id: 'tx-2',
        object_type: 'TX_STOCK_TRANSFER',
        date: '2024-02-01',
      });
    });

    it('categorizes equity compensation transactions', () => {
      const manifest = createEmptyManifest();
      manifest.transactions = [
        { id: 'tx-1', object_type: 'TX_EQUITY_COMPENSATION_ISSUANCE' },
        { id: 'tx-2', object_type: 'TX_EQUITY_COMPENSATION_EXERCISE' },
      ];

      const result = buildCantonOcfDataMap(manifest);

      expect(result.get('equityCompensationIssuance')?.get('tx-1')).toBeDefined();
      expect(result.get('equityCompensationExercise')?.get('tx-2')).toBeDefined();
    });

    it('categorizes all transaction types correctly', () => {
      const manifest = createEmptyManifest();
      manifest.transactions = [
        { id: 'tx-conv', object_type: 'TX_CONVERTIBLE_ISSUANCE' },
        { id: 'tx-war', object_type: 'TX_WARRANT_EXERCISE' },
        { id: 'tx-vest', object_type: 'TX_VESTING_START' },
        { id: 'tx-adj', object_type: 'TX_STOCK_CLASS_SPLIT' },
      ];

      const result = buildCantonOcfDataMap(manifest);

      expect(result.get('convertibleIssuance')?.get('tx-conv')).toBeDefined();
      expect(result.get('warrantExercise')?.get('tx-war')).toBeDefined();
      expect(result.get('vestingStart')?.get('tx-vest')).toBeDefined();
      expect(result.get('stockClassSplit')?.get('tx-adj')).toBeDefined();
    });

    it('throws when transaction has no object_type', () => {
      const manifest = createEmptyManifest();
      manifest.transactions = [{ id: 'tx-1', date: '2024-01-01' }];

      expect(() => buildCantonOcfDataMap(manifest)).toThrow(
        "Invalid transaction: missing or invalid 'object_type' field"
      );
    });

    it('throws when transaction has non-string object_type', () => {
      const manifest = createEmptyManifest();
      manifest.transactions = [{ id: 'tx-1', object_type: 123 }];

      expect(() => buildCantonOcfDataMap(manifest)).toThrow(
        "Invalid transaction: missing or invalid 'object_type' field"
      );
    });

    it('throws when transaction has unsupported object_type', () => {
      const manifest = createEmptyManifest();
      manifest.transactions = [{ id: 'tx-1', object_type: 'TX_UNKNOWN_TYPE' }];

      expect(() => buildCantonOcfDataMap(manifest)).toThrow('Unsupported transaction object_type: TX_UNKNOWN_TYPE');
    });

    it('throws when transaction object_type is an inherited object property', () => {
      const manifest = createEmptyManifest();
      manifest.transactions = [{ id: 'tx-1', object_type: 'toString' }];

      expect(() => buildCantonOcfDataMap(manifest)).toThrow('Unsupported transaction object_type: toString');
    });

    it('throws when transaction has no id', () => {
      const manifest = createEmptyManifest();
      manifest.transactions = [{ object_type: 'TX_STOCK_ISSUANCE' }];

      expect(() => buildCantonOcfDataMap(manifest)).toThrow(
        "Invalid transaction (TX_STOCK_ISSUANCE): missing or invalid 'id' field"
      );
    });
  });

  describe('empty manifest', () => {
    it('returns empty map for empty manifest', () => {
      const manifest = createEmptyManifest();

      const result = buildCantonOcfDataMap(manifest);

      expect(result.size).toBe(0);
    });
  });
});

// ============================================================================
// computeReplicationDiff Tests
// ============================================================================

describe('computeReplicationDiff', () => {
  const createEmptyCantonState = (): CantonRecordIndex & { securityIds: Map<string, CantonSecurityHolder> } => ({
    entities: new Map(),
    contractIds: new Map(),
    securityIds: new Map(),
  });

  describe('create detection', () => {
    it('treats financing as an ordinary contract-backed create without reference preflight', () => {
      const financing = {
        object_type: 'FINANCING',
        id: 'financing-1',
        name: 'Series A',
        issuance_ids: ['missing-issuance'],
        date: '2026-01-15',
      };

      const diff = computeReplicationDiff([{ entityType: 'financing', data: financing }], createEmptyCantonState());

      expect(diff.creates).toEqual([
        {
          id: 'financing-1',
          entityType: 'financing',
          operation: 'create',
          data: financing,
        },
      ]);
      expect(diff.conflicts).toEqual([]);
    });

    it('detects items in source but not in Canton as creates', () => {
      const sourceItems: SourceReplicationItem[] = [
        { entityType: 'stakeholder', data: { id: 'sh-1', name: 'Alice' } },
        { entityType: 'stockClass', data: { id: 'sc-1', name: 'Common' } },
      ];
      const cantonState = createEmptyCantonState();

      const diff = computeReplicationDiff(sourceItems, cantonState);

      expect(diff.creates).toHaveLength(2);
      expect(diff.creates[0]).toEqual({
        id: 'sh-1',
        entityType: 'stakeholder',
        operation: 'create',
        data: { id: 'sh-1', name: 'Alice' },
      });
      expect(diff.edits).toHaveLength(0);
      expect(diff.deletes).toHaveLength(0);
      expect(diff.total).toBe(2);
    });

    it('skips items that already exist in Canton (no cantonOcfData)', () => {
      const sourceItems: SourceReplicationItem[] = [{ entityType: 'stakeholder', data: { id: 'sh-1' } }];
      const cantonState = createEmptyCantonState();
      cantonState.entities.set('stakeholder', new Set(['sh-1']));

      const diff = computeReplicationDiff(sourceItems, cantonState);

      expect(diff.creates).toHaveLength(0);
      expect(diff.edits).toHaveLength(0);
      expect(diff.total).toBe(0);
    });
  });

  describe('edit detection with cantonOcfData', () => {
    it('detects edits when data differs', () => {
      const sourceItems: SourceReplicationItem[] = [
        { entityType: 'stakeholder', data: { id: 'sh-1', name: 'Alice Updated' } },
      ];
      const cantonState = createEmptyCantonState();
      cantonState.entities.set('stakeholder', new Set(['sh-1']));

      const cantonOcfData: CantonOcfDataMap = new Map([
        ['stakeholder', new Map([['sh-1', { id: 'sh-1', name: 'Alice Original' }]])],
      ]);

      const diff = computeReplicationDiff(sourceItems, cantonState, { cantonOcfData });

      expect(diff.creates).toHaveLength(0);
      expect(diff.edits).toHaveLength(1);
      expect(diff.edits[0]).toEqual({
        id: 'sh-1',
        entityType: 'stakeholder',
        operation: 'edit',
        data: { id: 'sh-1', name: 'Alice Updated' },
        differences: ['name: "Alice Updated" !== "Alice Original"'],
      });
    });

    it.each<[OcfEntityType, string]>([
      ['stockIssuance', 'TX_STOCK_ISSUANCE'],
      ['equityCompensationIssuance', 'TX_EQUITY_COMPENSATION_ISSUANCE'],
      ['valuation', 'VALUATION'],
      ['stockClassAuthorizedSharesAdjustment', 'TX_STOCK_CLASS_AUTHORIZED_SHARES_ADJUSTMENT'],
      ['stockClassConversionRatioAdjustment', 'TX_STOCK_CLASS_CONVERSION_RATIO_ADJUSTMENT'],
      ['stockClassSplit', 'TX_STOCK_CLASS_SPLIT'],
    ])('detects a %s moved to another stock class', (entityType, object_type) => {
      const record = (stock_class_id: string) => ({ object_type, id: 'record-1', stock_class_id });
      const edits = (source: string, ledger: string) =>
        computeReplicationDiff(
          [{ entityType, data: record(source) }],
          { ...createEmptyCantonState(), entities: new Map([[entityType, new Set(['record-1'])]]) },
          { cantonOcfData: new Map([[entityType, new Map([['record-1', record(ledger)]])]]) }
        ).edits;

      expect(edits('class-1', 'class-1')).toEqual([]);
      expect(edits('class-2', 'class-1')).toMatchObject([
        { id: 'record-1', differences: ['stock_class_id: "class-2" !== "class-1"'] },
      ]);
    });

    it('compares the deprecated stock_class_id of a stock plan as its stock_class_ids', () => {
      const plan = { object_type: 'STOCK_PLAN', id: 'plan-1', plan_name: 'Plan', initial_shares_reserved: '1' };
      const cantonState = createEmptyCantonState();
      cantonState.entities.set('stockPlan', new Set(['plan-1']));
      const editsAgainst = (stock_class_ids: string[]) =>
        computeReplicationDiff(
          [{ entityType: 'stockPlan', data: { ...plan, stock_class_id: 'class-1' } }],
          cantonState,
          { cantonOcfData: new Map([['stockPlan', new Map([['plan-1', { ...plan, stock_class_ids }]])]]) }
        ).edits;

      expect(editsAgainst(['class-1'])).toEqual([]);
      expect(editsAgainst(['class-2'])).toHaveLength(1);
    });

    it('detects changed vestings, unless the caller says the source computes them', () => {
      const issuance = (amount: string) => ({ id: 'tx-1', vestings: [{ date: '2024-02-01', amount }] });
      const cantonState = createEmptyCantonState();
      cantonState.entities.set('stockIssuance', new Set(['tx-1']));
      const sourceItems: SourceReplicationItem[] = [{ entityType: 'stockIssuance', data: issuance('5') }];
      const cantonOcfData: CantonOcfDataMap = new Map([['stockIssuance', new Map([['tx-1', issuance('9')]])]]);

      expect(computeReplicationDiff(sourceItems, cantonState, { cantonOcfData }).edits).toHaveLength(1);
      expect(
        computeReplicationDiff(sourceItems, cantonState, { cantonOcfData, ignoredFields: ['vestings'] }).edits
      ).toEqual([]);
    });

    it('skips items when data is equal', () => {
      const sourceItems: SourceReplicationItem[] = [{ entityType: 'stakeholder', data: { id: 'sh-1', name: 'Alice' } }];
      const cantonState = createEmptyCantonState();
      cantonState.entities.set('stakeholder', new Set(['sh-1']));

      const cantonOcfData: CantonOcfDataMap = new Map([
        ['stakeholder', new Map([['sh-1', { id: 'sh-1', name: 'Alice' }]])],
      ]);

      const diff = computeReplicationDiff(sourceItems, cantonState, { cantonOcfData });

      expect(diff.creates).toHaveLength(0);
      expect(diff.edits).toHaveLength(0);
      expect(diff.total).toBe(0);
    });

    it('handles semantic equality (numeric precision with trailing zeros)', () => {
      const sourceItems: SourceReplicationItem[] = [
        { entityType: 'valuation', data: { id: 'val-1', price_per_share: { amount: '10.00', currency: 'USD' } } },
      ];
      const cantonState = createEmptyCantonState();
      cantonState.entities.set('valuation', new Set(['val-1']));

      // Same semantically - ocfDeepEqual normalizes numeric strings (10.00 == 10)
      const cantonOcfData: CantonOcfDataMap = new Map([
        ['valuation', new Map([['val-1', { id: 'val-1', price_per_share: { amount: '10', currency: 'USD' } }]])],
      ]);

      const diff = computeReplicationDiff(sourceItems, cantonState, { cantonOcfData });

      // ocfDeepEqual considers "10.00" and "10" equal
      expect(diff.edits).toHaveLength(0);
    });

    it('detects reason_text changes for non-deprecated entities', async () => {
      const sourceData = {
        id: 'tx-1',
        object_type: 'TX_STOCK_CANCELLATION',
        date: '2024-01-15',
        security_id: 'sec-1',
        quantity: '100',
        reason_text: 'Corrected reason',
        comments: [],
      };
      const cantonData = {
        id: 'tx-1',
        object_type: 'TX_STOCK_CANCELLATION',
        date: '2024-01-15',
        security_id: 'sec-1',
        quantity: '100',
        reason_text: 'Original reason',
        comments: [],
      };
      await validateOcfObject(sourceData);
      await validateOcfObject(cantonData);

      const sourceItems: SourceReplicationItem[] = [{ entityType: 'stockCancellation', data: sourceData }];
      const cantonState = createEmptyCantonState();
      cantonState.entities.set('stockCancellation', new Set(['tx-1']));

      const cantonOcfData: CantonOcfDataMap = new Map([['stockCancellation', new Map([['tx-1', cantonData]])]]);

      const diff = computeReplicationDiff(sourceItems, cantonState, { cantonOcfData });

      expect(diff.edits).toHaveLength(1);
      expect(requireFirst(diff.edits, 'replication edit').id).toBe('tx-1');
    });

    it('detects an issuance moved to another class as an edit', async () => {
      const cantonData = {
        object_type: 'TX_STOCK_ISSUANCE',
        id: 'iss-1',
        date: '2024-01-15',
        security_id: 'sec-1',
        custom_id: 'CS-1',
        stakeholder_id: 'sh-1',
        stock_class_id: 'sc-x',
        share_price: { amount: '1', currency: 'USD' },
        quantity: '100',
        security_law_exemptions: [],
        stock_legend_ids: [],
      };
      const sourceData = { ...cantonData, stock_class_id: 'sc-a' };
      await validateOcfObject(sourceData);
      await validateOcfObject(cantonData);

      const sourceItems: SourceReplicationItem[] = [{ entityType: 'stockIssuance', data: sourceData }];
      const cantonState = createEmptyCantonState();
      cantonState.entities.set('stockIssuance', new Set(['iss-1']));

      const cantonOcfData: CantonOcfDataMap = new Map([['stockIssuance', new Map([['iss-1', cantonData]])]]);

      const diff = computeReplicationDiff(sourceItems, cantonState, { cantonOcfData });

      expect(diff.edits.map((item) => item.id)).toEqual(['iss-1']);
    });

    it("treats a stock plan's deprecated stock_class_id beside its stock_class_ids as equivalent", async () => {
      const cantonPlan = {
        object_type: 'STOCK_PLAN',
        id: 'plan-1',
        plan_name: 'Plan',
        initial_shares_reserved: '1000',
        stock_class_ids: ['sc-a'],
      };
      await validateOcfObject(cantonPlan);
      // A stale singular field left beside the list the plan is composed of.
      const sourcePlan = { ...cantonPlan, stock_class_id: 'sc-x' };

      const sourceItems: SourceReplicationItem[] = [{ entityType: 'stockPlan', data: sourcePlan }];
      const cantonState = createEmptyCantonState();
      cantonState.entities.set('stockPlan', new Set(['plan-1']));

      const cantonOcfData: CantonOcfDataMap = new Map([['stockPlan', new Map([['plan-1', cantonPlan]])]]);

      const diff = computeReplicationDiff(sourceItems, cantonState, { cantonOcfData });

      expect(diff.edits).toHaveLength(0);
      expect(diff.total).toBe(0);
    });

    it('treats stakeholder current_relationship as equivalent to current_relationships', async () => {
      const sourceStakeholder = {
        object_type: 'STAKEHOLDER',
        id: 'sh-1',
        name: { legal_name: 'Alice Doe' },
        stakeholder_type: 'INDIVIDUAL',
        current_relationship: 'INVESTOR',
      };
      const cantonStakeholder = {
        object_type: 'STAKEHOLDER',
        id: 'sh-1',
        name: { legal_name: 'Alice Doe' },
        stakeholder_type: 'INDIVIDUAL',
        current_relationships: ['INVESTOR'],
      };
      await validateOcfObject(sourceStakeholder);
      await validateOcfObject(cantonStakeholder);

      const sourceItems: SourceReplicationItem[] = [{ entityType: 'stakeholder', data: sourceStakeholder }];
      const cantonState = createEmptyCantonState();
      cantonState.entities.set('stakeholder', new Set(['sh-1']));

      const cantonOcfData: CantonOcfDataMap = new Map([['stakeholder', new Map([['sh-1', cantonStakeholder]])]]);

      const diff = computeReplicationDiff(sourceItems, cantonState, { cantonOcfData });

      expect(diff.creates).toHaveLength(0);
      expect(diff.edits).toHaveLength(0);
      expect(diff.total).toBe(0);
    });

    it('treats stakeholder current_relationships with different order as equivalent', async () => {
      const sourceStakeholder = {
        object_type: 'STAKEHOLDER',
        id: 'sh-1',
        name: { legal_name: 'Alice Doe' },
        stakeholder_type: 'INDIVIDUAL',
        current_relationships: ['INVESTOR', 'FOUNDER'],
      };
      const cantonStakeholder = {
        object_type: 'STAKEHOLDER',
        id: 'sh-1',
        name: { legal_name: 'Alice Doe' },
        stakeholder_type: 'INDIVIDUAL',
        current_relationships: ['FOUNDER', 'INVESTOR'],
      };
      await validateOcfObject(sourceStakeholder);
      await validateOcfObject(cantonStakeholder);

      const sourceItems: SourceReplicationItem[] = [{ entityType: 'stakeholder', data: sourceStakeholder }];
      const cantonState = createEmptyCantonState();
      cantonState.entities.set('stakeholder', new Set(['sh-1']));

      const cantonOcfData: CantonOcfDataMap = new Map([['stakeholder', new Map([['sh-1', cantonStakeholder]])]]);

      const diff = computeReplicationDiff(sourceItems, cantonState, { cantonOcfData });

      expect(diff.creates).toHaveLength(0);
      expect(diff.edits).toHaveLength(0);
      expect(diff.total).toBe(0);
    });

    describe('contact details without a phone number or an email', () => {
      const stakeholder = {
        object_type: 'STAKEHOLDER',
        id: 'sh-1',
        name: { legal_name: 'Alice Doe' },
        stakeholder_type: 'INDIVIDUAL',
      };
      const reachable = { contact_info: { emails: [{ email_type: 'OTHER', email_address: 'alice@example.com' }] } };
      const nameOnly = { primary_contact: { name: { legal_name: 'Bob Roe' }, emails: [] } };

      const plannedEdits = async (source: object, canton: object): Promise<number> => {
        const sourceData = { ...stakeholder, ...source };
        const cantonData = { ...stakeholder, ...canton };
        await validateOcfObject(sourceData);
        const cantonState = createEmptyCantonState();
        cantonState.entities.set('stakeholder', new Set(['sh-1']));
        const diff = computeReplicationDiff([{ entityType: 'stakeholder', data: sourceData }], cantonState, {
          cantonOcfData: new Map([['stakeholder', new Map([['sh-1', cantonData]])]]),
        });
        return diff.edits.length;
      };

      it.each([{ emails: [] }, { phone_numbers: [] }, { phone_numbers: [], emails: [] }])(
        'treats contact_info %j as absent',
        async (contact_info) => {
          expect(await plannedEdits({ contact_info }, {})).toBe(0);
          expect(await plannedEdits({ contact_info }, { contact_info: null })).toBe(0);
          expect(await plannedEdits({}, { contact_info })).toBe(0);

          expect(await plannedEdits({ contact_info }, reachable)).toBe(1);
          expect(await plannedEdits(reachable, { contact_info })).toBe(1);
        }
      );

      it('reports a primary contact that has only a name', async () => {
        expect(await plannedEdits(nameOnly, {})).toBe(1);
      });
    });

    it('throws when cantonOcfData is incomplete', () => {
      const sourceItems: SourceReplicationItem[] = [{ entityType: 'stakeholder', data: { id: 'sh-1' } }];
      const cantonState = createEmptyCantonState();
      cantonState.entities.set('stakeholder', new Set(['sh-1']));

      // cantonOcfData provided but missing the stakeholder type
      const cantonOcfData: CantonOcfDataMap = new Map();

      expect(() => computeReplicationDiff(sourceItems, cantonState, { cantonOcfData })).toThrow(
        'Inconsistent cantonOcfData: missing OCF data for entityType="stakeholder"'
      );
    });

    it('throws when cantonOcfData is missing specific item', () => {
      const sourceItems: SourceReplicationItem[] = [{ entityType: 'stakeholder', data: { id: 'sh-1' } }];
      const cantonState = createEmptyCantonState();
      cantonState.entities.set('stakeholder', new Set(['sh-1']));

      // cantonOcfData has stakeholder type but missing sh-1
      const cantonOcfData: CantonOcfDataMap = new Map([['stakeholder', new Map([['sh-other', { id: 'sh-other' }]])]]);

      expect(() => computeReplicationDiff(sourceItems, cantonState, { cantonOcfData })).toThrow(
        'Inconsistent cantonOcfData: missing OCF data for entityType="stakeholder", id="sh-1"'
      );
    });

    it('throws when source item data is null', () => {
      const sourceItems: SourceReplicationItem[] = [{ entityType: 'stakeholder', data: null }];
      const cantonState = createEmptyCantonState();
      cantonState.entities.set('stakeholder', new Set(['sh-1']));

      const cantonOcfData: CantonOcfDataMap = new Map([['stakeholder', new Map([['sh-1', { id: 'sh-1' }]])]]);

      expect(() => computeReplicationDiff(sourceItems, cantonState, { cantonOcfData })).toThrow(
        'Invalid source data for entityType="stakeholder": expected object, got null'
      );
    });

    it('throws when source item data is undefined', () => {
      const sourceItems: SourceReplicationItem[] = [{ entityType: 'stakeholder', data: undefined }];
      const cantonState = createEmptyCantonState();
      cantonState.entities.set('stakeholder', new Set(['sh-1']));

      const cantonOcfData: CantonOcfDataMap = new Map([['stakeholder', new Map([['sh-1', { id: 'sh-1' }]])]]);

      expect(() => computeReplicationDiff(sourceItems, cantonState, { cantonOcfData })).toThrow(
        'Invalid source data for entityType="stakeholder": expected object, got undefined'
      );
    });

    it('throws when source item data is an array', () => {
      const sourceItems: SourceReplicationItem[] = [{ entityType: 'stakeholder', data: [] as unknown }];
      const cantonState = createEmptyCantonState();
      cantonState.entities.set('stakeholder', new Set(['sh-1']));

      const cantonOcfData: CantonOcfDataMap = new Map([['stakeholder', new Map([['sh-1', { id: 'sh-1' }]])]]);

      expect(() => computeReplicationDiff(sourceItems, cantonState, { cantonOcfData })).toThrow(
        'Invalid source data for entityType="stakeholder": expected object, got array'
      );
    });

    it('throws when source item data is a primitive', () => {
      const sourceItems: SourceReplicationItem[] = [{ entityType: 'stakeholder', data: 'string' }];
      const cantonState = createEmptyCantonState();
      cantonState.entities.set('stakeholder', new Set(['sh-1']));

      const cantonOcfData: CantonOcfDataMap = new Map([['stakeholder', new Map([['sh-1', { id: 'sh-1' }]])]]);

      expect(() => computeReplicationDiff(sourceItems, cantonState, { cantonOcfData })).toThrow(
        'Invalid source data for entityType="stakeholder": expected object, got string'
      );
    });

    it('throws when source data.id is missing', () => {
      const sourceItems: SourceReplicationItem[] = [{ entityType: 'stakeholder', data: { name: 'Alice' } }];
      const cantonState = createEmptyCantonState();

      expect(() => computeReplicationDiff(sourceItems, cantonState)).toThrow(
        'Invalid source data for entityType="stakeholder": missing or invalid canonical object id at "data.id"'
      );
    });
  });

  describe('delete detection', () => {
    it('detects items in Canton but not in source as deletes', () => {
      const sourceItems: SourceReplicationItem[] = [];
      const cantonState = createEmptyCantonState();
      cantonState.entities.set('stakeholder', new Set(['sh-1', 'sh-2']));

      const diff = computeReplicationDiff(sourceItems, cantonState);

      expect(diff.deletes).toHaveLength(2);
      expect(diff.deletes).toContainEqual({
        id: 'sh-1',
        entityType: 'stakeholder',
        operation: 'delete',
      });
      expect(diff.deletes).toContainEqual({
        id: 'sh-2',
        entityType: 'stakeholder',
        operation: 'delete',
      });
    });

    it('only deletes items not in source', () => {
      const sourceItems: SourceReplicationItem[] = [{ entityType: 'stakeholder', data: { id: 'sh-1' } }];
      const cantonState = createEmptyCantonState();
      cantonState.entities.set('stakeholder', new Set(['sh-1', 'sh-2']));

      const diff = computeReplicationDiff(sourceItems, cantonState);

      expect(diff.deletes).toHaveLength(1);
      expect(requireFirst(diff.deletes, 'replication delete').id).toBe('sh-2');
    });
  });

  describe('the issuer, which the contract only lets a batch edit', () => {
    const issuer = (id: string, legal_name = 'Example Inc.') => ({
      entityType: 'issuer' as const,
      data: { object_type: 'ISSUER', id, legal_name, formation_date: '2015-01-01', country_of_formation: 'US' },
    });
    const diffWith = (sourceItems: SourceReplicationItem[], cantonIssuer?: ReturnType<typeof issuer>) => {
      const cantonState = createEmptyCantonState();
      if (!cantonIssuer) return computeReplicationDiff(sourceItems, cantonState);
      cantonState.entities.set('issuer', new Set([cantonIssuer.data.id]));
      return computeReplicationDiff(sourceItems, cantonState, {
        cantonOcfData: new Map([['issuer', new Map([[cantonIssuer.data.id, cantonIssuer.data]])]]),
      });
    };

    it.each([
      ['is missing in the source', [], issuer('a'), { kind: 'missing_in_source', cantonId: 'a' }],
      ['has another id', [issuer('b')], issuer('a'), { kind: 'different_id', sourceId: 'b', cantonId: 'a' }],
      ['is in the source twice', [issuer('a'), issuer('b')], issuer('a'), { kind: 'different_id', sourceId: 'b' }],
      ['was not found on Canton', [issuer('a')], undefined, { kind: 'missing_on_canton', sourceId: 'a' }],
      ['is missing on both sides', [], undefined, { kind: 'missing_on_canton' }],
    ])('is neither created nor deleted, but reported, when it %s', (_case, sourceItems, cantonIssuer, mismatch) => {
      expect(diffWith(sourceItems, cantonIssuer)).toMatchObject({
        creates: [],
        edits: [],
        deletes: [],
        total: 0,
        issuerMismatch: mismatch,
      });
    });

    it('is edited, and no mismatch, when the ids agree', () => {
      const diff = diffWith([issuer('a', 'New Name Inc.')], issuer('a'));
      expect(diff.edits.map(({ id }) => id)).toEqual(['a']);
      expect(diff).not.toHaveProperty('issuerMismatch');
      expect(diffWith([issuer('a')], issuer('a'))).toMatchObject({ total: 0 });
    });
  });

  describe('register-written hold records', () => {
    it('never plans a delete for a hold on the book: only the register writes the hold pair', () => {
      const cantonState = createEmptyCantonState();
      cantonState.entities.set('stockHold', new Set(['hold-1']));
      cantonState.entities.set('stockHoldCancellation', new Set(['cancel-1']));
      cantonState.entities.set('stakeholder', new Set(['sh-1']));

      const diff = computeReplicationDiff([], cantonState);

      expect(diff.deletes).toEqual([{ id: 'sh-1', entityType: 'stakeholder', operation: 'delete' }]);
    });

    it('never plans a create or an edit for a hold in the source', () => {
      const hold = {
        object_type: 'TX_STOCK_HOLD',
        id: 'hold-1',
        date: '2026-01-15',
        security_id: 'sec-1',
        hold_type: 'STOP_TRANSFER',
        reference: 'case-1',
        reason_text: 'court order',
      };
      const cantonState = createEmptyCantonState();
      cantonState.entities.set('stockHold', new Set(['hold-1']));

      const diff = computeReplicationDiff([{ entityType: 'stockHold', data: hold }], cantonState);
      const created = computeReplicationDiff([{ entityType: 'stockHold', data: hold }], createEmptyCantonState());

      expect(diff.total).toBe(0);
      expect(created.total).toBe(0);
    });
  });

  describe('duplicate handling', () => {
    it('skips duplicate source items', () => {
      const sourceItems: SourceReplicationItem[] = [
        { entityType: 'stakeholder', data: { id: 'sh-1', version: 1 } },
        { entityType: 'stakeholder', data: { id: 'sh-1', version: 2 } },
      ];
      const cantonState = createEmptyCantonState();

      const diff = computeReplicationDiff(sourceItems, cantonState);

      expect(diff.creates).toHaveLength(1);
      expect(requireFirst(diff.creates, 'replication create').data).toEqual({ id: 'sh-1', version: 1 }); // First occurrence wins
    });

    it('reports each skipped item and whether its data is lost', () => {
      const diff = computeReplicationDiff(
        [
          { entityType: 'stockIssuance', data: { id: 'tx-1', security_id: 'sec-1', quantity: '10' } },
          { entityType: 'stockIssuance', data: { id: 'tx-1', security_id: 'sec-1', quantity: '10.0' } },
          { entityType: 'stockIssuance', data: { id: 'tx-1', security_id: 'sec-1', quantity: '99999' } },
          { entityType: 'stakeholder', data: { id: 'tx-1' } },
        ],
        createEmptyCantonState()
      );

      expect(diff.duplicates).toEqual([
        { entityType: 'stockIssuance', id: 'tx-1', identical: true },
        { entityType: 'stockIssuance', id: 'tx-1', identical: false },
      ]);
      expect(diff.creates).toHaveLength(2);
      expect(diff.total).toBe(2);
      expect(diff.conflicts).toEqual([]);
    });

    it('compares a repeat without the fields the caller ignores', () => {
      const issuance = (quantity: string, amount: string): SourceReplicationItem => ({
        entityType: 'stockIssuance',
        data: { id: 'tx-1', security_id: 'sec-1', quantity, vestings: [{ date: '2025-01-01', amount }] },
      });
      const identical = (repeat: SourceReplicationItem, ignoredFields?: string[]) =>
        computeReplicationDiff([issuance('10', '1'), repeat], createEmptyCantonState(), {
          ignoredFields,
        }).duplicates.map((duplicate) => duplicate.identical);

      expect(identical(issuance('10', '2'))).toEqual([false]);
      expect(identical(issuance('10', '2'), ['vestings'])).toEqual([true]);
      expect(identical(issuance('11', '2'), ['vestings'])).toEqual([false]);
    });

    it('reports a repeat that cannot be normalized as different', () => {
      const conflicting = { id: 'tx-1', object_type: 'TX_EQUITY_COMPENSATION_ISSUANCE' };
      const diff = computeReplicationDiff(
        [
          { entityType: 'equityCompensationIssuance', data: conflicting },
          {
            entityType: 'equityCompensationIssuance',
            data: { ...conflicting, compensation_type: 'OPTION_ISO', option_grant_type: 'NSO' },
          },
        ],
        createEmptyCantonState()
      );

      expect(diff.duplicates).toEqual([{ entityType: 'equityCompensationIssuance', id: 'tx-1', identical: false }]);
    });
  });

  describe('equity compensation entity kinds', () => {
    it('uses the canonical equityCompensation type for Canton lookup', () => {
      const sourceItems: SourceReplicationItem[] = [
        { entityType: 'equityCompensationIssuance', data: { id: 'eq-1', date: '2024-01-01' } },
      ];
      const cantonState = createEmptyCantonState();
      cantonState.entities.set('equityCompensationIssuance', new Set(['eq-1']));

      // Canton has same data - should not trigger edit
      const cantonOcfData: CantonOcfDataMap = new Map([
        ['equityCompensationIssuance', new Map([['eq-1', { id: 'eq-1', date: '2024-01-01' }]])],
      ]);

      const diff = computeReplicationDiff(sourceItems, cantonState, { cantonOcfData });

      // Should NOT create (exists in Canton under the canonical type)
      expect(diff.creates).toHaveLength(0);
      // Should NOT edit (data is identical)
      expect(diff.edits).toHaveLength(0);
    });

    it('detects edits for canonical equityCompensation items with data changes', () => {
      const sourceItems: SourceReplicationItem[] = [
        { entityType: 'equityCompensationIssuance', data: { id: 'eq-1', date: '2024-02-01' } }, // Updated date
      ];
      const cantonState = createEmptyCantonState();
      cantonState.entities.set('equityCompensationIssuance', new Set(['eq-1']));

      const cantonOcfData: CantonOcfDataMap = new Map([
        ['equityCompensationIssuance', new Map([['eq-1', { id: 'eq-1', date: '2024-01-01' }]])],
      ]);

      const diff = computeReplicationDiff(sourceItems, cantonState, { cantonOcfData });

      expect(diff.creates).toHaveLength(0);
      expect(diff.edits).toHaveLength(1);
      const edit = requireFirst(diff.edits, 'replication edit');
      expect(edit.id).toBe('eq-1');
      expect(edit.entityType).toBe('equityCompensationIssuance');
    });
  });

  describe('security_id conflict detection', () => {
    it('detects conflict when issuance create has security_id already on Canton', () => {
      const sourceItems: SourceReplicationItem[] = [
        { entityType: 'stockIssuance', data: { id: 'tx-new', security_id: 'sec-existing', stakeholder_id: 'sh-1' } },
      ];
      const cantonState = createEmptyCantonState();
      // Canton already has a different issuance holding the same security_id
      cantonState.securityIds.set('sec-existing', { entityType: 'stockIssuance', id: 'tx-held' });

      const diff = computeReplicationDiff(sourceItems, cantonState);

      // Item still appears in creates (the canonical object ID is missing from Canton)
      expect(diff.creates).toHaveLength(1);
      expect(requireFirst(diff.creates, 'replication create').id).toBe('tx-new');
      // But conflict is flagged
      expect(diff.conflicts).toHaveLength(1);
      const conflict = requireFirst(diff.conflicts, 'replication conflict');
      expect(conflict.id).toBe('tx-new');
      expect(conflict.securityId).toBe('sec-existing');
      expect(conflict.entityType).toBe('stockIssuance');
      expect(conflict.message).toContain('security_id="sec-existing"');
      expect(conflict.message).toContain('already exists on Canton');
    });

    it.each([
      ['stockIssuance', 'Stock Issuance'],
      ['convertibleIssuance', 'Convertible Issuance'],
      ['equityCompensationIssuance', 'Equity Compensation Issuance'],
      ['warrantIssuance', 'Warrant Issuance'],
    ] as const)('detects conflict for %s against the book’s one set of security IDs', (entityType, label) => {
      const sourceItems: SourceReplicationItem[] = [{ entityType, data: { id: 'tx-dup', security_id: 'sec-dup' } }];
      const cantonState = createEmptyCantonState();
      cantonState.securityIds.set('sec-dup', { entityType, id: 'tx-held' });

      const diff = computeReplicationDiff(sourceItems, cantonState);

      expect(diff.conflicts).toHaveLength(1);
      const conflict = requireFirst(diff.conflicts, 'replication conflict');
      expect(conflict.entityType).toBe(entityType);
      expect(conflict.message).toContain(label);
    });

    it('detects conflict across instruments because security IDs are unique across the whole book', () => {
      // The book's security_id belongs to a warrant; a new stock issuance must not reuse it.
      const sourceItems: SourceReplicationItem[] = [
        { entityType: 'stockIssuance', data: { id: 'stock-new', security_id: 'sec-held-by-warrant' } },
        { entityType: 'warrantIssuance', data: { id: 'warrant-1' } },
      ];
      const cantonState = createEmptyCantonState();
      cantonState.entities.set('warrantIssuance', new Set(['warrant-1']));
      cantonState.securityIds.set('sec-held-by-warrant', { entityType: 'warrantIssuance', id: 'warrant-1' });

      const diff = computeReplicationDiff(sourceItems, cantonState);

      expect(diff.conflicts).toHaveLength(1);
      const conflict = requireFirst(diff.conflicts, 'replication conflict');
      expect(conflict.entityType).toBe('stockIssuance');
      expect(conflict.securityId).toBe('sec-held-by-warrant');
    });

    it('no conflict when security_id is new', () => {
      const sourceItems: SourceReplicationItem[] = [
        { entityType: 'stockIssuance', data: { id: 'tx-new', security_id: 'sec-new' } },
      ];
      const cantonState = createEmptyCantonState();
      cantonState.securityIds.set('sec-other', { entityType: 'stockIssuance', id: 'tx-held' });

      const diff = computeReplicationDiff(sourceItems, cantonState);

      expect(diff.creates).toHaveLength(1);
      expect(diff.conflicts).toHaveLength(0);
    });

    it('no conflict check for non-issuance types', () => {
      const sourceItems: SourceReplicationItem[] = [
        { entityType: 'stockTransfer', data: { id: 'tx-transfer', security_id: 'sec-existing' } },
      ];
      const cantonState = createEmptyCantonState();
      // Even if securityIds has this value, transfers do not claim a security_id
      cantonState.securityIds.set('sec-existing', { entityType: 'stockIssuance', id: 'tx-held' });

      const diff = computeReplicationDiff(sourceItems, cantonState);

      expect(diff.creates).toHaveLength(1);
      expect(diff.conflicts).toHaveLength(0);
    });

    const issuance = (id: string, security_id: string, entityType: OcfEntityType = 'stockIssuance') => ({
      entityType,
      data: { id, security_id },
    });
    /** Canton holds `stockIssuance` tx-old with security_id sec-1. */
    const stateWithHolder = (): CantonRecordIndex => ({
      entities: new Map([['stockIssuance', new Set(['tx-old'])]]),
      contractIds: new Map([['stockIssuance', new Map([['tx-old', 'cid-old']])]]),
      securityIds: new Map([['sec-1', { entityType: 'stockIssuance', id: 'tx-old' }]]),
    });
    const diffWithHolder = (sourceItems: SourceReplicationItem[], options: ComputeReplicationDiffOptions = {}) =>
      computeReplicationDiff(sourceItems, stateWithHolder(), options);

    it.each<OcfEntityType>(['stockIssuance', 'warrantIssuance'])(
      'reports a security_id that two source items claim, the second a %s',
      (entityType) => {
        const diff = computeReplicationDiff(
          [issuance('tx-1', 'sec-1'), issuance('tx-2', 'sec-1', entityType), issuance('tx-3', 'sec-3')],
          createEmptyCantonState()
        );

        expect(diff.creates).toHaveLength(3);
        expect(diff.conflicts).toEqual([
          {
            id: 'tx-2',
            entityType,
            securityId: 'sec-1',
            origin: 'source',
            heldBy: { entityType: 'stockIssuance', id: 'tx-1' },
            message: expect.stringContaining('which the source also gives to 1 Stock Issuance id="tx-1"'),
          },
        ]);
      }
    );

    it('reports a clash with a kept issuance once, on the item to be created', () => {
      for (const sourceItems of [
        [issuance('tx-old', 'sec-1'), issuance('tx-new', 'sec-1')],
        [issuance('tx-new', 'sec-1'), issuance('tx-old', 'sec-1')],
      ]) {
        expect(diffWithHolder(sourceItems).conflicts).toMatchObject([
          { id: 'tx-new', origin: 'source', heldBy: { entityType: 'stockIssuance', id: 'tx-old' } },
        ]);
      }
    });

    it('reports each source item that claims the security_id of a kept issuance, whichever order they come in', () => {
      const cantonState: CantonRecordIndex = {
        ...createEmptyCantonState(),
        entities: new Map([['stockIssuance', new Set(['tx-old-1', 'tx-old-2'])]]),
      };
      const diff = computeReplicationDiff(
        [issuance('tx-new', 'sec-1'), issuance('tx-old-1', 'sec-1'), issuance('tx-old-2', 'sec-1')],
        cantonState
      );

      expect(diff.conflicts).toMatchObject([
        { id: 'tx-new', heldBy: { id: 'tx-old-1' } },
        { id: 'tx-old-2', heldBy: { id: 'tx-old-1' } },
      ]);
    });

    it('names the first item that claims a security_id, whatever its type', () => {
      const diff = computeReplicationDiff(
        [
          issuance('tx-stock', 'sec-1'),
          issuance('tx-warrant-1', 'sec-1', 'warrantIssuance'),
          issuance('tx-warrant-2', 'sec-1', 'warrantIssuance'),
        ],
        createEmptyCantonState()
      );

      expect(diff.conflicts).toMatchObject([
        { id: 'tx-warrant-1', heldBy: { entityType: 'stockIssuance', id: 'tx-stock' } },
        { id: 'tx-warrant-2', heldBy: { entityType: 'stockIssuance', id: 'tx-stock' } },
      ]);
    });

    it('accepts a replacement that reuses the security_id of an issuance deleted in the same diff', () => {
      const diff = diffWithHolder([issuance('tx-new', 'sec-1')]);

      expect(diff.creates).toHaveLength(1);
      expect(diff.deletes).toEqual([{ id: 'tx-old', entityType: 'stockIssuance', operation: 'delete' }]);
      expect(diff.conflicts).toEqual([]);
    });

    it('accepts the security_id of an issuance that the same diff edits to another one', () => {
      const sourceItems = [issuance('tx-old', 'sec-2'), issuance('tx-new', 'sec-1')];
      const cantonOcfData: CantonOcfDataMap = new Map([
        ['stockIssuance', new Map([['tx-old', { id: 'tx-old', security_id: 'sec-1' }]])],
      ]);

      expect(diffWithHolder(sourceItems, { cantonOcfData }).conflicts).toEqual([]);
      // Without the ledger data the diff holds no such edit, so the security_id stays taken.
      expect(diffWithHolder(sourceItems).conflicts).toMatchObject([
        { id: 'tx-new', origin: 'canton', heldBy: { entityType: 'stockIssuance', id: 'tx-old' } },
      ]);
    });

    it.each([
      ['a number', 7],
      ['no value', undefined],
      ['an empty text', ''],
    ])('keeps a security_id taken when its holder is edited to %s', (_, security_id) => {
      const holder = { entityType: 'stockIssuance' as const, data: { id: 'tx-old', security_id, comments: ['new'] } };
      const cantonOcfData: CantonOcfDataMap = new Map([
        ['stockIssuance', new Map([['tx-old', { id: 'tx-old', security_id: 'sec-1' }]])],
      ]);
      const diff = diffWithHolder([holder, issuance('tx-new', 'sec-1')], { cantonOcfData });

      expect(diff.edits).toHaveLength(1);
      expect(diff.conflicts).toMatchObject([{ id: 'tx-new', origin: 'canton', heldBy: { id: 'tx-old' } }]);
    });

    it('returns empty conflicts array when no conflicts exist', () => {
      const sourceItems: SourceReplicationItem[] = [{ entityType: 'stakeholder', data: { id: 'sh-1' } }];
      const cantonState = createEmptyCantonState();

      const diff = computeReplicationDiff(sourceItems, cantonState);

      expect(diff.conflicts).toEqual([]);
    });
  });

  describe('date normalization in edits (regression: phantom document edits)', () => {
    it('does not emit edit when document has date field in DB but not in Canton', () => {
      // Reproduces: DB stores OCF Document with `date` field, but DAML Document
      // contract has no `date` field. Canton readback omits `date`, causing a
      // persistent diff on every replication run.
      const sourceItems: SourceReplicationItem[] = [
        {
          entityType: 'document',
          data: {
            id: 'doc-1',
            object_type: 'DOCUMENT',
            md5: 'abc123def456',
            uri: 's3://bucket/path',
            date: '2024-08-14',
            comments: ['filename: test.pdf'],
            related_objects: [],
          },
        },
      ];
      const cantonState = createEmptyCantonState();
      cantonState.entities.set('document', new Set(['doc-1']));

      // Canton readback has no `date` field
      const cantonOcfData: CantonOcfDataMap = new Map([
        [
          'document',
          new Map([
            [
              'doc-1',
              {
                id: 'doc-1',
                object_type: 'DOCUMENT',
                md5: 'abc123def456',
                uri: 's3://bucket/path',
                comments: ['filename: test.pdf'],
                related_objects: [],
              },
            ],
          ]),
        ],
      ]);

      const diff = computeReplicationDiff(sourceItems, cantonState, { cantonOcfData });

      expect(diff.edits).toHaveLength(0);
      expect(diff.creates).toHaveLength(0);
      expect(diff.deletes).toHaveLength(0);
      expect(diff.total).toBe(0);
    });

    it('does not emit edit when transaction dates differ only by ISO format', () => {
      // DB may store full ISO timestamps while Canton returns date-only strings.
      const sourceItems: SourceReplicationItem[] = [
        {
          entityType: 'stockIssuance',
          data: {
            id: 'tx-1',
            object_type: 'TX_STOCK_ISSUANCE',
            date: '2024-01-15T00:00:00.000Z',
            security_id: 'sec-1',
            quantity: '1000',
          },
        },
      ];
      const cantonState = createEmptyCantonState();
      cantonState.entities.set('stockIssuance', new Set(['tx-1']));

      const cantonOcfData: CantonOcfDataMap = new Map([
        [
          'stockIssuance',
          new Map([
            [
              'tx-1',
              {
                id: 'tx-1',
                object_type: 'TX_STOCK_ISSUANCE',
                date: '2024-01-15',
                security_id: 'sec-1',
                quantity: '1000',
              },
            ],
          ]),
        ],
      ]);

      const diff = computeReplicationDiff(sourceItems, cantonState, { cantonOcfData });

      expect(diff.edits).toHaveLength(0);
      expect(diff.total).toBe(0);
    });

    it('still detects real edits on document fields other than date', () => {
      const sourceItems: SourceReplicationItem[] = [
        {
          entityType: 'document',
          data: {
            id: 'doc-1',
            object_type: 'DOCUMENT',
            md5: 'new-hash-value',
            uri: 's3://bucket/path',
            date: '2024-08-14',
            comments: [],
            related_objects: [],
          },
        },
      ];
      const cantonState = createEmptyCantonState();
      cantonState.entities.set('document', new Set(['doc-1']));

      const cantonOcfData: CantonOcfDataMap = new Map([
        [
          'document',
          new Map([
            [
              'doc-1',
              {
                id: 'doc-1',
                object_type: 'DOCUMENT',
                md5: 'old-hash-value',
                uri: 's3://bucket/path',
                comments: [],
                related_objects: [],
              },
            ],
          ]),
        ],
      ]);

      const diff = computeReplicationDiff(sourceItems, cantonState, { cantonOcfData });

      // md5 actually changed → should detect an edit
      expect(diff.edits).toHaveLength(1);
      expect(requireFirst(diff.edits, 'replication edit').id).toBe('doc-1');
    });
  });

  describe('total calculation', () => {
    it('calculates total correctly', () => {
      const sourceItems: SourceReplicationItem[] = [
        { entityType: 'stakeholder', data: { id: 'sh-1', name: 'New' } },
        { entityType: 'stakeholder', data: { id: 'sh-2', name: 'Updated' } },
      ];
      const cantonState = createEmptyCantonState();
      cantonState.entities.set('stakeholder', new Set(['sh-2', 'sh-3']));

      const cantonOcfData: CantonOcfDataMap = new Map([
        [
          'stakeholder',
          new Map([
            ['sh-2', { id: 'sh-2', name: 'Original' }],
            ['sh-3', { id: 'sh-3', name: 'To Delete' }],
          ]),
        ],
      ]);

      const diff = computeReplicationDiff(sourceItems, cantonState, { cantonOcfData });

      expect(diff.creates).toHaveLength(1); // sh-1
      expect(diff.edits).toHaveLength(1); // sh-2
      expect(diff.deletes).toHaveLength(1); // sh-3
      expect(diff.total).toBe(3);
    });
  });
});
