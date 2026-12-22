/**
 * Groups the nodes of a graph that lead to each other, each group after the groups it leads to; a node that is on no
 * circle is a group of its own. A node that leads nowhere need not be a key.
 *
 * Tarjan's algorithm with an explicit stack, because a cap table can be long in any direction.
 */
export function stronglyConnectedGroups<T>(successors: ReadonlyMap<T, readonly T[]>): T[][] {
  const groups: T[][] = [];
  const order = new Map<T, number>();
  const lowest = new Map<T, number>();
  const open: T[] = [];
  const isOpen = new Set<T>();
  const lower = (node: T, value: number): void => {
    lowest.set(node, Math.min(lowest.get(node) ?? value, value));
  };
  const enter = (node: T): { node: T; next: number } => {
    lowest.set(node, order.size);
    order.set(node, order.size);
    open.push(node);
    isOpen.add(node);
    return { node, next: 0 };
  };

  for (const root of successors.keys()) {
    if (order.has(root)) continue;
    const path = [enter(root)];
    for (let frame = path[0]; frame !== undefined; frame = path[path.length - 1]) {
      const child = successors.get(frame.node)?.[frame.next];
      if (child !== undefined) {
        frame.next += 1;
        const seenAt = order.get(child);
        if (seenAt === undefined) path.push(enter(child));
        else if (isOpen.has(child)) lower(frame.node, seenAt);
        continue;
      }
      path.pop();
      const low = lowest.get(frame.node) ?? 0;
      const parent = path[path.length - 1];
      if (parent !== undefined) lower(parent.node, low);
      if (low !== order.get(frame.node)) continue;
      const group = open.splice(open.lastIndexOf(frame.node));
      for (const node of group) isOpen.delete(node);
      groups.push(group);
    }
  }
  return groups;
}
