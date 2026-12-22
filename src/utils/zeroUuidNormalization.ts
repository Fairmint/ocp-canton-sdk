/** Database sentinel used to represent an absent UUID reference. */
export const ZERO_UUID = '00000000-0000-0000-0000-000000000000' as const;

/** The issuances whose optional `stock_plan_id` and `vesting_terms_id` a source database may fill with the sentinel. */
const OPTIONAL_ISSUANCE_REFERENCES: ReadonlyMap<string, readonly string[]> = new Map([
  ['TX_STOCK_ISSUANCE', ['stock_plan_id', 'vesting_terms_id']],
  ['TX_EQUITY_COMPENSATION_ISSUANCE', ['stock_plan_id', 'vesting_terms_id']],
  ['TX_PLAN_SECURITY_ISSUANCE', ['stock_plan_id', 'vesting_terms_id']],
  ['TX_WARRANT_ISSUANCE', ['vesting_terms_id']],
]);

/**
 * Treat the all-zero UUID a source database writes for an absent optional reference as absence.
 *
 * Only the optional references that sentinel is known to fill are cleared: an issuance's `stock_plan_id` and
 * `vesting_terms_id`, and the top-level `balance_security_id` of any record. Every other string keeps the value,
 * because the all-zero UUID is a valid OCF string.
 */
export function normalizeZeroUuidReferences(data: Record<string, unknown>): Record<string, unknown> {
  const objectType = typeof data.object_type === 'string' ? data.object_type : '';
  const fields = ['balance_security_id', ...(OPTIONAL_ISSUANCE_REFERENCES.get(objectType) ?? [])];
  if (!fields.some((field) => data[field] === ZERO_UUID)) return data;
  const result = { ...data };
  for (const field of fields) {
    if (result[field] === ZERO_UUID) delete result[field];
  }
  return result;
}

/**
 * Recursively normalize the exact all-zero UUID sentinel to absence.
 *
 * This clears every field at every depth, so use it only on data known to hold the UUID as a placeholder. The OCF
 * parse and the replication comparison use {@link normalizeZeroUuidReferences}.
 *
 * Object properties containing the sentinel are omitted. Array positions are
 * retained as `undefined` so required array members still fail OCF schema
 * validation instead of being silently removed.
 */
export function normalizeZeroUuidSentinels(value: string): string | undefined;
export function normalizeZeroUuidSentinels(value: readonly unknown[]): readonly unknown[];
export function normalizeZeroUuidSentinels(value: Record<string, unknown>): Record<string, unknown>;
export function normalizeZeroUuidSentinels(value: unknown): unknown;
export function normalizeZeroUuidSentinels(value: unknown): unknown {
  if (value === ZERO_UUID) return undefined;

  if (Array.isArray(value)) {
    let result: unknown[] | undefined;

    for (const [index, item] of value.entries()) {
      const normalizedItem = normalizeZeroUuidSentinels(item);
      if (normalizedItem !== item) {
        result ??= value.slice();
        result[index] = normalizedItem;
      }
    }

    return result ?? value;
  }

  if (value !== null && typeof value === 'object') {
    const source = value as Record<string, unknown>;
    let result: Record<string, unknown> | undefined;

    for (const [key, item] of Object.entries(source)) {
      if (item === ZERO_UUID) {
        result ??= { ...source };
        delete result[key];
        continue;
      }

      const normalizedItem = normalizeZeroUuidSentinels(item);
      if (normalizedItem !== item) {
        result ??= { ...source };
        result[key] = normalizedItem;
      }
    }

    return result ?? value;
  }

  return value;
}
