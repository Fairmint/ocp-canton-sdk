/** Return `value`, or throw if it is `null` or `undefined`. For invariants TypeScript cannot carry, e.g. indexed access. */
export function requireDefined<T>(value: T | null | undefined, context: string): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${context} to be defined`);
  }

  return value;
}

export function requireFirst<T>(values: readonly T[], context: string): T {
  return requireDefined(values[0], context);
}
