import { types as nodeUtilTypes } from 'node:util';

const MAX_JSON_DEPTH = 100;
const MAX_JSON_ARRAY_LENGTH = 100_000;
const MAX_JSON_OWN_PROPERTIES = 100_000;
const MAX_JSON_VISITED_VALUES = 250_000;
const MAX_JSON_PROPERTY_NAME_LENGTH = 512;

export type UnsafeJsonKind =
  | 'accessor'
  | 'array_too_large'
  | 'custom_array_property'
  | 'custom_prototype'
  | 'cycle'
  | 'depth'
  | 'non_data_property'
  | 'non_enumerable_property'
  | 'non_finite_number'
  | 'non_json_value'
  | 'oversized_property_name'
  | 'proxy'
  | 'sparse_array'
  | 'symbol_property'
  | 'too_many_properties'
  | 'too_many_values'
  | 'undefined'
  | 'unstorable_text';

export interface UnsafeJsonIssue {
  readonly kind: UnsafeJsonKind;
  readonly path: string;
  readonly message: string;
  readonly receivedValue: unknown;
}

interface InspectionState {
  readonly ancestors: WeakSet<object>;
  visitedValues: number;
  /**
   * Treat an object property whose value is `undefined` as absent, as `JSON.stringify` does, instead of refusing it.
   * An `undefined` array element is still refused: it has no JSON meaning.
   */
  readonly allowUndefinedProperties?: boolean;
  /**
   * Inspect only this many levels of containers and leave each value below them for a walk of its own. The size limits
   * then do not apply here: they bound the cost of one walk, which grows with the envelope alone.
   */
  readonly envelopeDepth?: number;
}

/** Options of {@link newJsonInspectionState}. */
export interface UnsafeJsonOptions {
  /** See {@link InspectionState.allowUndefinedProperties}. Default `false`. */
  readonly allowUndefinedProperties?: boolean;
  /** See {@link InspectionState.envelopeDepth}. Default: the whole value is inspected. */
  readonly envelopeDepth?: number;
}

/** Start a walk's state with the given options. */
export function newJsonInspectionState(options: UnsafeJsonOptions = {}): InspectionState {
  return {
    ancestors: new WeakSet<object>(),
    visitedValues: 0,
    allowUndefinedProperties: options.allowUndefinedProperties === true,
    envelopeDepth: options.envelopeDepth,
  };
}

/**
 * Copy a JSON-safe value without the object properties whose value is `undefined`, which serialize as absent.
 * Returns the value itself when it holds none.
 */
export function omitUndefinedProperties<T>(value: T): T {
  if (Array.isArray(value)) {
    const items: unknown[] = value;
    const mapped = items.map((item) => omitUndefinedProperties(item));
    return (mapped.some((item, index) => item !== items[index]) ? mapped : value) as T;
  }
  if (value === null || typeof value !== 'object') return value;
  const source = value as Record<string, unknown>;
  let result: Record<string, unknown> | undefined;
  for (const [key, item] of Object.entries(source)) {
    if (item === undefined) {
      result ??= { ...source };
      delete result[key];
      continue;
    }
    const normalized = omitUndefinedProperties(item);
    if (normalized !== item) {
      result ??= { ...source };
      result[key] = normalized;
    }
  }
  return (result ?? value) as T;
}

function issue(kind: UnsafeJsonKind, path: string, message: string, receivedValue: unknown): UnsafeJsonIssue {
  return { kind, path, message, receivedValue };
}

/** Count one more visited value, and say whether it is still within the budget. */
function visitValue(state: InspectionState): boolean {
  state.visitedValues += 1;
  return state.visitedValues <= MAX_JSON_VISITED_VALUES;
}

function tooManyValues(path: string, receivedValue: unknown): UnsafeJsonIssue {
  return issue(
    'too_many_values',
    path,
    `JSON value contains too many nested values: at most ${MAX_JSON_VISITED_VALUES} are allowed`,
    receivedValue
  );
}

const BUDGET_ISSUE_KINDS: ReadonlySet<UnsafeJsonKind> = new Set([
  'array_too_large',
  'depth',
  'oversized_property_name',
  'too_many_properties',
  'too_many_values',
]);

/** Whether an issue says that a value is too large to inspect, not that it is malformed. */
export function isJsonBudgetIssue({ kind }: UnsafeJsonIssue): boolean {
  return BUDGET_ISSUE_KINDS.has(kind);
}

function isObjectLike(value: unknown): value is object {
  return (typeof value === 'object' && value !== null) || typeof value === 'function';
}

function childPath(parent: string, key: string, isArray: boolean): string {
  return isArray ? `${parent}[${key}]` : `${parent}.${key}`;
}

/**
 * Find the first value that cannot cross a strict JSON boundary safely.
 *
 * The walk rejects proxies before reflection and reads data exclusively through
 * property descriptors. Consequently it never executes getters, setters, proxy
 * traps, or custom coercion hooks. Bounds prevent maliciously deep or wide input
 * from turning validation itself into unbounded work.
 */
export function findUnsafeJsonIssue(
  value: unknown,
  source: string,
  state: InspectionState = newJsonInspectionState(),
  depth = 0
): UnsafeJsonIssue | undefined {
  const isEnvelopeOnly = state.envelopeDepth !== undefined;
  if (state.envelopeDepth !== undefined && depth >= state.envelopeDepth) return undefined;
  if (!isEnvelopeOnly && !visitValue(state)) return tooManyValues(source, value);

  if (value === undefined) return issue('undefined', source, 'JSON must not contain undefined', value);
  if (value === null || typeof value === 'boolean') return undefined;
  if (typeof value === 'string') {
    // The ledger refuses a null character, and stores half of a surrogate pair as a question mark.
    return value.includes('\0') || /\p{Surrogate}/u.test(value)
      ? issue('unstorable_text', source, 'Text must not contain a null character or half of a surrogate pair', value)
      : undefined;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value)
      ? undefined
      : issue('non_finite_number', source, 'JSON numbers must be finite', value);
  }
  if (!isObjectLike(value)) {
    return issue(
      'non_json_value',
      source,
      'JSON must contain only null, booleans, numbers, strings, arrays, and objects',
      value
    );
  }
  if (nodeUtilTypes.isProxy(value)) {
    return issue('proxy', source, 'JSON must not contain proxies', value);
  }
  if (typeof value === 'function') {
    return issue('non_json_value', source, 'JSON must not contain functions', value);
  }
  if (depth >= MAX_JSON_DEPTH) {
    return issue('depth', source, `JSON nesting must not exceed ${MAX_JSON_DEPTH} levels`, value);
  }
  if (state.ancestors.has(value)) {
    return issue('cycle', source, 'Cyclic JSON is not supported', value);
  }

  const isArray = Array.isArray(value);
  const prototype = Object.getPrototypeOf(value);
  const validPrototype = isArray ? prototype === Array.prototype : prototype === Object.prototype || prototype === null;
  if (!validPrototype) {
    return issue('custom_prototype', source, 'JSON must use only plain objects and arrays', value);
  }
  if (isArray && value.length > MAX_JSON_ARRAY_LENGTH) {
    if (Object.getOwnPropertyDescriptor(value, '0') === undefined) {
      return issue('sparse_array', `${source}[0]`, 'JSON arrays must be dense', undefined);
    }
    if (!isEnvelopeOnly) {
      return issue('array_too_large', source, `JSON arrays must not exceed ${MAX_JSON_ARRAY_LENGTH} items`, value);
    }
  }

  const ownKeys = Reflect.ownKeys(value);
  const effectiveOwnKeyCount = ownKeys.length - (isArray && ownKeys.includes('length') ? 1 : 0);
  if (!isEnvelopeOnly && effectiveOwnKeyCount > MAX_JSON_OWN_PROPERTIES) {
    return issue(
      'too_many_properties',
      source,
      `JSON containers must not exceed ${MAX_JSON_OWN_PROPERTIES} own properties`,
      value
    );
  }

  state.ancestors.add(value);
  try {
    let expectedArrayIndex = 0;
    for (const key of ownKeys) {
      if (typeof key === 'symbol') {
        return issue('symbol_property', source, 'JSON must not contain symbol properties', value);
      }
      if (isArray && key === 'length') continue;
      if (key.length > MAX_JSON_PROPERTY_NAME_LENGTH) {
        return issue(
          'oversized_property_name',
          source,
          `JSON property names must not exceed ${MAX_JSON_PROPERTY_NAME_LENGTH} characters`,
          value
        );
      }

      const path = childPath(source, key, isArray);
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (descriptor === undefined) {
        return issue('non_data_property', path, 'JSON properties must have stable data descriptors', value);
      }
      if (!('value' in descriptor)) {
        return issue('accessor', path, 'JSON must not contain accessors', value);
      }
      if (!descriptor.enumerable) {
        return issue('non_enumerable_property', path, 'JSON properties must be enumerable', descriptor.value);
      }

      if (isArray) {
        const index = Number(key);
        if (!Number.isSafeInteger(index) || index < 0 || String(index) !== key || index >= value.length) {
          return issue(
            'custom_array_property',
            path,
            'JSON arrays must not contain custom properties',
            descriptor.value
          );
        }
        if (index !== expectedArrayIndex) {
          return issue('sparse_array', `${source}[${expectedArrayIndex}]`, 'JSON arrays must be dense', undefined);
        }
        expectedArrayIndex += 1;
      }

      if (!isArray && descriptor.value === undefined && state.allowUndefinedProperties === true) {
        // A skipped property still counts toward the budget, or an object of undefined properties referenced many times
        // would cost unbounded work.
        if (!isEnvelopeOnly && !visitValue(state)) return tooManyValues(path, value);
        continue;
      }
      const nested = findUnsafeJsonIssue(descriptor.value, path, state, depth + 1);
      if (nested !== undefined) return nested;
    }

    if (isArray && expectedArrayIndex !== value.length) {
      return issue('sparse_array', `${source}[${expectedArrayIndex}]`, 'JSON arrays must be dense', undefined);
    }
    return undefined;
  } finally {
    state.ancestors.delete(value);
  }
}
