import { OcpValidationError } from '../../src/errors';
import {
  claimHash,
  coveringShardPrefix,
  DERIVED_ROLES,
  deriveId,
  encodeFields,
  hashBits,
  INITIAL_SHARD_PREFIXES,
  isDerivedForm,
  objectClaimId,
  roleNamespace,
  utf8Length,
} from '../../src/register';
import type { DerivedRole, IdNamespace } from '../../src/types/register';
import vectors from '../fixtures/register/v35-test-vectors.json';

function asRole(role: string): DerivedRole {
  const found = DERIVED_ROLES.find((candidate) => candidate === role);
  if (found === undefined) throw new Error(`unknown role in the shared vectors: ${role}`);
  return found;
}

const NAMESPACES: readonly IdNamespace[] = [
  'object',
  'security',
  'hold_history',
  'hold_history_end',
  'settlement_history',
  'class_settlement_history',
  'split_scaled',
  'split_stated',
  'split_offset',
  'unwritten_balance',
  'written_output',
  'retired_output',
  'unwritten_output',
];

function asNamespace(namespace: string): IdNamespace {
  const found = NAMESPACES.find((candidate) => candidate === namespace);
  if (found === undefined) throw new Error(`unknown namespace in the shared vectors: ${namespace}`);
  return found;
}

describe('derived IDs (shared vectors)', () => {
  test.each(vectors.derived_ids)('$role of $security_id at seq $seq, index $index', (vector) => {
    const role = asRole(vector.role);
    expect(
      encodeFields([
        roleNamespace(role),
        vector.cap_table_id,
        vector.security_id,
        String(vector.seq),
        role,
        String(vector.index),
      ])
    ).toBe(vector.encoding);
    expect(
      deriveId({
        capTableId: vector.cap_table_id,
        securityId: vector.security_id,
        seq: vector.seq,
        role,
        index: vector.index,
      })
    ).toBe(vector.id);
  });

  test('isDerivedForm recognizes the book’s own derived form only', () => {
    const [first] = vectors.derived_ids;
    if (first === undefined) throw new Error('no derived-ID vectors');
    expect(isDerivedForm(first.cap_table_id, first.id)).toBe(true);
    expect(isDerivedForm(first.cap_table_id, `${first.cap_table_id}0:abc`)).toBe(false);
    expect(isDerivedForm('test-1', 'test-10:abc')).toBe(false);
    // Another cap table's derived form is an ordinary ID here.
    expect(isDerivedForm('test-2', first.id)).toBe(false);
  });

  test('the two security roles derive security IDs, the others object IDs', () => {
    expect(DERIVED_ROLES.filter((role) => roleNamespace(role) === 'security')).toEqual([
      'resulting_security',
      'balance_security',
    ]);
  });

  test('rejects a seq or index that is not a non-negative safe integer, and an unknown role', () => {
    const input = { capTableId: 'test-1', securityId: 'S-A1', seq: 0, role: 'event' as const, index: 0 };
    expect(() => deriveId({ ...input, seq: -1 })).toThrow(OcpValidationError);
    expect(() => deriveId({ ...input, seq: 1.5 })).toThrow(OcpValidationError);
    expect(() => deriveId({ ...input, index: Number.MAX_SAFE_INTEGER + 1 })).toThrow(OcpValidationError);
    expect(() => deriveId({ ...input, role: asRole('event').toUpperCase() as DerivedRole })).toThrow(
      'Unknown derived-ID role'
    );
  });

  test('a derived ID differs in every field it encodes', () => {
    const base = { capTableId: 'test-1', securityId: 'S-A1', seq: 0, role: 'event' as const, index: 0 };
    const ids = new Set([
      deriveId(base),
      deriveId({ ...base, capTableId: 'test-2' }),
      deriveId({ ...base, securityId: 'S-A2' }),
      deriveId({ ...base, seq: 1 }),
      deriveId({ ...base, role: 'hold' }),
      deriveId({ ...base, index: 1 }),
    ]);
    expect(ids.size).toBe(6);
  });
});

describe('field encoding', () => {
  test('counts UTF-8 bytes, not UTF-16 code units', () => {
    expect(utf8Length('S-A1')).toBe(4);
    expect(utf8Length('Ünïcødé-é')).toBe(14);
    expect(utf8Length('名前')).toBe(6);
    expect(utf8Length('😀')).toBe(4);
    expect(encodeFields(['', 'a:b'])).toBe('0:3:a:b');
  });

  test('is injective where plain concatenation is not', () => {
    expect(encodeFields(['ab', 'c'])).not.toBe(encodeFields(['a', 'bc']));
  });

  test('rejects text no Daml Text can hold', () => {
    expect(() => utf8Length('\uD800')).toThrow(OcpValidationError);
    expect(() => encodeFields(['ok', 'x\uDC00'])).toThrow('fields[1]');
  });
});

describe('claim hashes (shared vectors)', () => {
  test.each(vectors.claim_hashes)('$namespace $id', (vector) => {
    const namespace = asNamespace(vector.namespace);
    expect(encodeFields([namespace, vector.id])).toBe(vector.encoding);
    expect(claimHash(namespace, vector.id)).toBe(vector.hash);
    expect(hashBits(vector.hash).slice(0, 8)).toBe(vector.shard_prefix_8);
    expect(coveringShardPrefix(vector.hash, new Set(INITIAL_SHARD_PREFIXES))).toBe(vector.shard_prefix_8);
  });

  test.each(
    vectors.claim_hashes.flatMap(({ namespace, fields, id }) =>
      fields === undefined ? [] : [{ namespace, fields, id }]
    )
  )('$namespace $fields is the encoding of its fields', (vector) => {
    expect(encodeFields(vector.fields)).toBe(vector.id);
  });

  test('an object is claimed under its type and ID, a plan-security alias under the type it stands for', () => {
    expect(objectClaimId({ objectType: 'STAKEHOLDER', objectId: 'S-A1' })).toBe('11:STAKEHOLDER4:S-A1');
    expect(objectClaimId({ objectType: 'TX_STOCK_ISSUANCE', objectId: 'S-A1' })).toBe('17:TX_STOCK_ISSUANCE4:S-A1');
    expect(objectClaimId({ objectType: 'TX_PLAN_SECURITY_ISSUANCE', objectId: 'E-1' })).toBe(
      objectClaimId({ objectType: 'TX_EQUITY_COMPENSATION_ISSUANCE', objectId: 'E-1' })
    );
  });

  test('equal text in the two namespaces never collides', () => {
    expect(claimHash('object', 'S-A1')).not.toBe(claimHash('security', 'S-A1'));
  });

  test('a hash has 256 bits, most significant first', () => {
    expect(hashBits(claimHash('object', 'x'))).toHaveLength(256);
    expect(hashBits('0a5f')).toBe('0000101001011111');
    expect(() => hashBits('0A')).toThrow(OcpValidationError);
    expect(() => hashBits('0g')).toThrow(OcpValidationError);
  });
});

describe('shards', () => {
  test('a cap table starts with the 256 8-bit prefixes, in order', () => {
    expect(INITIAL_SHARD_PREFIXES).toHaveLength(256);
    expect(INITIAL_SHARD_PREFIXES[0]).toBe('00000000');
    expect(INITIAL_SHARD_PREFIXES[255]).toBe('11111111');
    expect([...INITIAL_SHARD_PREFIXES].sort()).toEqual(INITIAL_SHARD_PREFIXES);
    expect(new Set(INITIAL_SHARD_PREFIXES).size).toBe(256);
  });

  test('the covering shard is the shortest prefix of at least 8 bits the working set has', () => {
    const hash = `a5${'0'.repeat(62)}`;
    expect(coveringShardPrefix(hash, new Set(['10100101']))).toBe('10100101');
    expect(coveringShardPrefix(hash, new Set(['101001010', '101001011']))).toBe('101001010');
    expect(coveringShardPrefix(hash, new Set(['1010010', '10100100']))).toBeNull();
  });
});
