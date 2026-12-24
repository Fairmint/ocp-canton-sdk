/**
 * OCF (Open Cap Table Format) comparison utilities.
 *
 * Provides semantic equality comparison for OCF objects with normalization to handle common variations in numeric
 * precision and empty values.
 *
 * @module ocfComparison
 */

import { isImpliedConversionRightTypePair } from './conversionRightType';
import { canonicalizeNumeric10 } from './numeric10';
import { tryIsoDateToDateString } from './typeConversions';

/**
 * Default internal fields added by the database/SDK that should be ignored during comparison.
 * These are not part of the OCF specification.
 */
export const DEFAULT_INTERNAL_FIELDS = [
  '__v', // MongoDB version key
  '_id', // MongoDB document ID
  '_source', // Fixture source marker
  'issuer', // Internal issuer reference
  'tx_hash', // Blockchain transaction hash
  'createdAt', // Database timestamp
  'updatedAt', // Database timestamp
  'is_onchain_synced', // Sync status flag
] as const;

/**
 * Deprecated OCF fields that may differ between source and round-tripped data.
 * These fields may be upgraded or removed during processing.
 *
 * `stock_class_id` is deprecated on a stock plan only. On every other object it names the class a record belongs to, so
 * ignoring this whole list hides a record moved to another class; `replicationComparison` picks the right fields for an
 * entity type.
 */
export const DEFAULT_DEPRECATED_FIELDS = [
  'option_grant_type', // Deprecated in favor of compensation_type
  'current_relationship', // Deprecated in favor of current_relationships (Stakeholder)
  'stock_class_id', // Deprecated in favor of stock_class_ids (StockPlan)
] as const;

/**
 * Options for OCF comparison.
 */
export interface OcfComparisonOptions {
  /**
   * Fields to ignore during comparison. Defaults to empty array (compare all fields).
   * Use DEFAULT_INTERNAL_FIELDS to ignore internal database/SDK fields.
   */
  ignoredFields?: readonly string[];

  /**
   * Deprecated fields that may differ between source and destination.
   * Defaults to empty array (compare all fields).
   * Use DEFAULT_DEPRECATED_FIELDS to ignore deprecated OCF fields.
   */
  deprecatedFields?: readonly string[];

  /**
   * Whether to report differences for debugging. When true, differences are logged to console.
   * Default: false
   */
  reportDifferences?: boolean;

  /**
   * Whether to apply schema-default equivalence rules that require explicit caller intent
   * (rules marked `requiresOptIn`, currently the conversion-rights 1:1 rule).
   *
   * Default: false — conservative. A 1:1 conversion right present on exactly one side is
   * reported as a difference unless the caller opts in, because losing conversion terms
   * is genuine drift for most consumers. Verification flows comparing a database against
   * legacy Canton contracts (where the writer stripped 1:1 defaults) should set this to
   * true deliberately.
   */
  allowSchemaDefaultEquivalence?: boolean;
}

/**
 * Result of an OCF comparison with details about any differences found.
 */
export interface OcfComparisonResult {
  /** Whether the objects are semantically equal. */
  equal: boolean;
  /** List of paths where differences were found. */
  differences: string[];
}

/**
 * OCF fields whose schema type is Numeric, Percentage or an integer. Only these compare by value when both sides are
 * strings: in any other field `"007"` and `"7"` are different texts. No OCF schema uses one of these names for text.
 */
const DECIMAL_FIELDS: ReadonlySet<string> = new Set([
  'amount',
  'cliff_installment',
  'conversion_discount',
  'converts_to_percent',
  'converts_to_quantity',
  'denominator',
  'discount_percentage',
  'ending_share_number',
  'initial_shares_authorized',
  'initial_shares_reserved',
  'length',
  'liquidation_preference_multiple',
  'new_shares_authorized',
  'numerator',
  'occurrences',
  'participation_cap_multiple',
  'period',
  'pro_rata',
  'quantity',
  'quantity_converted',
  'rate',
  'seniority',
  'shares_reserved',
  'starting_share_number',
  'votes_per_share',
]);

/** OCF fields whose schema type is Date, which the ledger may return as a date-time. */
const DATE_FIELDS: ReadonlySet<string> = new Set([
  'accrual_end_date',
  'accrual_start_date',
  'as_of',
  'board_approval_date',
  'date',
  'effective_date',
  'end_date',
  'expiration_date',
  'formation_date',
  'settlement_date',
  'start_date',
  'stockholder_approval_date',
  'trigger_date',
  'warrant_expiration_date',
]);

/** The field a dotted comparison path ends in; an array element belongs to the array's field. */
function fieldOfPath(path: string): string {
  let end = path.length;
  while (path[end - 1] === ']') {
    const open = path.lastIndexOf('[', end - 1);
    if (open === -1 || !/^\d+$/.test(path.slice(open + 1, end - 1))) break;
    end = open;
  }
  return path.slice(path.lastIndexOf('.', end - 1) + 1, end);
}

/** The canonical form of an OCF Numeric or Percentage string, whose leading `0` is optional, if it has one. */
function canonicalDecimal(text: string): string | undefined {
  const result = canonicalizeNumeric10(text.replace(/^([+-]?)\./, '$10.'));
  return result.ok ? result.value : undefined;
}

/**
 * The canonical decimal of a JS number. One with more than 10 decimal places (float noise such as `0.1 + 0.2`) takes
 * the 10 that the ledger stores.
 */
function canonicalNumber(value: number): string {
  const exact = canonicalizeNumeric10(String(value), { allowExponent: true });
  if (exact.ok) return exact.value;
  return canonicalDecimal(value.toFixed(10)) ?? String(value);
}

/**
 * Normalize a field's value for OCF comparison, so that spellings of one value are equal:
 *
 * - Numeric and Percentage strings compare by exact decimal value (`"100"` and `"100.0000000000"`), never through a
 *   float, so two values that differ past float precision stay different
 * - Date strings compare as YYYY-MM-DD, without the time portion of an ISO timestamp
 *
 * Every other string compares exactly, whatever it looks like: the ledger stores ids, names and other text as given.
 */
function normalizeOcfValue(value: unknown, path: string): unknown {
  if (typeof value === 'number' && isFinite(value)) return canonicalNumber(value);
  if (typeof value !== 'string') return value;
  const field = fieldOfPath(path);
  if (DECIMAL_FIELDS.has(field)) return canonicalDecimal(value) ?? value;
  if (DATE_FIELDS.has(field)) return tryIsoDateToDateString(value) ?? value;
  return value;
}

/**
 * Whether a JS number and a string hold the same decimal. DB JSONB can store an amount as a number (`22500`) while DAML
 * readback returns a string (`"22500"`). One side being a number makes this a numeric comparison in any field.
 */
function isSameNumberAcrossTypes(a: unknown, b: unknown): boolean {
  const [number, text] = typeof a === 'number' ? [a, b] : [b, a];
  if (typeof number !== 'number' || typeof text !== 'string' || !isFinite(number)) return false;
  return canonicalNumber(number) === canonicalDecimal(text);
}

/**
 * Check if a value should be treated as undefined/empty for comparison purposes.
 *
 * Handles OCF-specific patterns where empty/null/placeholder values should match:
 *
 * - Null, undefined
 * - Empty strings, which the writer drops; a string of spaces is stored, so it counts as a value
 * - Empty arrays or arrays where all elements are undefined-like
 * - Empty objects or objects where all values are undefined-like
 * - ShareNumberRange objects with 0-0 range (placeholder)
 *
 * @param value - Value to check
 * @returns True if value should be treated as undefined
 */
function isUndefinedLike(value: unknown): boolean {
  // Null or undefined
  if (value === undefined || value === null) return true;

  if (value === '') return true;

  // Helper: detect a ShareNumberRange object with both start/end equal to zero
  const isZero = (v: unknown): boolean => v === 0 || (typeof v === 'string' && canonicalDecimal(v) === '0');
  const isZeroShareRange = (v: unknown): boolean => {
    if (!v || typeof v !== 'object') return false;
    const obj = v as Record<string, unknown>;
    return isZero(obj['starting_share_number']) && isZero(obj['ending_share_number']);
  };

  // Arrays: treat as undefined-like if empty or every element is undefined-like
  // Also treat arrays composed entirely of 0-0 share number ranges as undefined-like placeholders
  if (Array.isArray(value)) {
    if (value.length === 0) return true;
    if (value.every((v) => isUndefinedLike(v))) return true;
    if (value.every((v) => isZeroShareRange(v))) return true;
    return false;
  }

  // Objects: treat as undefined-like if empty or every property is undefined-like
  // Also treat a single 0-0 ShareNumberRange object as undefined-like placeholder
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj);
    if (keys.length === 0) return true;
    if (isZeroShareRange(value)) return true;
    return keys.every((k) => isUndefinedLike(obj[k]));
  }

  return false;
}

/**
 * Pair up two arrays for comparison. When one is longer only by undefined-like elements (an empty comment, a 0-0 share
 * number range), which the writer drops, those are left out wherever they stand so the remaining elements line up.
 */
function alignArrays(a: readonly unknown[], b: readonly unknown[]): [readonly unknown[], readonly unknown[]] {
  if (a.length === b.length) return [a, b];
  const presentA = a.filter((item) => !isUndefinedLike(item));
  const presentB = b.filter((item) => !isUndefinedLike(item));
  return presentA.length === presentB.length ? [presentA, presentB] : [a, b];
}

/**
 * Schema-default equivalence rules.
 *
 * OCF data reaches this SDK from differently-shaped producers: the database may store
 * explicit values that Canton legacy contracts omit (or vice versa) because an OCF
 * schema default (or a semantically identical default shape) applies on one side.
 * These rules describe OCF schema-level equivalences where two differently-shaped
 * payloads are semantically identical, so `ocfCompare` and `diffOcfObjects` can treat
 * them as equal instead of reporting benign drift.
 *
 * Each rule has:
 * - a stable `id` (useful for logs, tests, and debugging),
 * - a `match` path matcher against the dotted comparison path (`exact` for equality,
 *   `suffix` for "path equals or ends with `.<path>`" on dotted-segment boundaries),
 * - a pure, side-agnostic `isEquivalent(valA, valB)` predicate that returns true when
 *   the two values should be treated as schema-default equivalent.
 *
 * Rules must stay narrow: a rule that fires too broadly can mask real drift in the
 * Gate A parity check.
 */
export interface SchemaDefaultEquivalenceRule {
  /** Stable identifier for the rule (used in logs, tests, and debugging). */
  readonly id: string;
  /** Human-readable rationale for why the shapes are semantically equivalent. */
  readonly description: string;
  /** Path matcher applied to the dotted comparison path. */
  readonly match: SchemaDefaultEquivalencePathMatcher;
  /** Pure predicate: true when this value pair is schema-default equivalent. */
  readonly isEquivalent: (valA: unknown, valB: unknown) => boolean;
  /**
   * When true, the rule only applies if the caller explicitly opted in via
   * {@link OcfComparisonOptions.allowSchemaDefaultEquivalence}. Use for rules that
   * mask differences a typical consumer should see (e.g. a conversion right present
   * on only one side), as opposed to pure schema defaults (e.g. a `false` default).
   */
  readonly requiresOptIn?: boolean;
}

/** Matcher for a rule's dotted path: exact equality or dotted-segment suffix match. */
export type SchemaDefaultEquivalencePathMatcher =
  { readonly kind: 'exact'; readonly path: string } | { readonly kind: 'suffix'; readonly path: string };

/**
 * Data-driven table consulted by {@link isSchemaDefaultEquivalent}.
 *
 * Order matters only for readability; every matching rule whose predicate returns
 * true makes the pair equivalent.
 */
export const SCHEMA_DEFAULT_EQUIVALENCE_RULES: readonly SchemaDefaultEquivalenceRule[] = [
  {
    id: 'portion-remainder-false-default',
    description:
      'OCF VestingConditionPortion.remainder defaults to false, so an explicit false is equivalent to the field being omitted (undefined-like).',
    match: { kind: 'suffix', path: 'portion.remainder' },
    isEquivalent: (valA, valB) =>
      (valA === false && isUndefinedLike(valB)) || (valB === false && isUndefinedLike(valA)),
  },
  {
    id: 'pps-mechanism-discount-false-default',
    description:
      'OCF SharePriceBasedConversionMechanism.discount is optional, and the schema admits its absence only when no ' +
      'discount is given. The DAML field is required, so an omitted discount is stored and read back as false.',
    match: { kind: 'suffix', path: 'conversion_mechanism.discount' },
    isEquivalent: (valA, valB) =>
      (valA === false && isUndefinedLike(valB)) || (valB === false && isUndefinedLike(valA)),
  },
  {
    id: 'stakeholder-relationships-unordered',
    description:
      'OCF gives the order and the repeats of a stakeholder current_relationships array no meaning, so two arrays ' +
      'with the same members are equivalent.',
    match: { kind: 'suffix', path: 'current_relationships' },
    isEquivalent: (valA, valB) => haveSameMembers(valA, valB),
  },
  {
    id: 'vestings-unordered-without-zero-rows',
    description:
      'OCF gives the order of a vestings array no meaning, and the writer drops a row whose amount is zero, which the ' +
      'contract cannot store. Two arrays with the same other rows are equivalent.',
    match: { kind: 'suffix', path: 'vestings' },
    isEquivalent: (valA, valB) => haveSameVestings(valA, valB),
  },
  {
    id: 'conversion-rights-single-1to1-ratio',
    description:
      'A stock class (or warrant) conversion_rights array holding exactly one complete 1:1 RATIO_CONVERSION right ' +
      '(NORMAL rounding, valid Numeric amount, and ISO currency code in conversion_price) is economically identical ' +
      'to having no conversion right at all, so it is equivalent to the field being absent (null/undefined) or an ' +
      'empty array. Rights with converts_to_future_round: true, a non-NORMAL rounding_type, a missing or malformed ' +
      'conversion_price, or a non-1:1 ratio change semantics and are NOT equivalent.',
    match: { kind: 'suffix', path: 'conversion_rights' },
    isEquivalent: (valA, valB) => isOneToOneRatioConversionRightsPair(valA, valB),
    requiresOptIn: true,
  },
];

// Freeze the exported table, rules, and matchers so consumers cannot mutate comparison
// semantics process-wide (ocfCompare reads these same objects; see Copilot review).
for (const rule of SCHEMA_DEFAULT_EQUIVALENCE_RULES) {
  Object.freeze(rule);
  Object.freeze(rule.match);
}
Object.freeze(SCHEMA_DEFAULT_EQUIVALENCE_RULES);

/** Whether both values are arrays with the same members, whatever their order and repeats. */
function haveSameMembers(valA: unknown, valB: unknown): boolean {
  if (!Array.isArray(valA) || !Array.isArray(valB)) return false;
  const membersA = new Set<unknown>(valA);
  const membersB = new Set<unknown>(valB);
  return membersA.size === membersB.size && [...membersA].every((member) => membersB.has(member));
}

/** The rows of a vestings array that the ledger stores, as sortable keys, or `undefined` when it is not well formed. */
function vestingKeys(value: unknown): string[] | undefined {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return undefined;
  const keys: string[] = [];
  for (const row of value as unknown[]) {
    if (!row || typeof row !== 'object') return undefined;
    const { date, amount, ...rest } = row as Record<string, unknown>;
    const day = tryIsoDateToDateString(date);
    const decimal =
      typeof amount === 'number' ? canonicalNumber(amount) : typeof amount === 'string' && canonicalDecimal(amount);
    if (day === null || typeof decimal !== 'string' || !Object.values(rest).every((item) => item === undefined))
      return undefined;
    if (decimal !== '0') keys.push(`${day} ${decimal}`);
  }
  return keys.sort();
}

/** Whether two vestings arrays hold the same rows, repeats included, whatever their order. */
function haveSameVestings(valA: unknown, valB: unknown): boolean {
  const keysA = vestingKeys(valA);
  const keysB = vestingKeys(valB);
  return keysA !== undefined && keysA.length === keysB?.length && keysA.every((key, index) => key === keysB[index]);
}

/**
 * Match a dotted comparison path against a rule's matcher.
 *
 * Suffix matches only fire on segment boundaries (`x.portion.remainder` matches,
 * `x.notportion.remainder` does not).
 */
function pathMatchesRule(path: string, rule: SchemaDefaultEquivalenceRule): boolean {
  if (rule.match.kind === 'exact') return path === rule.match.path;
  return path === rule.match.path || path.endsWith(`.${rule.match.path}`);
}

/**
 * Check whether a ratio component is exactly 1.
 *
 * Only OCF Numeric(10) strings are accepted (± sign allowed, at most 10 fractional
 * digits — same pattern as src/utils/numeric10.ts; no exponent, no
 * whitespace), and equality is decided by exact decimal-string comparison on the
 * digits, NOT float conversion: float64 rounds near-one decimals like
 * '1.0000000000000001' to 1, which would wrongly classify a non-1:1 right as 1:1.
 * Over-precision values (>10 fractional digits) are schema-invalid and rejected.
 */
function isNumericOne(value: unknown): boolean {
  // Canonical OCF Numeric is a string (src/types/native.ts; the stock-class write path
  // enforces the string contract). A numeric component is schema-invalid — same
  // strictness as the Monetary amount check below — and must surface as drift rather
  // than be masked by this rule (see Copilot review).
  if (typeof value !== 'string' || !OCF_NUMERIC_10_PATTERN.test(value)) return false;
  // Exact decimal '1' without float conversion: reject any signed negative value
  // ('-1', '-0.0' are not 1:1 — a negative ratio is real economics, not a default),
  // strip an optional '+' sign, then strip leading integer zeroes ('01', '0001.00',
  // '+01' — all schema-valid Numeric encodings of 1 per numeric10.ts). The remaining
  // integer part must be '1' with a fraction part that is absent or all zeros.
  if (value.startsWith('-')) return false;
  const unsigned = value.startsWith('+') ? value.slice(1) : value;
  const stripped = unsigned.replace(/^0+(?=\d)/, '');
  const [integerPart, fractionPart] = stripped.split('.') as [string, string | undefined];
  if (integerPart === '0') return false;
  if (integerPart !== '1') return false;
  return fractionPart === undefined || /^0*$/.test(fractionPart);
}

/** OCF Numeric(10) canonical pattern — matches src/utils/numeric10.ts OCF_NUMERIC_PATTERN (±, ≤10 decimals). */
const OCF_NUMERIC_10_PATTERN = /^[+-]?\d+(?:\.\d{1,10})?$/;

/** ISO 4217 three-letter uppercase alphabetic currency code (OCF Monetary.currency). */
const OCF_CURRENCY_PATTERN = /^[A-Z]{3}$/;

/**
 * Allowed property names per the pinned OCF schemas (additionalProperties: false):
 * - StockClassConversionRight: type, conversion_mechanism, converts_to_future_round,
 *   converts_to_stock_class_id
 * - RatioConversionMechanism: type, conversion_price, ratio, rounding_type
 * - Ratio: numerator, denominator
 * - Monetary: amount, currency
 * Unknown keys at any nested boundary are schema-invalid and must surface as drift
 * rather than being masked by this rule (see Copilot review).
 */
const OCF_RIGHT_ALLOWED_KEYS = new Set([
  'type',
  'conversion_mechanism',
  'converts_to_future_round',
  'converts_to_stock_class_id',
]);
const OCF_RATIO_MECH_ALLOWED_KEYS = new Set(['type', 'conversion_price', 'ratio', 'rounding_type']);
const OCF_RATIO_ALLOWED_KEYS = new Set(['numerator', 'denominator']);
const OCF_MONETARY_ALLOWED_KEYS = new Set(['amount', 'currency']);

/**
 * Conversion-rights-specific absence: only null, undefined, or an empty array count as
 * "no right". Deliberately narrower than isUndefinedLike, which also treats '' , all-
 * undefined arrays, and 0-0 share-range placeholders as absent — those are malformed
 * conversion_rights payloads and must surface as drift, not be masked by this rule.
 */
function isConversionRightsAbsent(value: unknown): boolean {
  return value === null || value === undefined || (Array.isArray(value) && value.length === 0);
}

/**
 * Check whether every own key of a parsed object is in the allowed set (pinned OCF
 * schemas declare additionalProperties: false). Prototype-polluting keys (e.g.
 * __proto__) are treated as unknown.
 */
function allKeysAllowed(obj: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  return Object.keys(obj).every((key) => allowed.has(key));
}

/**
 * A right counts as 1:1 RATIO_CONVERSION iff:
 * - `type` is `STOCK_CLASS_CONVERSION_RIGHT` or absent (OCF makes it an optional const),
 * - `conversion_mechanism.type` is `RATIO_CONVERSION`,
 * - the ratio numerator and denominator are both exactly 1 as OCF Numeric(10) strings
 *   (numeric components are schema-invalid and surface as drift — see isNumericOne).
 *
 * A right with `converts_to_future_round: true` changes semantics (it converts into a
 * round that does not exist yet) and is explicitly NOT schema-default equivalent.
 */
function isOneToOneRatioConversionRight(right: unknown): boolean {
  if (!right || typeof right !== 'object' || Array.isArray(right)) return false;
  const obj = right as Record<string, unknown>;

  // additionalProperties: false at every nested object boundary (pinned OCF schemas):
  // unknown keys anywhere in the right must surface as drift, not be masked.
  if (!allKeysAllowed(obj, OCF_RIGHT_ALLOWED_KEYS)) return false;

  if (obj['type'] !== undefined && obj['type'] !== 'STOCK_CLASS_CONVERSION_RIGHT') return false;

  const mechanism = obj['conversion_mechanism'];
  if (!mechanism || typeof mechanism !== 'object' || Array.isArray(mechanism)) return false;
  const mechanismObj = mechanism as Record<string, unknown>;
  if (!allKeysAllowed(mechanismObj, OCF_RATIO_MECH_ALLOWED_KEYS)) return false;
  if (mechanismObj['type'] !== 'RATIO_CONVERSION') return false;

  const { ratio } = mechanismObj;
  if (!ratio || typeof ratio !== 'object' || Array.isArray(ratio)) return false;
  const ratioObj = ratio as Record<string, unknown>;
  if (!allKeysAllowed(ratioObj, OCF_RATIO_ALLOWED_KEYS)) return false;
  if (!isNumericOne(ratioObj['numerator']) || !isNumericOne(ratioObj['denominator'])) return false;

  // Require the complete intended right shape before treating it as schema-default:
  // OCF mandates rounding_type (only NORMAL is part of the 1:1 default shape — CEILING/FLOOR
  // change fractional-share semantics) and a well-formed conversion_price.
  if (mechanismObj['rounding_type'] !== 'NORMAL') return false;
  const conversionPrice = mechanismObj['conversion_price'];
  if (
    !conversionPrice ||
    typeof conversionPrice !== 'object' ||
    Array.isArray(conversionPrice) ||
    !allKeysAllowed(conversionPrice as Record<string, unknown>, OCF_MONETARY_ALLOWED_KEYS) ||
    typeof (conversionPrice as Record<string, unknown>)['amount'] !== 'string' ||
    !OCF_NUMERIC_10_PATTERN.test((conversionPrice as Record<string, unknown>)['amount'] as string) ||
    typeof (conversionPrice as Record<string, unknown>)['currency'] !== 'string' ||
    !OCF_CURRENCY_PATTERN.test((conversionPrice as Record<string, unknown>)['currency'] as string)
  ) {
    // Malformed Monetary values (null/non-string/non-numeric amounts, invalid currency
    // codes) are not schema-default shapes — they must surface as real drift. See
    // Monetary in src/types/native.ts and validateMonetary in src/utils/typeConversions.ts.
    return false;
  }

  // converts_to_future_round: true means the right converts into a future round —
  // that is real economics, not a schema default. The field is boolean in the OCF
  // contract: absent, null, and the literal false are the legitimate "no future round"
  // encodings; any other defined non-boolean value (e.g. "false", 0, "yes") is a
  // malformed payload and must surface as drift, not be masked by this rule.
  const futureRound = obj['converts_to_future_round'];
  if (futureRound === true) return false;
  if (futureRound !== undefined && futureRound !== null && futureRound !== false && typeof futureRound !== 'boolean') {
    return false;
  }

  // converts_to_stock_class_id is a string in the OCF contract and the write boundary
  // requires a non-empty string target (stockClassDataToDaml.ts). A defined non-string
  // or empty target is malformed and must surface as drift, not be masked by this rule.
  const targetId = obj['converts_to_stock_class_id'];
  if (targetId !== undefined && targetId !== null && (typeof targetId !== 'string' || targetId.length === 0)) {
    return false;
  }

  return true;
}

/**
 * Check whether a conversion_rights value pair is schema-default equivalent:
 * one side absent (null/undefined/empty array) and the other side an array
 * holding exactly one 1:1 RATIO_CONVERSION right. Pure and side-agnostic.
 */
function isOneToOneRatioConversionRightsPair(valA: unknown, valB: unknown): boolean {
  const aAbsent = isConversionRightsAbsent(valA);
  const bAbsent = isConversionRightsAbsent(valB);

  // Both sides absent: trivially equivalent (also handled generically upstream).
  if (aAbsent && bAbsent) return true;

  // Exactly one side must be absent; the other must hold exactly one 1:1 right.
  if (aAbsent !== bAbsent) {
    const rights = aAbsent ? valB : valA;
    if (Array.isArray(rights) && rights.length === 1 && isOneToOneRatioConversionRight(rights[0])) {
      return true;
    }
  }

  return false;
}

/**
 * Check semantic equivalence for schema-defaulted fields.
 *
 * Consults the data-driven {@link SCHEMA_DEFAULT_EQUIVALENCE_RULES} table: for each
 * **non-opt-in** rule whose path matcher matches the dotted comparison path, the rule's
 * pure predicate decides whether the two differently-shaped values are semantically
 * identical at the OCF schema level. Rules marked `requiresOptIn` are always skipped
 * here — to evaluate them, call {@link isSchemaDefaultEquivalentWithContext} with
 * `{ allowSchemaDefaultEquivalence: true }` (or compare via `ocfCompare` with the
 * `allowSchemaDefaultEquivalence` option).
 *
 * Examples:
 * - OCF `VestingConditionPortion.remainder` (non-opt-in): omitted and `false` are
 *   equivalent because the schema default is false.
 * - `conversion_rights` (opt-in, NOT evaluated by this function): an array with exactly
 *   one complete 1:1 RATIO_CONVERSION right (NORMAL rounding, valid Numeric amount, and
 *   ISO currency code) is equivalent to the field being absent or empty — but only when
 *   the caller opts in via `isSchemaDefaultEquivalentWithContext(..., {
 *   allowSchemaDefaultEquivalence: true })`.
 */
export function isSchemaDefaultEquivalent(path: string, valA: unknown, valB: unknown): boolean {
  return isSchemaDefaultEquivalentWithContext(path, valA, valB, { allowSchemaDefaultEquivalence: false });
}

/**
 * Check semantic equivalence for schema-defaulted fields with explicit comparison context.
 *
 * Rules marked `requiresOptIn: true` only apply when the caller passes
 * `allowSchemaDefaultEquivalence: true` in the options; other rules always apply. The rules do not see `ignoredFields`.
 */
export function isSchemaDefaultEquivalentWithContext(
  path: string,
  valA: unknown,
  valB: unknown,
  options: Pick<OcfComparisonOptions, 'allowSchemaDefaultEquivalence' | 'ignoredFields'>
): boolean {
  const optIn = options.allowSchemaDefaultEquivalence === true;
  for (const rule of SCHEMA_DEFAULT_EQUIVALENCE_RULES) {
    if (rule.requiresOptIn === true && !optIn) continue;
    if (!pathMatchesRule(path, rule)) continue;
    const { ignoredFields = [] } = options;
    if (rule.isEquivalent(withoutFields(valA, ignoredFields), withoutFields(valB, ignoredFields))) return true;
  }
  return false;
}

/** A copy of a value without the given fields, at any depth. */
function withoutFields(value: unknown, fields: readonly string[]): unknown {
  if (fields.length === 0 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => withoutFields(item, fields));
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !fields.includes(key))
      .map(([key, item]) => [key, withoutFields(item, fields)])
  );
}

/**
 * Deep equality comparison for OCF objects with normalization.
 *
 * This comparison:
 *
 * - Compares Numeric and Percentage fields by exact decimal value, and Date fields by calendar date
 * - Compares every other string exactly
 * - Treats empty arrays/objects as equivalent to undefined
 * - Recursively compares nested objects
 * - Optionally ignores internal/deprecated fields
 *
 * @param a - First OCF object
 * @param b - Second OCF object
 * @param options - Comparison options
 * @returns True if objects are semantically equal
 */
export function ocfDeepEqual(a: unknown, b: unknown, options?: OcfComparisonOptions): boolean {
  const result = ocfCompare(a, b, options);
  return result.equal;
}

/**
 * Compare two OCF objects and return detailed results.
 *
 * @param a - First OCF object (typically the source/expected value)
 * @param b - Second OCF object (typically the result/actual value)
 * @param options - Comparison options
 * @returns Comparison result with equality status and list of differences
 *
 * @example
 * ```typescript
 * const result = ocfCompare(sourceFixture, readBackData, {
 *   ignoredFields: DEFAULT_INTERNAL_FIELDS,
 *   reportDifferences: true
 * });
 *
 * if (!result.equal) {
 *   console.log('Differences found:', result.differences);
 * }
 * ```
 */
export function ocfCompare(a: unknown, b: unknown, options?: OcfComparisonOptions): OcfComparisonResult {
  const ignoredFields = new Set(options?.ignoredFields ?? []);
  const deprecatedFields = new Set(options?.deprecatedFields ?? []);
  const allIgnored = new Set([...ignoredFields, ...deprecatedFields]);
  const reportDifferences = options?.reportDifferences ?? false;
  const cmpContext = {
    allowSchemaDefaultEquivalence: options?.allowSchemaDefaultEquivalence === true,
    ignoredFields: [...allIgnored],
  };

  const differences: string[] = [];

  function compare(valA: unknown, valB: unknown, path: string): boolean {
    // Consider empty arrays equivalent to undefined
    if (isUndefinedLike(valA) && isUndefinedLike(valB)) return true;

    // Handle null/undefined
    if (valA === valB) return true;
    if (valA == null || valB == null) {
      differences.push(`${path}: ${JSON.stringify(valA)} !== ${JSON.stringify(valB)}`);
      return false;
    }

    // Handle different types
    if (typeof valA !== typeof valB) {
      if (isSameNumberAcrossTypes(valA, valB)) return true;
      differences.push(`${path}: type mismatch (${typeof valA} vs ${typeof valB})`);
      return false;
    }

    // Handle objects and arrays
    if (typeof valA === 'object' && typeof valB === 'object') {
      const objA = valA as Record<string, unknown>;
      const objB = valB as Record<string, unknown>;

      // Handle arrays
      if (Array.isArray(valA) && Array.isArray(valB)) {
        const [itemsA, itemsB] = alignArrays(valA, valB);
        if (itemsA.length !== itemsB.length) {
          differences.push(`${path}: array length mismatch (${valA.length} vs ${valB.length})`);
          return false;
        }

        let allMatch = true;
        for (let i = 0; i < itemsA.length; i++) {
          if (!compare(itemsA[i], itemsB[i], `${path}[${i}]`)) {
            allMatch = false;
          }
        }
        return allMatch;
      }

      // Get all keys, excluding ignored fields
      const keysA = Object.keys(objA).filter((k) => !allIgnored.has(k));
      const keysB = Object.keys(objB).filter((k) => !allIgnored.has(k));
      const allKeys = Array.from(new Set([...keysA, ...keysB]));

      let allMatch = true;

      // Check if all keys match
      for (const key of allKeys) {
        const childValA = objA[key];
        const childValB = objB[key];
        const childPath = path ? `${path}.${key}` : key;

        if (isSchemaDefaultEquivalentWithContext(childPath, childValA, childValB, cmpContext)) continue;
        if (key === 'type' && isImpliedConversionRightTypePair(objA, objB)) continue;

        // conversion_rights uses the strict schema-specific absence check so malformed
        // empty shapes ('', {}, [undefined]) are reported as drift instead of being
        // silently skipped by the generic undefined-like fallback (see Copilot review).
        if (childPath === 'conversion_rights' || childPath.endsWith('.conversion_rights')) {
          const aAbsent = isConversionRightsAbsent(childValA);
          const bAbsent = isConversionRightsAbsent(childValB);
          if (aAbsent && bAbsent) continue;
          if (aAbsent !== bAbsent) {
            differences.push(`${childPath}: one side is empty/undefined (conversion_rights)`);
            allMatch = false;
            continue;
          }
        } else {
          // Treat empty arrays as undefined-like and skip if both are undefined-like
          if (isUndefinedLike(childValA) && isUndefinedLike(childValB)) continue;

          // If one is undefined-like and the other isn't, they don't match
          if (isUndefinedLike(childValA) !== isUndefinedLike(childValB)) {
            differences.push(`${childPath}: one side is empty/undefined`);
            allMatch = false;
            continue;
          }
        }

        // Recursively compare values
        if (!compare(childValA, childValB, childPath)) {
          allMatch = false;
        }
      }

      return allMatch;
    }

    // Handle primitive values with normalization
    const normalizedA = normalizeOcfValue(valA, path);
    const normalizedB = normalizeOcfValue(valB, path);

    if (normalizedA !== normalizedB) {
      differences.push(`${path}: ${JSON.stringify(valA)} !== ${JSON.stringify(valB)}`);
      return false;
    }

    return true;
  }

  const equal = compare(a, b, '');

  if (reportDifferences && differences.length > 0) {
    // eslint-disable-next-line no-console
    console.log('OCF comparison differences:');
    for (const diff of differences) {
      // eslint-disable-next-line no-console
      console.log(`  - ${diff}`);
    }
  }

  return { equal, differences };
}

/**
 * Generate detailed diffs between two OCF objects with normalization.
 *
 * Uses the same normalization logic as ocfCompare (isUndefinedLike, normalizeOcfValue)
 * but produces simplified human-readable diff strings instead of a structured result.
 *
 * Note: Unlike ocfCompare, this function does not support ignoredFields or deprecatedFields options.
 * Use ocfCompare with reportDifferences: true if you need field filtering.
 *
 * @param a - First object (typically ledger/source data)
 * @param b - Second object (typically database/destination data)
 * @param path - Current path in the object tree (for recursive calls)
 * @param options - Optional comparison context. `allowSchemaDefaultEquivalence: true`
 *   enables rules marked `requiresOptIn` (currently the conversion-rights single 1:1
 *   RATIO_CONVERSION equivalence). Default: false — a one-sided 1:1 right is reported
 *   as drift unless the caller opts in deliberately (see Copilot review).
 * @returns Array of diff descriptions
 *
 * @example
 * ```typescript
 * const diffs = diffOcfObjects(ledgerData, dbData);
 * if (diffs.length > 0) {
 *   console.log('Differences found:', diffs);
 * }
 * ```
 */
export function diffOcfObjects(
  a: unknown,
  b: unknown,
  path = '',
  options?: Pick<OcfComparisonOptions, 'allowSchemaDefaultEquivalence'>
): string[] {
  const cmpContext = { allowSchemaDefaultEquivalence: options?.allowSchemaDefaultEquivalence === true };
  const diffs: string[] = [];

  // Consider empty arrays equivalent to undefined
  if (isUndefinedLike(a) && isUndefinedLike(b)) {
    return diffs;
  }

  if (typeof a !== typeof b) {
    if (isSameNumberAcrossTypes(a, b)) return diffs;
    diffs.push(`${path || '(root)'}: type mismatch (${typeof a} vs ${typeof b})`);
    return diffs;
  }

  if (typeof a === 'object' && a && b && typeof b === 'object') {
    // Handle arrays with proper [index] path format
    if (Array.isArray(a) && Array.isArray(b)) {
      const [itemsA, itemsB] = alignArrays(a, b);
      if (itemsA.length !== itemsB.length) {
        diffs.push(`${path || '(root)'}: array length mismatch (${a.length} vs ${b.length})`);
      }

      // Compare array elements
      const maxLen = Math.max(itemsA.length, itemsB.length);
      for (let i = 0; i < maxLen; i++) {
        const subPath = path ? `${path}[${i}]` : `[${i}]`;
        const av = itemsA[i];
        const bv = itemsB[i];

        if (isUndefinedLike(av) && isUndefinedLike(bv)) continue;
        if (!isUndefinedLike(av) && isUndefinedLike(bv)) {
          diffs.push(`${subPath}: present in ledger only -> ${JSON.stringify(av)}`);
          continue;
        }
        if (isUndefinedLike(av) && !isUndefinedLike(bv)) {
          diffs.push(`${subPath}: present in DB only -> ${JSON.stringify(bv)}`);
          continue;
        }
        diffs.push(...diffOcfObjects(av, bv, subPath, options));
      }
      return diffs;
    }

    // Handle objects
    const objA = a as Record<string, unknown>;
    const objB = b as Record<string, unknown>;

    // Get all keys
    const keysA = Object.keys(objA);
    const keysB = Object.keys(objB);
    const keys = Array.from(new Set([...keysA, ...keysB])).sort();

    for (const key of keys) {
      const subPath = path ? `${path}.${key}` : key;
      const av = objA[key];
      const bv = objB[key];

      if (isSchemaDefaultEquivalentWithContext(subPath, av, bv, cmpContext)) continue;
      if (key === 'type' && isImpliedConversionRightTypePair(objA, objB)) continue;

      // conversion_rights uses the strict schema-specific absence check so malformed
      // empty shapes ('', {}, [undefined]) are reported as drift instead of being
      // classified by the generic undefined-like fallback (see Copilot review).
      if (subPath === 'conversion_rights' || subPath.endsWith('.conversion_rights')) {
        const aAbsent = isConversionRightsAbsent(av);
        const bAbsent = isConversionRightsAbsent(bv);
        if (aAbsent && bAbsent) continue;
        if (aAbsent !== bAbsent) {
          // `a` is the ledger (first argument) and `b` the DB (second argument) in
          // diffOcfObjects — match the labels used by the generic branches above.
          diffs.push(
            aAbsent
              ? `${subPath}: present in DB only -> ${JSON.stringify(bv)}`
              : `${subPath}: present in ledger only -> ${JSON.stringify(av)}`
          );
          continue;
        }
      } else {
        if (isUndefinedLike(av) && isUndefinedLike(bv)) continue;
        if (!isUndefinedLike(av) && isUndefinedLike(bv)) {
          diffs.push(`${subPath}: present in ledger only -> ${JSON.stringify(av)}`);
          continue;
        }
        if (isUndefinedLike(av) && !isUndefinedLike(bv)) {
          diffs.push(`${subPath}: present in DB only -> ${JSON.stringify(bv)}`);
          continue;
        }
      }
      diffs.push(...diffOcfObjects(av, bv, subPath, options));
    }
    return diffs;
  }

  // Compare primitive values with normalization
  const normalizedA = normalizeOcfValue(a, path);
  const normalizedB = normalizeOcfValue(b, path);

  if (normalizedA !== normalizedB) {
    diffs.push(`${path || '(root)'}: ${JSON.stringify(normalizedA)} != ${JSON.stringify(normalizedB)}`);
  }
  return diffs;
}

/**
 * Error interface for OCF mismatch errors with diff information.
 */
export interface OcfMismatchError extends Error {
  /** List of differences between the two OCF objects */
  ocfDiffs: string[];
  /** The ledger/source OCF data */
  ledgerOcfJson: unknown;
  /** The database/destination OCF data */
  dbOcfJson: unknown;
}

/**
 * Type guard to check if an error is an OCF mismatch error.
 *
 * @param error - Error to check
 * @returns True if error is an OcfMismatchError
 */
export function isOcfMismatchError(error: unknown): error is OcfMismatchError {
  return error instanceof Error && 'ocfDiffs' in error && 'ledgerOcfJson' in error && 'dbOcfJson' in error;
}

/**
 * Create an enhanced error with OCF diff information.
 *
 * @param message - Error message
 * @param diffs - Array of diff descriptions from diffOcfObjects
 * @param ledgerData - The ledger/source OCF data
 * @param dbData - The database/destination OCF data
 * @returns An OcfMismatchError with the diff information attached
 *
 * @example
 * ```typescript
 * const diffs = diffOcfObjects(ledgerData, dbData);
 * if (diffs.length > 0) {
 *   throw createOcfMismatchError('OCF data mismatch', diffs, ledgerData, dbData);
 * }
 * ```
 */
export function createOcfMismatchError(
  message: string,
  diffs: string[],
  ledgerData: unknown,
  dbData: unknown
): OcfMismatchError {
  const error = new Error(message) as OcfMismatchError;
  error.ocfDiffs = diffs;
  error.ledgerOcfJson = ledgerData;
  error.dbOcfJson = dbData;
  return error;
}

/**
 * Strip internal and deprecated fields from an OCF object for cleaner comparison.
 *
 * @param obj - The OCF object to clean
 * @param fieldsToRemove - Fields to remove (defaults to DEFAULT_INTERNAL_FIELDS + DEFAULT_DEPRECATED_FIELDS)
 * @returns A new object with the specified fields removed
 */
export function stripInternalFields<T extends Record<string, unknown>>(
  obj: T,
  fieldsToRemove?: readonly string[]
): Partial<T> {
  const toRemove = new Set(fieldsToRemove ?? [...DEFAULT_INTERNAL_FIELDS, ...DEFAULT_DEPRECATED_FIELDS]);

  // Helper to process array items (handles nested arrays recursively)
  const processArrayItem = (item: unknown): unknown => {
    if (!item || typeof item !== 'object') {
      return item;
    }
    if (Array.isArray(item)) {
      return item.map(processArrayItem);
    }
    return stripInternalFields(item as Record<string, unknown>, fieldsToRemove);
  };

  const result: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(obj)) {
    if (toRemove.has(key)) continue;

    if (value && typeof value === 'object' && !Array.isArray(value)) {
      result[key] = stripInternalFields(value as Record<string, unknown>, fieldsToRemove);
    } else if (Array.isArray(value)) {
      result[key] = value.map(processArrayItem);
    } else {
      result[key] = value;
    }
  }

  return result as Partial<T>;
}
