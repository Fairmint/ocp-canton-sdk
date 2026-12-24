import { OcpValidationError } from '../../src/errors';
import {
  ENTITY_OBJECT_TYPE_MAP,
  ENTITY_REGISTRY,
  type OcfEntityType,
} from '../../src/functions/OpenCapTable/capTable/batchTypes';
import { parseOcfEntityInput, parseOcfObject, resolveOcfSchemaDir } from '../../src/utils/ocfZodSchemas';
import { PLAN_SECURITY_OBJECT_TYPE_MAP, type PlanSecurityObjectType } from '../../src/utils/planSecurityAliases';
import { requireDefined } from '../../src/utils/requireDefined';
import { ZERO_UUID } from '../../src/utils/zeroUuidNormalization';
import { loadProductionFixture, loadSyntheticFixture, stripSourceMetadata } from './productionFixtures';

const schemaAvailabilityError = (() => {
  try {
    resolveOcfSchemaDir();
    return null;
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
})();

function toRecord(value: unknown): Record<string, unknown> {
  return value as Record<string, unknown>;
}

function captureValidationError(parse: () => unknown): OcpValidationError {
  try {
    parse();
  } catch (error) {
    expect(error).toBeInstanceOf(OcpValidationError);
    return error as OcpValidationError;
  }

  throw new Error('Expected parsing to throw OcpValidationError');
}

const entityTypes = Object.keys(ENTITY_REGISTRY) as OcfEntityType[];
const entityDiscriminatorCases = entityTypes.map((entityType, index) => {
  const mismatchedEntityType = entityTypes[(index + 1) % entityTypes.length];
  return {
    entityType,
    expectedObjectType: ENTITY_OBJECT_TYPE_MAP[entityType],
    mismatchedObjectType:
      ENTITY_OBJECT_TYPE_MAP[requireDefined(mismatchedEntityType, `mismatched entity type for ${entityType}`)],
  };
});

const PLAN_SECURITY_FIXTURE_LOADERS = {
  TX_PLAN_SECURITY_ACCEPTANCE: () => loadSyntheticFixture<Record<string, unknown>>('equityCompensationAcceptance'),
  TX_PLAN_SECURITY_CANCELLATION: () => loadProductionFixture<Record<string, unknown>>('equityCompensationCancellation'),
  TX_PLAN_SECURITY_EXERCISE: () => loadProductionFixture<Record<string, unknown>>('equityCompensationExercise'),
  TX_PLAN_SECURITY_ISSUANCE: () =>
    loadProductionFixture<Record<string, unknown>>('equityCompensationIssuance', 'option-iso'),
  TX_PLAN_SECURITY_RELEASE: () => loadSyntheticFixture<Record<string, unknown>>('equityCompensationRelease'),
  TX_PLAN_SECURITY_RETRACTION: () => loadSyntheticFixture<Record<string, unknown>>('equityCompensationRetraction'),
  TX_PLAN_SECURITY_TRANSFER: () => loadSyntheticFixture<Record<string, unknown>>('equityCompensationTransfer'),
} satisfies Record<PlanSecurityObjectType, () => Record<string, unknown>>;

const planSecurityObjectTypes = Object.keys(PLAN_SECURITY_OBJECT_TYPE_MAP) as PlanSecurityObjectType[];
const planSecurityDiscriminatorCases = planSecurityObjectTypes.map((sourceObjectType) => ({
  sourceObjectType,
  canonicalObjectType: PLAN_SECURITY_OBJECT_TYPE_MAP[sourceObjectType],
  fixture: PLAN_SECURITY_FIXTURE_LOADERS[sourceObjectType],
}));

describe('ocfZodSchemas', () => {
  beforeAll(() => {
    if (schemaAvailabilityError) {
      throw schemaAvailabilityError;
    }
  });

  it('parses strict source-of-truth OCF objects', () => {
    const fixture = stripSourceMetadata(loadProductionFixture<Record<string, unknown>>('stakeholder', 'individual'));
    const parsed = parseOcfObject(fixture);

    expect(parsed.object_type).toBe('STAKEHOLDER');
    expect(parsed.id).toBe(fixture.id);
  });

  it('normalizes an optional zero-UUID vesting reference before schema validation', () => {
    const fixture = stripSourceMetadata(
      loadProductionFixture<Record<string, unknown>>('stockIssuance', 'with-vesting')
    );

    const parsed = parseOcfEntityInput('stockIssuance', {
      ...fixture,
      vesting_terms_id: ZERO_UUID,
    });

    expect(parsed).not.toHaveProperty('vesting_terms_id');
  });

  it('rejects an id holding the all-zero UUID as a placeholder', () => {
    const fixture = stripSourceMetadata(loadProductionFixture<Record<string, unknown>>('stakeholder', 'individual'));
    const error = captureValidationError(() => parseOcfObject({ ...fixture, id: ZERO_UUID }));

    expect(error.fieldPath).toBe('id');
    expect(error.message).toContain('placeholder');
  });

  it('names the required reference that holds the all-zero UUID', () => {
    const fixture = stripSourceMetadata(
      loadProductionFixture<Record<string, unknown>>('stockIssuance', 'with-vesting')
    );
    const error = captureValidationError(() => parseOcfObject({ ...fixture, stakeholder_id: ZERO_UUID }));

    expect(error.fieldPath).toBe('stakeholder_id');
    expect(error.message).toContain('placeholder');
  });

  it('keeps the all-zero UUID in every field that is not a reference', () => {
    const fixture = stripSourceMetadata(
      loadProductionFixture<Record<string, unknown>>('stockIssuance', 'with-vesting')
    );

    expect(parseOcfObject({ ...fixture, consideration_text: ZERO_UUID, comments: [ZERO_UUID] })).toMatchObject({
      consideration_text: ZERO_UUID,
      comments: [ZERO_UUID],
    });
  });

  it('rejects the all-zero UUID inside a list of required references', () => {
    const error = captureValidationError(() =>
      parseOcfObject({
        object_type: 'FINANCING',
        id: 'financing-1',
        name: 'Seed',
        date: '2025-01-01',
        issuance_ids: [ZERO_UUID],
      })
    );

    expect(error.fieldPath).toBe('issuance_ids.0');
    expect(error.message).toContain('placeholder');
  });

  it.each([
    [{ object_type: 'TX_STOCK_ISSUANCE', stock_legend_ids: ['legend-1', ZERO_UUID] }, 'stock_legend_ids.1'],
    [
      { object_type: 'DOCUMENT', related_objects: [{ object_type: 'STOCK_CLASS', object_id: ZERO_UUID }] },
      'related_objects.0.object_id',
    ],
    [
      {
        object_type: 'TX_CONVERTIBLE_CONVERSION',
        capitalization_definition: { include_stock_class_ids: ['class-1'], include_stock_plans_ids: [ZERO_UUID] },
      },
      'capitalization_definition.include_stock_plans_ids.0',
    ],
    [{ object_type: 'TX_WARRANT_EXERCISE', trigger_id: ZERO_UUID }, 'trigger_id'],
    [{ object_type: 'TX_CONVERTIBLE_CONVERSION', trigger_id: ZERO_UUID }, 'trigger_id'],
    [
      { object_type: 'TX_CONVERTIBLE_ISSUANCE', conversion_triggers: [{ trigger_id: 'a' }, { trigger_id: ZERO_UUID }] },
      'conversion_triggers.1.trigger_id',
    ],
    [
      { object_type: 'TX_WARRANT_ISSUANCE', exercise_triggers: [{ trigger_id: ZERO_UUID }] },
      'exercise_triggers.0.trigger_id',
    ],
    [{ object_type: 'VESTING_TERMS', vesting_conditions: [{ id: ZERO_UUID }] }, 'vesting_conditions.0.id'],
    [
      { object_type: 'VESTING_TERMS', vesting_conditions: [{ id: 'a', next_condition_ids: ['b', ZERO_UUID] }] },
      'vesting_conditions.0.next_condition_ids.1',
    ],
    [
      {
        object_type: 'VESTING_TERMS',
        vesting_conditions: [{ id: 'a' }, { id: 'b', trigger: { relative_to_condition_id: ZERO_UUID } }],
      },
      'vesting_conditions.1.trigger.relative_to_condition_id',
    ],
    [{ object_type: 'STOCK_PLAN', stock_class_id: ZERO_UUID }, 'stock_class_id'],
    [{ object_type: 'TX_STOCK_ISSUANCE', stock_class_id: ZERO_UUID }, 'stock_class_id'],
  ])('rejects the all-zero UUID in the required reference of %j', (object, fieldPath) => {
    const error = captureValidationError(() => parseOcfObject({ id: 'object-1', ...object }));

    expect(error.fieldPath).toBe(fieldPath);
    expect(error.message).toContain('placeholder');
  });

  it('rejects unknown fields with strict validation', () => {
    const fixture = stripSourceMetadata(loadProductionFixture<Record<string, unknown>>('stakeholder', 'individual'));
    const invalidFixture = {
      ...fixture,
      __unexpected_field: 'not allowed',
    };

    const parseInvalid = () => parseOcfObject(invalidFixture);
    expect(parseInvalid).toThrow(OcpValidationError);
    expect(parseInvalid).toThrow('__unexpected_field');
  });

  describe('stock plan alias boundary', () => {
    const legacyStockPlan = {
      object_type: 'STOCK_PLAN',
      id: 'legacy-stock-plan',
      plan_name: 'Legacy Plan',
      initial_shares_reserved: '1000',
      stock_class_id: 'stock-class-1',
    };

    it.each([
      ['raw', () => parseOcfObject(legacyStockPlan)],
      ['typed entity', () => toRecord(parseOcfEntityInput('stockPlan', legacyStockPlan))],
    ])('converts the deprecated singular key at the %s boundary', (_boundary, parse) => {
      const parsed = parse();
      expect(parsed.stock_class_ids).toEqual(['stock-class-1']);
      expect(parsed).not.toHaveProperty('stock_class_id');
    });

    it('refuses both keys together, as the OCF schema does', () => {
      expect(() =>
        parseOcfEntityInput('stockPlan', { ...legacyStockPlan, stock_class_ids: ['stock-class-1'] })
      ).toThrow(OcpValidationError);
    });
  });

  describe('values that conversion rights leave out', () => {
    const issuance = {
      object_type: 'TX_WARRANT_ISSUANCE',
      id: 'issuance-1',
      date: '2024-01-01',
      security_id: 'security-1',
      custom_id: 'W-1',
      stakeholder_id: 'stakeholder-1',
      security_law_exemptions: [],
      purchase_price: { amount: '1', currency: 'USD' },
      exercise_triggers: [
        { conversion_mechanism: { type: 'PPS_BASED_CONVERSION', description: 'Next round' } },
        { conversion_mechanism: { type: 'SAFE_CONVERSION', conversion_mfn: false } },
        { conversion_mechanism: { type: 'VALUATION_BASED_CONVERSION', valuation_type: 'ACTUAL' } },
      ].map((conversion_right, index) => ({
        type: 'ELECTIVE_AT_WILL',
        trigger_id: `trigger-${index}`,
        conversion_right,
      })),
    };
    const rights = (parsed: { exercise_triggers?: unknown }) =>
      (parsed.exercise_triggers as Array<{ conversion_right: Record<string, unknown> }>).map(
        ({ conversion_right }) => conversion_right
      );

    it('are stated in the typed result', () => {
      expect(rights(parseOcfEntityInput('warrantIssuance', issuance))).toMatchObject([
        { type: 'WARRANT_CONVERSION_RIGHT', conversion_mechanism: { discount: false } },
        { type: 'CONVERTIBLE_CONVERSION_RIGHT' },
        { type: 'WARRANT_CONVERSION_RIGHT' },
      ]);
    });

    it('stay out of the input and of the untyped result', () => {
      const before = structuredClone(issuance);
      parseOcfEntityInput('warrantIssuance', issuance);
      expect(issuance).toEqual(before);
      expect(rights(parseOcfObject(issuance))).toEqual(rights(issuance));
    });
  });

  describe('canonical typed document locations', () => {
    const documentBase = {
      object_type: 'DOCUMENT',
      id: 'document-1',
      md5: 'd41d8cd98f00b204e9800998ecf8427e',
    } as const;

    it.each([
      ['both locations omitted', documentBase],
      ['both locations null', { ...documentBase, path: null, uri: null }],
      ['path with a null uri', { ...documentBase, path: './agreement.pdf', uri: null }],
      ['uri with a null path', { ...documentBase, path: null, uri: 'https://example.com/agreement.pdf' }],
      [
        'both locations populated',
        { ...documentBase, path: './agreement.pdf', uri: 'https://example.com/agreement.pdf' },
      ],
    ])('rejects %s at the typed entity boundary', (_case, input) => {
      expect(() => parseOcfEntityInput('document', input)).toThrow(OcpValidationError);
    });

    it.each([
      ['path with a null uri', { ...documentBase, path: './agreement.pdf', uri: null }],
      ['uri with a null path', { ...documentBase, path: null, uri: 'https://example.com/agreement.pdf' }],
    ])('also keeps raw OCF parsing schema-faithful for %s', (_case, input) => {
      expect(() => parseOcfObject(input)).toThrow(OcpValidationError);
    });
  });

  describe('typed entity discriminator preflight', () => {
    it('derives one unique canonical discriminator for every registry entry', () => {
      expect(entityDiscriminatorCases).toHaveLength(entityTypes.length);
      expect(new Set(entityDiscriminatorCases.map(({ expectedObjectType }) => expectedObjectType)).size).toBe(
        entityTypes.length
      );
    });

    it.each(entityDiscriminatorCases)(
      'rejects missing object_type for $entityType before schema validation',
      ({ entityType, expectedObjectType }) => {
        const error = captureValidationError(() => parseOcfEntityInput(entityType, { id: 'preflight-id' }));

        expect(error.fieldPath).toBe('object_type');
        expect(error.expectedType).toBe(expectedObjectType);
        expect(error.receivedValue).toBeUndefined();
      }
    );

    it.each(entityDiscriminatorCases)(
      'rejects mismatched object_type for $entityType before schema validation',
      ({ entityType, expectedObjectType, mismatchedObjectType }) => {
        const error = captureValidationError(() =>
          parseOcfEntityInput(entityType, {
            object_type: mismatchedObjectType,
          })
        );

        expect(error.fieldPath).toBe('object_type');
        expect(error.expectedType).toBe(expectedObjectType);
        expect(error.receivedValue).toBe(mismatchedObjectType);
        expect(error.message).toContain(`Entity type "${entityType}" expects object_type "${expectedObjectType}"`);
      }
    );

    it.each(entityDiscriminatorCases)(
      'accepts the exact object_type preflight for $entityType',
      ({ entityType, expectedObjectType }) => {
        try {
          const parsed = parseOcfEntityInput(entityType, { object_type: expectedObjectType });
          expect(parsed.object_type).toBe(expectedObjectType);
        } catch (error) {
          expect(error).toBeInstanceOf(OcpValidationError);
          expect((error as OcpValidationError).fieldPath).not.toBe('object_type');
          expect((error as Error).message).not.toContain('expects object_type');
        }
      }
    );
  });

  it.each(planSecurityDiscriminatorCases)(
    'normalizes schema-valid $sourceObjectType to $canonicalObjectType after validating its declared shape',
    ({ sourceObjectType, canonicalObjectType, fixture: loadFixture }) => {
      const fixture = stripSourceMetadata(loadFixture());
      const planSecurityFixture: Record<string, unknown> = {
        ...fixture,
        object_type: sourceObjectType,
      };

      const parsedRecord = toRecord(parseOcfObject(planSecurityFixture));

      expect(parsedRecord.object_type).toBe(canonicalObjectType);
      expect(parsedRecord.id).toBe(fixture.id);
    }
  );

  it('does not let normalization rescue a schema-invalid PlanSecurity issuance', () => {
    const fixture = stripSourceMetadata(
      loadProductionFixture<Record<string, unknown>>('equityCompensationIssuance', 'option-nso')
    );
    const malformedFixture: Record<string, unknown> = {
      ...fixture,
      object_type: 'TX_PLAN_SECURITY_ISSUANCE',
      plan_security_type: 'OPTION',
    };
    delete malformedFixture.compensation_type;
    delete malformedFixture.option_grant_type;

    expect(() => parseOcfObject(malformedFixture)).toThrow('plan_security_type');
  });

  it.each(['TX_STAKEHOLDER_RELATIONSHIP_CHANGE_EVENT', 'TX_STAKEHOLDER_STATUS_CHANGE_EVENT'])(
    'rejects the non-schema stakeholder event name %s',
    (objectType) => {
      const error = captureValidationError(() =>
        parseOcfObject({
          object_type: objectType,
          id: 'event-1',
          date: '2024-01-15',
          stakeholder_id: 'stakeholder-1',
        })
      );

      expect(error.fieldPath).toBe('object_type');
      expect(error.code).toBe('UNKNOWN_ENUM_VALUE');
      expect(error.receivedValue).toBe(objectType);
    }
  );

  it('rejects non-schema new_relationships instead of rewriting it', () => {
    const fixture = stripSourceMetadata(
      loadSyntheticFixture<Record<string, unknown>>('stakeholderRelationshipChangeEvent')
    );

    expect(() =>
      parseOcfObject({
        ...fixture,
        new_relationships: ['ADVISOR'],
      })
    ).toThrow('new_relationships');
  });

  it('rejects non-schema reason_text instead of rewriting it', () => {
    const fixture = stripSourceMetadata(loadSyntheticFixture<Record<string, unknown>>('stakeholderStatusChangeEvent'));

    expect(() =>
      parseOcfObject({
        ...fixture,
        reason_text: 'Non-schema reason',
      })
    ).toThrow('reason_text');
  });

  it('parses the canonical stock consolidation resulting_security_id field', () => {
    const fixture = stripSourceMetadata(loadSyntheticFixture<Record<string, unknown>>('stockConsolidation'));
    const parsed = parseOcfEntityInput('stockConsolidation', fixture);
    const parsedRecord = toRecord(parsed);

    expect(parsedRecord.resulting_security_id).toBe('test-security-consolidated-result-001');
  });

  it('rejects entity/object_type mismatches', () => {
    const stakeholderFixture = stripSourceMetadata(
      loadProductionFixture<Record<string, unknown>>('stakeholder', 'individual')
    );

    const parseMismatched = () => parseOcfEntityInput('stockIssuance', stakeholderFixture);
    expect(parseMismatched).toThrow(OcpValidationError);
    expect(parseMismatched).toThrow('expects object_type "TX_STOCK_ISSUANCE"');
  });

  it('typed parsing accepts the exact canonical object_type', () => {
    const fixture = stripSourceMetadata(
      loadProductionFixture<Record<string, unknown>>('equityCompensationIssuance', 'option-iso')
    );

    const parsed = parseOcfEntityInput('equityCompensationIssuance', fixture);

    expect(parsed.object_type).toBe('TX_EQUITY_COMPENSATION_ISSUANCE');
  });

  it('typed parsing rejects a missing object_type', () => {
    const fixture = stripSourceMetadata(loadProductionFixture<Record<string, unknown>>('stakeholder', 'individual'));
    const { object_type: _, ...withoutObjectType } = fixture;

    const parseMissing = () => parseOcfEntityInput('stakeholder', withoutObjectType);
    expect(parseMissing).toThrow(OcpValidationError);
    expect(parseMissing).toThrow('Required field is missing or invalid');
  });

  it.each(planSecurityDiscriminatorCases)(
    'typed parsing accepts $sourceObjectType as $canonicalObjectType',
    ({ sourceObjectType, canonicalObjectType, fixture: loadFixture }) => {
      const fixture = stripSourceMetadata(loadFixture());
      const entry = entityDiscriminatorCases.find(
        ({ expectedObjectType }) => expectedObjectType === canonicalObjectType
      );
      if (!entry) throw new Error(`No entity type for ${canonicalObjectType}`);

      const parsed = parseOcfEntityInput(entry.entityType, { ...fixture, object_type: sourceObjectType });

      expect(parsed.object_type).toBe(canonicalObjectType);
    }
  );

  it('typed parsing refuses a PlanSecurity alias of another transaction', () => {
    expect(() =>
      parseOcfEntityInput('equityCompensationIssuance', { object_type: 'TX_PLAN_SECURITY_TRANSFER' })
    ).toThrow('expects object_type "TX_EQUITY_COMPENSATION_ISSUANCE"');
  });
});
