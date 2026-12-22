/**
 * Derived OCF IDs, the hashes that claimed IDs and the register's marks are kept under, and the `OcfIdShard` partition
 * they are kept in (a port of `Fairmint.OpenCapTable.Ids` and the key encodings of `Fairmint.OpenCapTable.Book`).
 *
 * The shared test vectors (`test-vectors/v35.json` in open-captable-protocol-daml) pin both encodings.
 *
 * Source: https://github.com/Fairmint/open-captable-protocol-daml/blob/main/OpenCapTable-v36/daml/Fairmint/OpenCapTable/Ids.daml
 */

import { createHash } from 'node:crypto';

import { OcpErrorCodes } from '../errors/codes';
import { OcpValidationError } from '../errors/OcpValidationError';
import type { DeriveIdInput, DerivedRole, IdNamespace, OcfObjectKey } from '../types/register';

/** The fixed vocabulary of derived-ID roles, by tag, in the ledger's constructor order. */
export const DERIVED_ROLES: readonly DerivedRole[] = [
  'event',
  'hold',
  'hold_cancellation',
  'resulting_issuance',
  'resulting_security',
  'balance_issuance',
  'balance_security',
];

/** The length of a shard's prefix at creation: the cap table starts with one shard per 8-bit prefix. */
const INITIAL_PREFIX_BITS = 8;
const HEX_DIGIT_PATTERN = /^[0-9a-f]*$/;
const LONE_SURROGATE_PATTERN = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** The 256 8-bit shard prefixes `"00000000"` … `"11111111"`, in order: the shards a new cap table starts with. */
export const INITIAL_SHARD_PREFIXES: readonly string[] = Array.from({ length: 256 }, (_, n) =>
  n.toString(2).padStart(INITIAL_PREFIX_BITS, '0')
);

/** Security roles derive security IDs; every other role derives an object ID. */
export function roleNamespace(role: DerivedRole): IdNamespace {
  return role === 'resulting_security' || role === 'balance_security' ? 'security' : 'object';
}

function requireWellFormed(text: string, fieldPath: string): void {
  if (LONE_SURROGATE_PATTERN.test(text)) {
    throw new OcpValidationError(fieldPath, 'Is not well-formed Unicode text', {
      receivedValue: text,
      code: OcpErrorCodes.INVALID_FORMAT,
    });
  }
}

/** The number of bytes of the text's UTF-8 encoding. */
export function utf8Length(text: string): number {
  requireWellFormed(text, 'text');
  return Buffer.byteLength(text, 'utf8');
}

/**
 * An injective encoding of a list of fields: each field is its UTF-8 byte length in decimal, a colon and the field
 * itself.
 *
 * @throws OcpValidationError when a field is not well-formed Unicode, which no Daml `Text` can hold
 */
export function encodeFields(fields: readonly string[]): string {
  return fields
    .map((field, index) => {
      requireWellFormed(field, `fields[${index}]`);
      return `${Buffer.byteLength(field, 'utf8')}:${field}`;
    })
    .join('');
}

function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function requireCount(value: number, fieldPath: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new OcpValidationError(fieldPath, 'Expected a non-negative safe integer', {
      expectedType: 'non-negative safe integer',
      receivedValue: value,
      code: OcpErrorCodes.OUT_OF_RANGE,
    });
  }
}

/**
 * The ID an event on a stock state derives: the cap table ID, a colon and the lowercase hex SHA-256 of the encoding
 * of (namespace tag, cap table ID, security ID, seq, role, index), where `seq` is the state's `seq` before the event.
 * Each (security ID, seq) is consumed once, so derived IDs are unique with no state, a retry derives the same IDs,
 * and the TA can compute them before it submits.
 *
 * @throws OcpValidationError when `seq` or `index` is not a non-negative safe integer or the role is unknown
 */
export function deriveId(input: DeriveIdInput): string {
  const { capTableId, securityId, seq, role, index } = input;
  requireCount(seq, 'deriveId.seq');
  requireCount(index, 'deriveId.index');
  if (!DERIVED_ROLES.includes(role)) {
    throw new OcpValidationError('deriveId.role', 'Unknown derived-ID role', {
      expectedType: DERIVED_ROLES.join(' | '),
      receivedValue: role,
      code: OcpErrorCodes.UNKNOWN_ENUM_VALUE,
    });
  }
  const encoding = encodeFields([roleNamespace(role), capTableId, securityId, String(seq), role, String(index)]);
  return `${capTableId}:${sha256Hex(encoding)}`;
}

/**
 * Whether an ID has this book's derived form (its cap table ID and a colon). No claim accepts one, so claimed and
 * derived IDs never meet, and an update never edits or deletes a record under one.
 */
export function isDerivedForm(capTableId: string, id: string): boolean {
  return id.startsWith(`${capTableId}:`);
}

/**
 * The ID an object is claimed under: the encoding of (OCF `object_type`, object ID), so objects of two types may share an
 * ID. The register has no `TX_PLAN_SECURITY_*` type: such a record is the `TX_EQUITY_COMPENSATION_*` one it aliases.
 */
export function objectClaimId(key: OcfObjectKey): string {
  return encodeFields([key.objectType.replace(/^TX_PLAN_SECURITY_/, 'TX_EQUITY_COMPENSATION_'), key.objectId]);
}

/**
 * The hash a claimed ID or a mark is recorded under in its `OcfIdShard`: the lowercase hex SHA-256 of the encoding of
 * (namespace tag, ID), so equal text in two namespaces never collides.
 */
export function claimHash(namespace: IdNamespace, id: string): string {
  return sha256Hex(encodeFields([namespace, id]));
}

/**
 * The bit string of a lowercase hex hash, 4 bits per hex digit, most significant first, as `0` and `1` characters.
 * Shard prefixes are prefixes of it.
 *
 * @throws OcpValidationError on any character that is not a lowercase hex digit, as the ledger refuses one
 */
export function hashBits(hash: string): string {
  if (!HEX_DIGIT_PATTERN.test(hash)) {
    throw new OcpValidationError('hash', 'Expected lowercase hex digits', {
      expectedType: 'lowercase hex string',
      receivedValue: hash,
      code: OcpErrorCodes.INVALID_FORMAT,
    });
  }
  let bits = '';
  for (const digit of hash) bits += parseInt(digit, 16).toString(2).padStart(4, '0');
  return bits;
}

/**
 * The prefix of the shard that covers a hash: the shortest prefix of its bit string, of at least 8 bits, that the
 * given shards have. Active shards partition the hash space, so it is the only one. `null` when none covers it, as a
 * write whose inputs miss the covering shard fails.
 */
export function coveringShardPrefix(hash: string, prefixes: { has(prefix: string): boolean }): string | null {
  const bits = hashBits(hash);
  for (let length = INITIAL_PREFIX_BITS; length <= bits.length; length++) {
    const prefix = bits.slice(0, length);
    if (prefixes.has(prefix)) return prefix;
  }
  return null;
}
