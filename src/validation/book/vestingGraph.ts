import type { OcfBookRuleId } from './catalogue';
import { findCycles, pushTo } from './collections';
import { parseDate } from './dates';
import { objectOf, objectsOf, textOf, textsOf, unitsOf, type BookRecord } from './records';
import { formatUnits, scaleUnits, type Units } from './units';

/** One vesting condition as its terms state it. */
export interface VestingNode {
  readonly id: string;
  readonly trigger: string | undefined;
  /** The conditions that may follow, without the ones the terms do not have. */
  readonly next: readonly string[];
  readonly relativeTo: string | undefined;
  /** The day of a trigger that states one. */
  readonly on: string | undefined;
  /** The period after another condition of a trigger that counts from one. */
  readonly period: Readonly<Record<string, unknown>> | undefined;
}

export interface VestingGraphIssue {
  readonly rule: OcfBookRuleId;
  readonly conditionId: string;
  readonly message: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

/** What one path through the terms vests. Only one path is ever taken, so branches are never added up. */
export interface PathTotal {
  /** As a part of the whole security. */
  readonly portion: number;
  /** In shares, from the conditions that state a fixed number. */
  readonly quantity: Units;
}

/** The conditions of one VestingTerms object as a graph, and everything that is wrong with it. */
export interface VestingGraph {
  readonly nodes: ReadonlyMap<string, VestingNode>;
  /** The first condition that starts the vesting, if there is one. */
  readonly start: VestingNode | undefined;
  readonly issues: readonly VestingGraphIssue[];
  /**
   * The largest portion and the largest quantity of any path, which need not be the same path. `undefined` when the graph
   * has no usable paths.
   */
  readonly best: PathTotal | undefined;
  /** The different totals of the paths from start to end, or `undefined` when there are none or too many to follow. */
  readonly totals: readonly PathTotal[] | undefined;
  readonly hasPredecessor: (conditionId: string) => boolean;
  /** Whether a path leads from one condition to another. In a very large graph also `true` when that takes too long to tell. */
  readonly leadsTo: (from: string, to: string) => boolean;
  /** Conditions in an order in which each comes after all that lead to it. One in or behind a circle has no place. */
  readonly order: ReadonlyMap<string, number>;
}

/** What a condition vests over all its occurrences. */
interface Vests {
  readonly portion: number;
  readonly ofRemainder: boolean;
  readonly quantity: Units;
  readonly occurrences: number;
}

/** Below this, a difference from the whole is the rounding of a decimal portion such as 0.020833 or 2.0833%. */
export const PORTION_TOLERANCE = 1e-4;

/**
 * Reads the conditions of a VestingTerms object.
 *
 * It finds an error in the same graphs as `findVestingGraphIssues`, which the readers and writers use, but is separate
 * from it: it reads data that breaks the schema, names each circle once whatever the order of the conditions, so that an
 * acknowledgement stays valid, and keeps the graph for the rules on vesting records.
 */
export function readVestingGraph({ data }: BookRecord): VestingGraph {
  const issues: VestingGraphIssue[] = [];
  const nodes = new Map<string, VestingNode>();
  const vests = new Map<string, Vests>();
  const duplicates = new Set<string>();
  let usable = true;

  const conditions = objectsOf(data, 'vesting_conditions').flatMap((condition) => {
    const id = textOf(condition, 'id');
    return id === undefined ? [] : [{ id, condition }];
  });
  const ids = new Set(conditions.map(({ id }) => id));

  for (const { id, condition } of conditions) {
    if (nodes.has(id)) {
      duplicates.add(id);
      continue;
    }
    const trigger = objectOf(condition, 'trigger') ?? {};
    const type = textOf(trigger, 'type');
    const relativeTo = type === 'VESTING_SCHEDULE_RELATIVE' ? textOf(trigger, 'relative_to_condition_id') : undefined;
    const listed = textsOf(condition, 'next_condition_ids');
    const missing = [...listed, ...(relativeTo === undefined ? [] : [relativeTo])].filter((other) => !ids.has(other));
    if (missing.length > 0) {
      usable = false;
      issues.push({
        rule: 'missing_vesting_condition',
        conditionId: id,
        message: `names the condition ${missing.join(', ')}, which the terms do not have`,
        details: { missing },
      });
    }
    nodes.set(id, {
      id,
      trigger: type,
      next: listed.filter((other) => ids.has(other)),
      relativeTo,
      on: type === 'VESTING_SCHEDULE_ABSOLUTE' ? parseDate(trigger.date) : undefined,
      period: relativeTo === undefined ? undefined : objectOf(trigger, 'period'),
    });

    const isRepeated = type === 'VESTING_SCHEDULE_RELATIVE';
    const amount = readAmount(condition, isRepeated ? objectOf(trigger, 'period')?.occurrences : 1);
    if (typeof amount === 'string') {
      usable = false;
      issues.push({ rule: 'vesting_amount_invalid', conditionId: id, message: amount });
    } else if (amount === undefined) {
      usable = false;
    } else {
      vests.set(id, amount);
    }
  }
  for (const id of duplicates) {
    usable = false;
    issues.push({
      rule: 'duplicate_vesting_condition',
      conditionId: id,
      message: 'is the id of several conditions; only the first is followed',
    });
  }

  const predecessors = new Map<string, string[]>();
  for (const { id, next } of nodes.values()) for (const other of next) pushTo(predecessors, other, id);
  const leadsTo = reachability(nodes);

  const inCycle = new Set<string>();
  const cycles = findCycles(dependencies(nodes));
  for (const { id, next, relativeTo } of nodes.values()) if (next.includes(id) || relativeTo === id) cycles.push([id]);
  for (const cycle of cycles) {
    const isKnown = cycle.length === 1 && inCycle.has(cycle[0] ?? '');
    for (const id of cycle) inCycle.add(id);
    if (isKnown) continue;
    issues.push({
      rule: 'vesting_graph_cycle',
      conditionId: [...cycle].sort()[0] ?? '',
      message: cycle.length === 1 ? 'follows itself' : `is one of ${cycle.length} conditions that wait for each other`,
      details: { conditionIds: cycle },
    });
  }

  for (const { id, relativeTo } of nodes.values()) {
    if (relativeTo === undefined || !nodes.has(relativeTo) || inCycle.has(id)) continue;
    if (!predecessors.has(id)) {
      issues.push({
        rule: 'vesting_condition_unreachable',
        conditionId: id,
        message: 'follows no other condition, although it only triggers after one',
        details: { relativeTo },
      });
    } else if (!(predecessors.get(id) ?? []).includes(relativeTo) && !leadsTo(relativeTo, id)) {
      issues.push({
        rule: 'vesting_relative_to_non_ancestor',
        conditionId: id,
        message: `counts from ${relativeTo}, which need not have been met before it`,
        details: { relativeTo },
      });
    }
  }

  for (const { id, condition } of conditions) {
    const { cliff_installment: cliff, occurrences } = objectOf(objectOf(condition, 'trigger') ?? {}, 'period') ?? {};
    if (typeof cliff !== 'number' || typeof occurrences !== 'number' || cliff <= occurrences) continue;
    issues.push({
      rule: 'vesting_cliff_never_reached',
      conditionId: id,
      message: `has its cliff at installment ${cliff}, but only ${occurrences} of them`,
      details: { cliff, occurrences },
    });
  }

  const starts = [...nodes.values()].filter(({ trigger }) => trigger === 'VESTING_START_DATE');
  if (starts.length > 1) {
    issues.push({
      rule: 'several_vesting_start_conditions',
      conditionId: starts[1]?.id ?? '',
      message: `is one of ${starts.length} conditions that start the vesting`,
      details: { conditionIds: starts.map(({ id }) => id) },
    });
  }

  const order = topologicalOrder(nodes, predecessors);
  return {
    nodes,
    start: starts[0],
    issues,
    best: usable && inCycle.size === 0 ? bestPath(order, nodes, vests) : undefined,
    totals: usable && inCycle.size === 0 ? pathTotals(order, nodes, vests) : undefined,
    hasPredecessor: (conditionId) => predecessors.has(conditionId),
    leadsTo,
    order: new Map(order.map((id, index) => [id, index])),
  };
}

/** What a condition vests, or what is wrong with it. `undefined` when a field cannot be read. */
function readAmount(condition: Readonly<Record<string, unknown>>, times: unknown): Vests | string | undefined {
  const occurrences = typeof times === 'number' && Number.isSafeInteger(times) && times >= 1 ? times : undefined;
  const portion = objectOf(condition, 'portion');
  if (portion === undefined) {
    const quantity = unitsOf(condition, 'quantity');
    if (quantity === undefined) return undefined;
    return occurrences === undefined ? undefined : { portion: 0, ofRemainder: false, quantity, occurrences };
  }
  const [numerator, denominator] = [unitsOf(portion, 'numerator'), unitsOf(portion, 'denominator')];
  if (numerator === undefined || denominator === undefined) return undefined;
  if (denominator === 0n) return `vests an undefined portion: ${formatUnits(numerator)}/0`;
  if (occurrences === undefined) return undefined;
  return {
    portion: Number(numerator) / Number(denominator),
    ofRemainder: portion.remainder === true,
    quantity: 0n,
    occurrences,
  };
}

/** Each condition with those that have to wait for it: the ones it leads to, and the ones that count from it. */
function dependencies(nodes: ReadonlyMap<string, VestingNode>): Map<string, string[]> {
  const waiting = new Map<string, string[]>();
  for (const { id, next, relativeTo } of nodes.values()) {
    for (const other of next) pushTo(waiting, id, other);
    if (relativeTo !== undefined && nodes.has(relativeTo)) pushTo(waiting, relativeTo, id);
  }
  return waiting;
}

/**
 * How many steps the searches of one graph may take together. Each search keeps what it reached, so without a limit the
 * time and memory for conditions that all count from different ones grow with the square of their number.
 */
const MAX_SEARCH_STEPS = 1_000_000;

function reachability(nodes: ReadonlyMap<string, VestingNode>): VestingGraph['leadsTo'] {
  const searches = new Map<string, { reached: Set<string>; pending: string[] }>();
  let steps = 0;
  return (from, to) => {
    if (nodes.get(from)?.next.includes(to) === true) return true;
    const search = searches.get(from) ?? { reached: new Set(), pending: [from] };
    searches.set(from, search);
    const { reached, pending } = search;
    // Goes on where the last question about `from` stopped, and no further than this one needs.
    while (!reached.has(to)) {
      if (pending.length > 0 && steps >= MAX_SEARCH_STEPS) return true;
      const id = pending.pop();
      if (id === undefined) return false;
      const next = nodes.get(id)?.next ?? [];
      steps += 1 + next.length;
      for (const other of next) {
        if (reached.has(other)) continue;
        reached.add(other);
        pending.push(other);
      }
    }
    return true;
  };
}

function topologicalOrder(
  nodes: ReadonlyMap<string, VestingNode>,
  predecessors: ReadonlyMap<string, readonly string[]>
): string[] {
  const waitingFor = new Map([...nodes.keys()].map((id) => [id, predecessors.get(id)?.length ?? 0]));
  const order = [...nodes.keys()].filter((id) => waitingFor.get(id) === 0);
  // The list grows while it is read.
  for (const id of order) {
    for (const other of nodes.get(id)?.next ?? []) {
      const left = (waitingFor.get(other) ?? 0) - 1;
      waitingFor.set(other, left);
      if (left === 0) order.push(other);
    }
  }
  return order;
}

/** What a condition leaves vested grows with what was vested before it. */
function bestPath(
  order: readonly string[],
  nodes: ReadonlyMap<string, VestingNode>,
  vests: ReadonlyMap<string, Vests>
): PathTotal {
  const before = new Map<string, PathTotal>();
  let best: PathTotal = { portion: 0, quantity: 0n };
  for (const id of order) {
    const { portion, ofRemainder, quantity, occurrences } = vests.get(id) ?? NOTHING;
    const vested = before.get(id) ?? { portion: 0, quantity: 0n };
    const after = {
      portion: ofRemainder
        ? 1 - Math.max(0, 1 - vested.portion) * Math.max(0, 1 - portion) ** occurrences
        : vested.portion + portion * occurrences,
      quantity: vested.quantity + quantity * BigInt(occurrences),
    };
    after.portion = Math.max(after.portion, vested.portion);
    best = highest(best, after);
    for (const other of nodes.get(id)?.next ?? []) {
      before.set(other, highest(before.get(other) ?? after, after));
    }
  }
  return best;
}

const NOTHING: Vests = { portion: 0, ofRemainder: false, quantity: 0n, occurrences: 1 };

function highest(a: PathTotal, b: PathTotal): PathTotal {
  return { portion: Math.max(a.portion, b.portion), quantity: a.quantity > b.quantity ? a.quantity : b.quantity };
}

/** Branches that vest different amounts can double the totals each time they meet. */
const MAX_TOTALS = 64;

function pathTotals(
  order: readonly string[],
  nodes: ReadonlyMap<string, VestingNode>,
  vests: ReadonlyMap<string, Vests>
): PathTotal[] | undefined {
  const before = new Map<string, Map<string, PathTotal>>();
  const totals = new Map<string, PathTotal>();
  for (const id of order) {
    const next = nodes.get(id)?.next ?? [];
    const reached = next.length === 0 ? [totals] : next.map((other) => entryOf(before, other));
    for (const vested of before.get(id)?.values() ?? [{ portion: 0, quantity: 0n }]) {
      const after = vestedAfter(vested, vests.get(id) ?? NOTHING);
      const key = `${after.portion.toFixed(9)}/${after.quantity}`;
      for (const others of reached) {
        others.set(key, after);
        if (others.size > MAX_TOTALS) return undefined;
      }
    }
    before.delete(id);
  }
  return [...totals.values()];
}

function entryOf<K, V>(maps: Map<string, Map<K, V>>, key: string): Map<K, V> {
  const known = maps.get(key) ?? new Map<K, V>();
  maps.set(key, known);
  return known;
}

const PRECISION = 1e15;

function vestedAfter(vested: PathTotal, { portion, ofRemainder, quantity, occurrences }: Vests): PathTotal {
  if (!ofRemainder) {
    return {
      portion: vested.portion + portion * occurrences,
      quantity: vested.quantity + quantity * BigInt(occurrences),
    };
  }
  if (vested.portion >= 1) return vested;
  // Of N shares, N · (1 - portion) - quantity had not vested, and this part of them still has not.
  const left = Math.max(0, 1 - portion) ** occurrences;
  return {
    portion: 1 - (1 - vested.portion) * left,
    // Numbers too large to divide leave a portion that is none, which the rules do not compare.
    quantity: Number.isNaN(left)
      ? 0n
      : scaleUnits(vested.quantity, BigInt(Math.round(left * PRECISION)), BigInt(PRECISION)),
  };
}
