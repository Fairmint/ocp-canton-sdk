/** Grouping and graph helpers. All of them are iterative, because a book can be long in any direction. */

import { stronglyConnectedGroups } from '../../utils/graph';

/** Orders texts by code unit, which for `YYYY-MM-DD` dates is date order. */
export function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function pushTo<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const values = map.get(key);
  if (values === undefined) map.set(key, [value]);
  else values.push(value);
}

/** Groups values by key, in the order given. Values without a key are left out. */
export function groupBy<T>(values: Iterable<T>, keyOf: (value: T) => string | undefined): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const value of values) {
    const key = keyOf(value);
    if (key !== undefined) pushTo(groups, key, value);
  }
  return groups;
}

/** The first values, without reading the rest. */
export function take<T>(values: Iterable<T>, count: number): T[] {
  const taken: T[] = [];
  for (const value of values) {
    if (taken.length === count) break;
    taken.push(value);
  }
  return taken;
}

/** How many values at the start of a list match, when no value after the first other one does. */
export function countPrefix<T>(values: readonly T[], matches: (value: T) => boolean): number {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    const value = values[middle];
    if (value !== undefined && matches(value)) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** Sets that only ever merge. Every value starts in a set of its own. */
export class DisjointSets<T> {
  private readonly parents = new Map<T, T>();

  /** The value that stands for the whole set. */
  find(value: T): T {
    let root = value;
    for (let next = this.parents.get(root); next !== undefined; next = this.parents.get(root)) root = next;
    let current = value;
    while (current !== root) {
      const next = this.parents.get(current) ?? root;
      this.parents.set(current, root);
      current = next;
    }
    return root;
  }

  merge(a: T, b: T): void {
    const [rootA, rootB] = [this.find(a), this.find(b)];
    if (rootA !== rootB) this.parents.set(rootB, rootA);
  }
}

/** The groups of several nodes that lead to each other. */
export function findCycles(successors: ReadonlyMap<string, readonly string[]>): string[][] {
  return stronglyConnectedGroups(successors).filter((group) => group.length > 1);
}
