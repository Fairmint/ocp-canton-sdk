/**
 * The `type` an OCF conversion right has when its producer leaves it out.
 *
 * OCF makes a conversion right's `type` an optional const: only `conversion_mechanism` is required. The schema's
 * `oneOf` over the three rights then admits an untyped right only when its mechanism belongs to exactly one of them.
 * The writers infer the type the same way and the readers always emit it, so comparison treats the two forms as equal.
 *
 * @module conversionRightType
 */

/** The `type` discriminators of the three OCF conversion rights. */
export type ConversionRightTypeName =
  'STOCK_CLASS_CONVERSION_RIGHT' | 'WARRANT_CONVERSION_RIGHT' | 'CONVERTIBLE_CONVERSION_RIGHT';

/** The mechanisms only one right may use. Custom, percent of capitalization and fixed amount are shared, so absent. */
const CONVERSION_RIGHT_TYPE_BY_MECHANISM: ReadonlyMap<unknown, ConversionRightTypeName> = new Map([
  ['RATIO_CONVERSION', 'STOCK_CLASS_CONVERSION_RIGHT'],
  ['VALUATION_BASED_CONVERSION', 'WARRANT_CONVERSION_RIGHT'],
  ['PPS_BASED_CONVERSION', 'WARRANT_CONVERSION_RIGHT'],
  ['SAFE_CONVERSION', 'CONVERTIBLE_CONVERSION_RIGHT'],
  ['CONVERTIBLE_NOTE_CONVERSION', 'CONVERTIBLE_CONVERSION_RIGHT'],
]);

/** The type an untyped right takes from its mechanism, or `undefined` when several rights share the mechanism. */
export function impliedConversionRightType(
  right: Readonly<Record<string, unknown>>
): ConversionRightTypeName | undefined {
  const mechanism = right.conversion_mechanism;
  if (mechanism === null || typeof mechanism !== 'object') return undefined;
  return CONVERSION_RIGHT_TYPE_BY_MECHANISM.get((mechanism as { type?: unknown }).type);
}

/** The right's own type, or the one its mechanism implies when it has none. */
export function resolveConversionRightType(right: Readonly<Record<string, unknown>>): unknown {
  return right.type === undefined ? impliedConversionRightType(right) : right.type;
}

/** Whether exactly one of two conversion rights omits `type` and the other has the type that omission implies. */
export function isImpliedConversionRightTypePair(
  rightA: Readonly<Record<string, unknown>>,
  rightB: Readonly<Record<string, unknown>>
): boolean {
  if ((rightA.type === undefined) === (rightB.type === undefined)) return false;
  const [untyped, typed] = rightA.type === undefined ? [rightA, rightB] : [rightB, rightA];
  return impliedConversionRightType(untyped) === typed.type;
}
