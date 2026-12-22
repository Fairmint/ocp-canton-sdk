/** Database sentinel used to represent an absent UUID reference. */
export const ZERO_UUID = '00000000-0000-0000-0000-000000000000' as const;

/** The optional references of a type, besides `balance_security_id`, that a source database may fill with the sentinel. */
const OPTIONAL_REFERENCES: ReadonlyMap<string, readonly string[]> = new Map([
  ['TX_STOCK_ISSUANCE', ['stock_plan_id', 'vesting_terms_id']],
  ['TX_EQUITY_COMPENSATION_ISSUANCE', ['stock_plan_id', 'vesting_terms_id']],
  ['TX_PLAN_SECURITY_ISSUANCE', ['stock_plan_id', 'vesting_terms_id']],
  ['TX_WARRANT_ISSUANCE', ['vesting_terms_id']],
  ['TX_STOCK_REISSUANCE', ['split_transaction_id']],
]);

/** The top-level fields of a type in which the all-zero UUID stands for no reference. */
export function optionalReferenceFields(objectType: string): readonly string[] {
  return ['balance_security_id', ...(OPTIONAL_REFERENCES.get(objectType) ?? [])];
}

/**
 * Treat the all-zero UUID a source database writes for an absent optional reference as absence.
 *
 * Only the optional references that sentinel is known to fill are cleared: an issuance's `stock_plan_id` and
 * `vesting_terms_id`, a reissuance's `split_transaction_id`, and the top-level `balance_security_id` of any record.
 * Every other string keeps the value, because the all-zero UUID is a valid OCF string.
 */
export function normalizeZeroUuidReferences(data: Record<string, unknown>): Record<string, unknown> {
  const fields = optionalReferenceFields(typeof data.object_type === 'string' ? data.object_type : '');
  if (!fields.some((field) => data[field] === ZERO_UUID)) return data;
  const result = { ...data };
  for (const field of fields) {
    if (result[field] === ZERO_UUID) delete result[field];
  }
  return result;
}
