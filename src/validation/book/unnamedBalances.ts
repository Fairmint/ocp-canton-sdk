import type { SuccessorClaim } from './book';
import { pushTo } from './collections';
import { leavesRest, type SecurityStep, type SecurityTimeline } from './timeline';
import { formatUnits, type Units } from './units';

/** The issuances that may hold what stayed in one security. */
export interface UnnamedBalances {
  /** In the order of the steps that they may be the balances of. */
  readonly balances: readonly SecurityTimeline[];
  /**
   * The day from which the last of them stands for the security, because nothing is recorded on the security after that.
   * `undefined` when it is still used, which says that its rest stayed in it.
   */
  readonly replacedOn: string | undefined;
}

export interface UnnamedBalanceIndex {
  readonly of: ReadonlyMap<SecurityTimeline, UnnamedBalances>;
  readonly afterStep: ReadonlyMap<SecurityStep, SecurityTimeline>;
  /** By the `security_id` of the balance. */
  readonly sourceOf: ReadonlyMap<string, SecurityTimeline>;
}

const keyOf = ({ family, stakeholderId, classId }: SecurityTimeline, date: string, units: Units): string =>
  JSON.stringify([family, stakeholderId ?? null, classId ?? null, date, formatUnits(units)]);

/**
 * Finds the issuances that no event claims and that look like what a partial event left: of the same holder, class and
 * day, and with the same quantity. Nothing tells whether such an issuance is the balance or another security, so its
 * shares and those that stayed in the source are only counted once. Each stands for one step, and rather for the last
 * one of a security than for one after which the security was still used.
 */
export function findUnnamedBalances(
  securities: Iterable<SecurityTimeline>,
  claims: ReadonlyMap<string, readonly SuccessorClaim[]>
): UnnamedBalanceIndex {
  const all = [...securities];
  const partial = all.map(partialSteps).filter((steps) => steps.length > 0);
  const of = new Map<SecurityTimeline, UnnamedBalances>();
  const afterStep = new Map<SecurityStep, SecurityTimeline>();
  const sourceOf = new Map<string, SecurityTimeline>();
  if (partial.length === 0) return { of, afterStep, sourceOf };

  const candidates = new Map<string, SecurityTimeline[]>();
  for (const security of [...all].reverse()) {
    const { issued, issuedOn, end, securityId } = security;
    if (issued === undefined || claims.has(securityId) || end?.event.action === 'retraction') continue;
    pushTo(candidates, keyOf(security, issuedOn, issued.units), security);
  }
  const lastFirst = partial.flat().sort((a, b) => Number(a.isUsedLater) - Number(b.isUsedLater));
  for (const { source, step } of lastFirst) {
    const group = candidates.get(keyOf(source, step.date, step.draw?.remainder ?? 0n));
    // The first one that is left. A security is not its own balance.
    const place = group?.[group.length - 1] === source ? group.length - 2 : (group?.length ?? 0) - 1;
    const [balance] = place < 0 ? [] : (group?.splice(place, 1) ?? []);
    if (balance === undefined) continue;
    afterStep.set(step, balance);
    sourceOf.set(balance.securityId, source);
  }
  for (const steps of partial) {
    const found = steps.flatMap(({ source, step, isUsedLater }) => {
      const balance = afterStep.get(step);
      return balance === undefined ? [] : [{ source, balance, replacedOn: isUsedLater ? undefined : step.date }];
    });
    const last = found[found.length - 1];
    if (last === undefined) continue;
    of.set(last.source, { balances: found.map(({ balance }) => balance), replacedOn: last.replacedOn });
  }
  return { of, afterStep, sourceOf };
}

interface PartialStep {
  readonly source: SecurityTimeline;
  readonly step: SecurityStep;
  readonly isUsedLater: boolean;
}

/** The steps of a security that took part of it and named no balance, in their order. */
function partialSteps(source: SecurityTimeline): PartialStep[] {
  const uses = source.steps.filter(({ event }) => event.action !== 'return_to_pool');
  const last = uses[uses.length - 1];
  return uses
    .filter((step) => leavesRest(step) && step.event.balanceId === undefined)
    .map((step) => ({ source, step, isUsedLater: step !== last }));
}
