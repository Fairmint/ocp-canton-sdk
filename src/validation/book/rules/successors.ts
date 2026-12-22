import type { Book, SuccessorClaim } from '../book';
import { resultsMayChangeFamily } from '../events';
import { nameSome, type Reporter } from '../report';

/** The graph from each security to the ones created from it: every security is created once, and never from itself. */
export function checkSuccessors(book: Book, report: Reporter): void {
  for (const { record, sourceIds, balanceId, resultIds } of book.events) {
    const own = [...new Set([...(balanceId === undefined ? [] : [balanceId]), ...resultIds])].filter((id) =>
      sourceIds.includes(id)
    );
    if (own.length > 0) {
      report.add('successor_is_source', {
        record,
        message: `${record.subject} names its own source ${nameSome(own)} as its output`,
        securityIds: own,
      });
    }
    if (balanceId !== undefined && resultIds.includes(balanceId)) {
      report.add('balance_also_result', {
        record,
        message: `${record.subject} names ${balanceId} both as its balance and as a result`,
        securityIds: [balanceId],
      });
    }
  }

  for (const [securityId, claims] of book.claims) {
    if (claims.length < 2) continue;
    const shared = isSharedOutput(claims, book);
    report.add(shared ? 'successor_shared' : 'successor_claimed_twice', {
      subject: `SECURITY:${securityId}`,
      message: `${claims.length} events ${shared ? 'result in the same security' : 'each claim to create'} ${securityId}: ${nameSome(claims.map(({ event }) => event.record.subject))}`,
      recordIds: claims.map(({ event }) => event.record.id),
      securityIds: [securityId],
      details: { roles: claims.map(({ role }) => role) },
    });
  }

  for (const cycle of findCycles(book)) {
    report.add('successor_cycle', {
      subject: `SECURITY:${[...cycle].sort()[0] ?? ''}`,
      message: `${cycle.length} securities are each created from the other: ${nameSome(cycle)}`,
      securityIds: cycle,
    });
  }
}

/**
 * One certificate can truthfully settle several conversions, exercises or releases, as when an investor's notes convert
 * together. Anything else creates its outputs alone.
 */
function isSharedOutput(claims: readonly SuccessorClaim[], book: Book): boolean {
  const occasions = new Set<string>();
  for (const { event, role } of claims) {
    const holder = book.securities.get(event.sourceIds[0] ?? '')?.stakeholderId;
    const { date } = event.record;
    if (role !== 'result' || !resultsMayChangeFamily(event.action) || holder === undefined || date === undefined) {
      return false;
    }
    occasions.add(JSON.stringify([holder, date]));
  }
  return occasions.size === 1;
}

/** The groups of securities that are created from each other: Tarjan's components, with an explicit stack. */
function findCycles(book: Book): string[][] {
  const successors = new Map<string, string[]>();
  for (const [securityId, claims] of book.claims) {
    for (const { event } of claims) {
      for (const sourceId of event.sourceIds) {
        const known = successors.get(sourceId);
        if (known === undefined) successors.set(sourceId, [securityId]);
        else known.push(securityId);
      }
    }
  }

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
