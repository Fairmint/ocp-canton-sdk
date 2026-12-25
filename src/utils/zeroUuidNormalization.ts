import { isRecord } from './typeConversions';

/** Database sentinel used to represent an absent UUID reference. */
export const ZERO_UUID = '00000000-0000-0000-0000-000000000000' as const;

/** The optional references of a type, besides `balance_security_id`, that a source database may fill with the sentinel. */
const OPTIONAL_REFERENCES: ReadonlyMap<string, readonly string[]> = new Map([
  ['TX_STOCK_ISSUANCE', ['stock_plan_id', 'vesting_terms_id']],
  ['TX_EQUITY_COMPENSATION_ISSUANCE', ['stock_class_id', 'stock_plan_id', 'vesting_terms_id']],
  ['TX_PLAN_SECURITY_ISSUANCE', ['stock_class_id', 'stock_plan_id', 'vesting_terms_id']],
  ['TX_WARRANT_ISSUANCE', ['vesting_terms_id']],
  ['TX_STOCK_REISSUANCE', ['split_transaction_id']],
]);

/** The fields that are optional references in some type. An empty one names nothing, so the writers leave it out. */
export const OPTIONAL_REFERENCE_FIELDS: ReadonlySet<string> = new Set([
  'balance_security_id',
  'converts_to_stock_class_id',
  ...[...OPTIONAL_REFERENCES.values()].flat(),
]);

/**
 * The top-level fields of a type in which the all-zero UUID stands for no reference. The target classes of conversion
 * rights are optional too, but nested: {@link normalizeZeroUuidReferences} clears them as well.
 */
export function optionalReferenceFields(objectType: string): readonly string[] {
  return ['balance_security_id', ...(OPTIONAL_REFERENCES.get(objectType) ?? [])];
}

function clearPlaceholders(data: Record<string, unknown>, fields: readonly string[]): Record<string, unknown> {
  if (!fields.some((field) => data[field] === ZERO_UUID)) return data;
  const result = { ...data };
  for (const field of fields) {
    if (result[field] === ZERO_UUID) delete result[field];
  }
  return result;
}

const clearRightTarget = (right: unknown): unknown =>
  isRecord(right) ? clearPlaceholders(right, ['converts_to_stock_class_id']) : right;

const clearTriggerTarget = (trigger: unknown): unknown =>
  isRecord(trigger) && isRecord(trigger.conversion_right)
    ? { ...trigger, conversion_right: clearRightTarget(trigger.conversion_right) }
    : trigger;

/** The lists that hold conversion rights, each with how to clear the target class in one of its items. */
const CONVERSION_RIGHT_LISTS: ReadonlyArray<[field: string, clearTarget: (item: unknown) => unknown]> = [
  ['conversion_rights', clearRightTarget],
  ['conversion_triggers', clearTriggerTarget],
  ['exercise_triggers', clearTriggerTarget],
];

/**
 * Treat the all-zero UUID a source database writes for an absent optional reference as absence.
 *
 * It is cleared from every optional reference of OCF: the top-level `optionalReferenceFields` of the type, and the
 * `converts_to_stock_class_id` of the conversion rights of stock classes, convertibles and warrants. Every other string
 * keeps the value, because the all-zero UUID is a valid OCF string.
 */
export function normalizeZeroUuidReferences(data: Record<string, unknown>): Record<string, unknown> {
  const objectType = typeof data.object_type === 'string' ? data.object_type : '';
  let result = clearPlaceholders(data, optionalReferenceFields(objectType));
  for (const [field, clearTarget] of CONVERSION_RIGHT_LISTS) {
    const items = result[field];
    if (Array.isArray(items)) result = { ...result, [field]: items.map(clearTarget) };
  }
  return result;
}
