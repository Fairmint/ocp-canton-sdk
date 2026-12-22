import type { VestingCondition } from '../../../types/native';

export interface VestingGraphIssue {
  readonly fieldPath: string;
  readonly message: string;
  readonly expectedType: string;
  readonly receivedValue: string;
  readonly context: Readonly<Record<string, string | number>>;
}

/** One reference between conditions, followed from the condition that must be met first to the one that waits on it. */
interface VestingGraphEdge {
  readonly targetId: string;
  readonly fieldPath: string;
  /** The condition whose field holds the reference, and the id that field names. */
  readonly referencingId: string;
  readonly referencedId: string;
}

/**
 * Find every integrity error in an otherwise shape-valid vesting graph, in a stable order: repeated IDs, then broken
 * references by condition, then the edges that close a cycle.
 *
 * OCF models `next_condition_ids` as directed graph edges and requires condition IDs to identify nodes within the
 * containing VestingTerms object. The rules are the ones the v34 contract enforces: unique IDs, references to
 * conditions that exist, no relative trigger on itself, and no cycle once each relative trigger is an edge from its
 * target. The OCF explainer adds that a relative target "has already been met", but neither the schema nor the contract
 * says so, and a schedule may run from a condition on another branch, so such a target is accepted.
 */
export function findVestingGraphIssues(conditions: readonly VestingCondition[]): VestingGraphIssue[] {
  const issues: VestingGraphIssue[] = [];
  const firstIndexById = new Map<string, number>();

  for (const [index, condition] of conditions.entries()) {
    const firstIndex = firstIndexById.get(condition.id);
    if (firstIndex === undefined) {
      firstIndexById.set(condition.id, index);
      continue;
    }
    issues.push({
      fieldPath: `vestingTerms.vesting_conditions[${index}].id`,
      message: 'Vesting condition IDs must be unique within vesting terms',
      expectedType: 'unique vesting condition ID',
      receivedValue: condition.id,
      context: { firstIndex },
    });
  }

  const edgesBySource = new Map<string, VestingGraphEdge[]>([...firstIndexById.keys()].map((id) => [id, []]));

  for (const [conditionIndex, condition] of conditions.entries()) {
    const conditionPath = `vestingTerms.vesting_conditions[${conditionIndex}]`;
    for (const [nextIndex, nextConditionId] of condition.next_condition_ids.entries()) {
      const fieldPath = `${conditionPath}.next_condition_ids[${nextIndex}]`;
      if (!firstIndexById.has(nextConditionId)) {
        issues.push({
          fieldPath,
          message: 'next_condition_ids must reference a condition in the same vesting terms',
          expectedType: 'existing vesting condition ID',
          receivedValue: nextConditionId,
          context: { conditionId: condition.id },
        });
        continue;
      }
      edgesBySource.get(condition.id)?.push({
        targetId: nextConditionId,
        fieldPath,
        referencingId: condition.id,
        referencedId: nextConditionId,
      });
    }

    if (condition.trigger.type !== 'VESTING_SCHEDULE_RELATIVE') continue;
    const targetConditionId = condition.trigger.relative_to_condition_id;
    const fieldPath = `${conditionPath}.trigger.relative_to_condition_id`;
    if (targetConditionId === condition.id) {
      issues.push({
        fieldPath,
        message: 'relative_to_condition_id must reference a different condition in the same vesting terms',
        expectedType: 'existing vesting condition ID different from the current condition',
        receivedValue: targetConditionId,
        context: { conditionId: condition.id, targetConditionId, referenceRelation: 'self' },
      });
      continue;
    }
    if (!firstIndexById.has(targetConditionId)) {
      issues.push({
        fieldPath,
        message: 'relative_to_condition_id must reference a condition in the same vesting terms',
        expectedType: 'existing vesting condition ID',
        receivedValue: targetConditionId,
        context: { conditionId: condition.id, targetConditionId, referenceRelation: 'dangling' },
      });
      continue;
    }
    edgesBySource.get(targetConditionId)?.push({
      targetId: condition.id,
      fieldPath,
      referencingId: condition.id,
      referencedId: targetConditionId,
    });
  }

  // Iterative depth-first traversal avoids recursive stack growth for large but
  // otherwise JSON-safe condition arrays. A gray-to-gray edge is a cycle.
  const state = new Map<string, 'visiting' | 'visited'>();
  for (const rootId of edgesBySource.keys()) {
    if (state.has(rootId)) continue;
    state.set(rootId, 'visiting');
    const stack = [{ conditionId: rootId, edges: (edgesBySource.get(rootId) ?? []).values() }];

    while (stack.length > 0) {
      const frame = stack[stack.length - 1];
      if (frame === undefined) break;
      const next = frame.edges.next();
      if (next.done === true) {
        state.set(frame.conditionId, 'visited');
        stack.pop();
        continue;
      }

      const edge = next.value;
      const targetState = state.get(edge.targetId);
      if (targetState === 'visiting') {
        issues.push({
          fieldPath: edge.fieldPath,
          message: 'Vesting condition graph must be acyclic',
          expectedType: 'edge to a condition outside the active traversal path',
          receivedValue: edge.referencedId,
          context: { conditionId: edge.referencingId, targetConditionId: edge.referencedId },
        });
      } else if (targetState === undefined) {
        state.set(edge.targetId, 'visiting');
        stack.push({ conditionId: edge.targetId, edges: (edgesBySource.get(edge.targetId) ?? []).values() });
      }
    }
  }

  return issues;
}

/** The first of {@link findVestingGraphIssues}, for a reader or writer that stops at one error. */
export function findVestingGraphIssue(conditions: readonly VestingCondition[]): VestingGraphIssue | undefined {
  return findVestingGraphIssues(conditions)[0];
}
