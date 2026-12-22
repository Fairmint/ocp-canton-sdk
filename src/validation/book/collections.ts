/** Grouping and graph helpers. All of them are iterative, because a book can be long in any direction. */

/** Orders texts by code unit, which for `YYYY-MM-DD` dates is date order. */
export function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function pushTo<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const values = map.get(key);
  if (values === undefined) map.set(key, [value]);
  else values.push(value);
}

/** Groups values by key, in input order. Values without a key are left out. */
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

/** The groups of several nodes that lead to each other: Tarjan's components, with an explicit stack. */
export function findCycles(successors: ReadonlyMap<string, readonly string[]>): string[][] {
  const cycles: string[][] = [];
  const order = new Map<string, number>();
  const lowest = new Map<string, number>();
  const open: string[] = [];
  const isOpen = new Set<string>();
  const lower = (id: string, value: number): void => {
    lowest.set(id, Math.min(lowest.get(id) ?? value, value));
  };
  const enter = (id: string): { id: string; next: number } => {
    lowest.set(id, order.size);
    order.set(id, order.size);
    open.push(id);
    isOpen.add(id);
    return { id, next: 0 };
  };

  for (const root of successors.keys()) {
    if (order.has(root)) continue;
    const path = [enter(root)];
    for (let frame = path[0]; frame !== undefined; frame = path[path.length - 1]) {
      const child = successors.get(frame.id)?.[frame.next];
      if (child !== undefined) {
        frame.next += 1;
        const seenAt = order.get(child);
        if (seenAt === undefined) path.push(enter(child));
        else if (isOpen.has(child)) lower(frame.id, seenAt);
        continue;
      }
      path.pop();
      const low = lowest.get(frame.id) ?? 0;
      const parent = path[path.length - 1];
      if (parent !== undefined) lower(parent.id, low);
      if (low !== order.get(frame.id)) continue;
      const component = open.splice(open.lastIndexOf(frame.id));
      for (const id of component) isOpen.delete(id);
      if (component.length > 1) cycles.push(component);
    }
  }
  return cycles;
}
