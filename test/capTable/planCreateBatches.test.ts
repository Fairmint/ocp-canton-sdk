import { OcpErrorCodes } from '../../src/errors';
import { CapTableBatch } from '../../src/functions/OpenCapTable/capTable/CapTableBatch';
import type { OcfCreateOperation, OcfEntityType } from '../../src/functions/OpenCapTable/capTable/entityTypes';
import { planCapTableCreateBatches } from '../../src/functions/OpenCapTable/capTable/planCreateBatches';
import { loadFixtureRecords } from '../utils/fixtureRecords';

const operation = (type: OcfEntityType, data: Record<string, unknown>): OcfCreateOperation =>
  ({ type, data }) as unknown as OcfCreateOperation;

const stakeholder = (id: string): OcfCreateOperation =>
  operation('stakeholder', {
    object_type: 'STAKEHOLDER',
    id,
    name: { legal_name: 'Holder' },
    stakeholder_type: 'INDIVIDUAL',
  });

const stockClass = (id: string, convertsTo: string[] = []): OcfCreateOperation =>
  operation('stockClass', {
    object_type: 'STOCK_CLASS',
    id,
    name: id,
    class_type: 'PREFERRED',
    default_id_prefix: 'P-',
    initial_shares_authorized: '1000',
    votes_per_share: '1',
    seniority: '1',
    conversion_rights: convertsTo.map((converts_to_stock_class_id) => ({
      type: 'STOCK_CLASS_CONVERSION_RIGHT',
      conversion_mechanism: {
        type: 'RATIO_CONVERSION',
        ratio: { numerator: '1', denominator: '1' },
        conversion_price: { amount: '1', currency: 'USD' },
        rounding_type: 'NORMAL',
      },
      converts_to_stock_class_id,
    })),
  });

const document = (id: string, related: Array<[string, string]> = []): OcfCreateOperation =>
  operation('document', {
    object_type: 'DOCUMENT',
    id,
    md5: 'd41d8cd98f00b204e9800998ecf8427e',
    path: './file.pdf',
    related_objects: related.map(([object_type, object_id]) => ({ object_type, object_id })),
  });

const batchIds = (operations: OcfCreateOperation[], options?: Parameters<typeof planCapTableCreateBatches>[1]) =>
  planCapTableCreateBatches(operations, options).map((batch) => batch.operations.map(({ data }) => data.id));

const ISSUANCES = ['stockIssuance', 'convertibleIssuance', 'equityCompensationIssuance', 'warrantIssuance'] as const;

/** The types that each reference field of an object can lead to. */
const REFERENCED_TYPES: Readonly<Record<string, readonly OcfEntityType[]>> = {
  stakeholder_id: ['stakeholder'],
  stock_class_id: ['stockClass'],
  stock_class_ids: ['stockClass'],
  stock_plan_id: ['stockPlan'],
  stock_legend_ids: ['stockLegendTemplate'],
  vesting_terms_id: ['vestingTerms'],
  split_transaction_id: ['stockClassSplit'],
  security_id: ISSUANCES,
  security_ids: ISSUANCES,
  balance_security_id: ISSUANCES,
  resulting_security_id: ISSUANCES,
  resulting_security_ids: ISSUANCES,
  issuance_ids: ISSUANCES,
};

describe('planCapTableCreateBatches', () => {
  it('creates every type after the types that it refers to', () => {
    const creates = [...loadFixtureRecords()].flatMap(([type, records]) =>
      type === 'issuer' ? [] : records.map(({ record }) => ({ type, data: record }))
    );
    // Reversed, so that no order comes from the input.
    const order: OcfEntityType[] = planCapTableCreateBatches(creates.reverse() as unknown as OcfCreateOperation[], {
      maxOperations: 1,
    }).flatMap((batch) => batch.operations.map(({ type }) => type));

    expect(order).toHaveLength(creates.length);
    let checked = 0;
    for (const { type, data } of creates) {
      for (const [field, referencedTypes] of Object.entries(REFERENCED_TYPES)) {
        const isOwnSecurityId = field === 'security_id' && (ISSUANCES as readonly string[]).includes(type);
        if (!(field in data) || isOwnSecurityId) continue;
        for (const referencedType of referencedTypes) {
          checked += 1;
          expect([type, field, order.lastIndexOf(referencedType) < order.indexOf(type)]).toEqual([type, field, true]);
        }
      }
    }
    expect(checked).toBeGreaterThan(100);
    expect(new Set(order.slice(order.indexOf('document')))).toEqual(new Set(['document']));
  });

  it('keeps the given order within a stage and fills batches up to the operation limit', () => {
    const creates = [document('d'), ...['a', 'b', 'c'].map(stakeholder), stockClass('x')];

    expect(batchIds(creates)).toEqual([['a', 'b', 'c', 'x', 'd']]);
    expect(batchIds(creates, { maxOperations: 2 })).toEqual([['a', 'b'], ['c', 'x'], ['d']]);
    expect(batchIds([])).toEqual([]);
  });

  it('puts a class after the classes it converts into, and a cycle in one batch', () => {
    const creates = [
      stockClass('c', ['b']),
      stockClass('b', ['a', 'already-on-canton']),
      stockClass('a'),
      stockClass('w', ['v']),
      stockClass('v', ['u']),
      stockClass('u', ['w', 'a']),
      stockClass('self', ['self']),
    ];

    expect(batchIds(creates, { maxOperations: 1 })).toEqual([['a'], ['b'], ['c'], ['w', 'v', 'u'], ['self']]);
  });

  it('puts a document after the documents it refers to', () => {
    const creates = [
      document('d1', [['DOCUMENT', 'd2']]),
      // Another object may have the ID of a document.
      document('d2', [['STAKEHOLDER', 'd1']]),
      stakeholder('d1'),
    ];

    expect(batchIds(creates, { maxOperations: 1 })).toEqual([['d1'], ['d2'], ['d1']]);
  });

  it('orders a long chain of references without exhausting the stack', () => {
    const length = 12_000;
    const creates = Array.from({ length }, (_, index) => document(`d${index}`, [['DOCUMENT', `d${index + 1}`]]));

    const ids = batchIds(creates).flat();
    expect(ids[0]).toBe(`d${length - 1}`);
    expect(ids[length - 1]).toBe('d0');
  });

  it('keeps each batch within the byte limit, as the batch itself counts it', () => {
    const creates = Array.from({ length: 50 }, (_, index) => stakeholder(`holder-${index}-\u00e9`));
    const maxBytes = 5_000;
    const batches = planCapTableCreateBatches(creates, { maxBytes });

    expect(batches.length).toBeGreaterThan(1);
    expect(batches.flatMap(({ operations }) => operations)).toEqual(creates);
    for (const { operations, estimatedBytes } of batches) {
      const batch = new CapTableBatch({ capTableContractId: 'cap-table', actAs: [] });
      operations.forEach((create) => batch.createOperation(create));
      expect(batch.estimatedBytes).toBe(estimatedBytes);
      expect(estimatedBytes).toBeLessThanOrEqual(maxBytes);
    }
    // One operation is never split.
    expect(planCapTableCreateBatches(creates, { maxBytes: 1 })).toHaveLength(50);
  });

  it('refuses an operation that cannot be written, and a limit that is not a positive integer', () => {
    expect(() => planCapTableCreateBatches([stakeholder('a'), operation('stakeholder', { id: 'b' })])).toThrow(
      expect.objectContaining({ name: 'OcpValidationError' })
    );
    expect(() => planCapTableCreateBatches([operation('newThing' as OcfEntityType, { id: 'b' })])).toThrow();
    // A batch takes no other field in an operation, and would say so only when the earlier batches are on the ledger.
    const withSource = { ...stakeholder('b'), source: 'import' };
    expect(() => planCapTableCreateBatches([stakeholder('a'), withSource], { maxOperations: 1 })).toThrow(
      expect.objectContaining({ name: 'OcpValidationError', fieldPath: 'operations[1].source' })
    );
    for (const option of ['maxOperations', 'maxBytes']) {
      expect(() => planCapTableCreateBatches([], { [option]: 0 })).toThrow(
        expect.objectContaining({ code: OcpErrorCodes.OUT_OF_RANGE, fieldPath: option })
      );
    }
  });

  it('refuses a list with an accessor without reading it', () => {
    const getter = jest.fn(() => stakeholder('a'));
    const creates: OcfCreateOperation[] = [];
    Object.defineProperty(creates, '0', { enumerable: true, configurable: true, get: getter });

    expect(() => planCapTableCreateBatches(creates)).toThrow(
      expect.objectContaining({ name: 'OcpValidationError', classification: 'invalid_ocf_json' })
    );
    expect(getter).not.toHaveBeenCalled();
  });
});
