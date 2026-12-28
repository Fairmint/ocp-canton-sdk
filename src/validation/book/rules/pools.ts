import type { Book } from '../book';
import type { OcfBookRuleId } from '../catalogue';
import { compareText, countPrefix, DisjointSets, groupBy, pushTo } from '../collections';
import { addPeriod, laterDate } from '../dates';
import { EVER, findExcesses, type LevelChange, type LimitChange } from '../levels';
import { textOf, textsOf, unitsOf, type BookRecord } from '../records';
import { nameSome, type Reporter } from '../report';
import { exactly, NO_SPLITS, type ClassSplits } from '../splits';
import { isPerformanceUnit, leavesRest, takesEverything, type SecurityStep, type SecurityTimeline } from '../timeline';
import type { ValidateOcfBookOptions } from '../types';
import { formatUnits, largest, ONE, smallest, sum, type Units } from '../units';
import { sharesTaken } from '../vesting';
import { latestDate, reportExcesses } from './ceilings';

/**
 * Stock plan pools, counted from the events: what a plan granted, less what returned to it. OCF asks for this ('The
 * event chain should always control'), so an exercised grant stays counted, and so does a cancelled one whose plan
 * retires shares. Part of a book does not show all grants and cancellations, so it is not checked.
 */
export function checkPools(book: Book, report: Reporter, { asOf = EVER }: ValidateOcfBookOptions): void {
  if (!book.full) return;
  const lastDay = laterDate(asOf, latestDate(book));
  const pools = new Map<string, Pool>();
  const poolOf = (planId: string): Pool => {
    const pool = pools.get(planId) ?? { granted: [], fromOthers: [] };
    pools.set(planId, pool);
    return pool;
  };

  const unreturned = new Map<string, Released[]>();
  const { lineages, mixed } = readLineages(book);
  const mixes = readMixes(lineages, mixed);
  for (const lineage of lineages) {
    checkReturns(lineage, mixes.get(lineage), report);
    const missing = countLineage(lineage, poolOf, book, lastDay);
    for (const release of missing) if (lineage.planId !== undefined) pushTo(unreturned, lineage.planId, release);
  }

  // OCF lets a return name a warrant or a convertible, but only stock and plan securities say which plan they came from.
  for (const security of book.securities.values()) {
    if (isPooled(security)) continue;
    for (const { event } of security.steps) {
      if (event.action !== 'return_to_pool') continue;
      report.add('return_of_planless_security', {
        record: event.record,
        message: `${event.record.subject} returns shares of ${security.securityId}, which came from no stock plan`,
        securityIds: [security.securityId],
      });
    }
  }

  const adjustments = groupBy(book.ofType('TX_STOCK_PLAN_POOL_ADJUSTMENT'), ({ data }) =>
    textOf(data, 'stock_plan_id')
  );
  for (const plan of book.ofType('STOCK_PLAN')) {
    reportUnreturned(plan, unreturned.get(plan.id) ?? [], report);
    const pool = pools.get(plan.id);
    if (pool !== undefined) checkReserve(plan, pool, adjustments.get(plan.id) ?? [], book, report);
  }
}

interface Pool {
  readonly granted: LevelChange[];
  /** What returned to the pool from securities of other plans. */
  readonly fromOthers: LevelChange[];
}

/** Shares that an event set free, in the units of the class on its date. */
interface Released {
  readonly step: SecurityStep;
  readonly security: SecurityTimeline;
  readonly date: string;
  readonly units: Units;
  /** The most that it may have been: a retraction states no quantity, so the readings of its security tell. */
  readonly most: Units;
}

type Dated = Pick<Released, 'date' | 'units'>;

interface PoolReturn {
  readonly record: BookRecord;
  readonly securityId: string;
  readonly planId: string | undefined;
  readonly date: string;
  readonly units: Units;
  /** The fewest that the record may mean: next to a certificate made ahead of a split, its units are not certain. */
  readonly fewest: Units;
}

/** All securities made of the same granted shares. */
interface Lineage {
  readonly securities: readonly SecurityTimeline[];
  /** The plan that granted the shares. */
  readonly planId: string | undefined;
  /** The certificate they all come from, when it holds shares of several plans. Its grants are counted elsewhere. */
  readonly mixture: SecurityTimeline | undefined;
  /**
   * All splits of the class. Quantities of a certificate made ahead of a split are kept in the units of the class on
   * their date, so that these splits scale them like the others.
   */
  readonly splits: ClassSplits;
  /** In date order, like the returns and the grants. */
  readonly released: readonly Released[];
  readonly returns: readonly PoolReturn[];
  /** Names the lineages that mixed certificates connect, or `undefined` when none has to do with this one. */
  readonly mix: string | undefined;
  /** Whether shares were, or may have been, exercised or released. Some may have been withheld without a record. */
  readonly delivers: boolean;
  /** Whether shares were converted into another class. What became of them then is not followed. */
  readonly converts: boolean;
  /** Whether a split may have left the terms of a grant as they were, so that its shares are not those of the pool. */
  readonly mayKeepTerms: boolean;
  /**
   * What the shares were granted as, in the units of each date. Performance units may pay out any number, and leave the
   * rest of their target to be cancelled, so what they paid out counts on top.
   */
  readonly granted: readonly Dated[];
  /** Whether some quantity cannot be read or told. */
  readonly isUncertain: boolean;
}

const isPooled = ({ family }: SecurityTimeline): boolean => family === 'stock' || family === 'equity_compensation';

const planOf = ({ issuance }: SecurityTimeline): string | undefined => textOf(issuance.data, 'stock_plan_id');

/** The security of the same plan that an issuance may hold the rest of, although no event says so. */
function unnamedSourceOf(securityId: string, book: Book): SecurityTimeline | undefined {
  const source = book.unnamedBalances.sourceOf.get(securityId);
  const balance = book.securities.get(securityId);
  if (source === undefined || balance === undefined || planOf(source) === undefined) return undefined;
  return planOf(source) === planOf(balance) ? source : undefined;
}

/**
 * Groups the securities made of the same granted shares. Grants of different plans that end in one certificate stay
 * apart, and so does the certificate, whose shares have no one plan: it is among the returned `mixed`.
 */
function groupByGrant(book: Book): {
  groups: Map<string, SecurityTimeline[]>;
  /** The mixed certificates with their sources, each after the ones that went into it. */
  mixed: ReadonlyMap<string, readonly string[]>;
  /** The securities that hold shares of the others of their group, and were not granted themselves. */
  derived: ReadonlySet<string>;
  /** Connects a mixed certificate with everything that went into it. */
  mixes: DisjointSets<string>;
} {
  const sourcesOf = (securityId: string): string[] => {
    const unnamed = unnamedSourceOf(securityId, book);
    if (unnamed !== undefined) return [unnamed.securityId];
    const claims = (book.claims.get(securityId) ?? []).filter(({ event }) => event.action !== 'conversion');
    return [...new Set(claims.flatMap(({ event }) => event.sourceIds))].filter((id) => book.securities.has(id));
  };
  const successors = new Map<string, string[]>();
  const waiting = new Map<string, number>();
  const ready: string[] = [];
  for (const id of book.securities.keys()) {
    const sources = sourcesOf(id);
    for (const source of sources) pushTo(successors, source, id);
    if (sources.length === 0) ready.push(id);
    else waiting.set(id, sources.length);
  }

  // Sources come before what is made of them. Securities in a circle never get their turn and stay apart.
  const sets = new DisjointSets<string>();
  const origins = new Map<string, string>();
  const mixed = new Map<string, readonly string[]>();
  const derived = new Set<string>();
  const mixes = new DisjointSets<string>();
  for (const id of ready) {
    const sources = sourcesOf(id);
    const [origin, ...others] = new Set(sources.map((source) => origins.get(source)));
    if (sources.length === 0) {
      const planId = textOf(book.securities.get(id)?.issuance.data ?? {}, 'stock_plan_id');
      origins.set(id, planId === undefined ? 'no plan' : `plan ${planId}`);
    } else if (origin !== undefined && others.length === 0) {
      origins.set(id, origin);
      // What only looks like a balance may have been granted itself.
      if (book.claims.has(id)) derived.add(id);
      for (const source of sources) {
        sets.merge(source, id);
        mixes.merge(source, id);
      }
    } else {
      origins.set(id, `security ${id}`);
      mixed.set(id, sources);
      for (const source of sources) mixes.merge(source, id);
    }
    for (const successor of successors.get(id) ?? []) {
      const left = (waiting.get(successor) ?? 0) - 1;
      waiting.set(successor, left);
      if (left === 0) ready.push(successor);
    }
  }
  const pooled = [...book.securities.values()].filter(isPooled);
  return { groups: groupBy(pooled, ({ securityId }) => sets.find(securityId)), mixed, derived, mixes };
}

function readLineages(book: Book): { lineages: Lineage[]; mixed: ReadonlyMap<string, readonly string[]> } {
  const { groups, mixed, derived, mixes } = groupByGrant(book);
  const mixedRoots = new Set([...mixed.keys()].map((id) => mixes.find(id)));
  const lineages: Lineage[] = [];
  for (const securities of groups.values()) {
    const roots = securities.filter(({ securityId }) => !book.claims.has(securityId));
    const planned = [...roots, ...securities].find(({ issuance }) => textOf(issuance.data, 'stock_plan_id'));
    const mixture = securities.find(({ securityId }) => mixed.has(securityId));
    const released: Released[] = [];
    const returns: PoolReturn[] = [];
    const paidOut: Dated[] = [];
    const splitsOfAny = [...new Set(securities.map(({ splits }) => splits))];
    let [delivers, converts, isUncertain] = [mixture !== undefined, false, false];
    for (const security of securities) {
      const { splits } = security;
      isUncertain ||= security.issued === undefined || security.uncertainty !== undefined;
      let isReduced = false;
      for (const step of security.steps) {
        const { action, record, quantity } = step.event;
        if (action === 'exercise' || action === 'release') delivers = true;
        if (action === 'conversion') converts = true;
        if (
          action === 'release' &&
          isPerformanceUnit(security.issuance) &&
          quantity !== undefined &&
          quantity.units > 0n
        )
          paidOut.push({ date: step.date, units: quantity.units });
        if (action === 'return_to_pool') {
          isUncertain ||= splits.doubtOn(step.date) !== undefined;
          const [units, planId] = [unitsOf(record.data, 'quantity'), textOf(record.data, 'stock_plan_id')];
          // A negative return takes back part of another one, which one it does not say.
          if (units === undefined || units < 0n) isUncertain = true;
          else if (units > 0n) {
            returns.push({
              record,
              securityId: security.securityId,
              planId,
              date: step.date,
              units: splits.inUnitsOf(step.date, units),
              fewest: smallest([units, ...splitsOfAny.map((other) => other.inUnitsOf(step.date, units))]),
            });
          }
          continue;
        }
        if (action !== 'cancellation' && action !== 'repurchase' && action !== 'retraction') continue;
        // Shares are set free once, however often their end is recorded.
        if (step.endedBy !== undefined) {
          isUncertain ||= step.endedBy.endDoubt !== undefined;
          continue;
        }
        isUncertain ||= splits.doubtOn(step.date) !== undefined;
        let units = action === 'retraction' ? step.before?.[0]?.units : quantity?.units;
        // Once part of a security is gone, no more than the rest is set free.
        const { draw } = step;
        if (isReduced && draw !== undefined && draw.remainder < 0n && !takesEverything(draw))
          units = step.uncertainty === undefined ? draw.reading.units : units;
        isReduced ||= leavesRest(step);
        if (units === undefined) isUncertain = true;
        else if (units > 0n) {
          const read = action === 'retraction' ? (step.before ?? []).map((reading) => reading.units) : [];
          released.push({
            step,
            security,
            date: step.date,
            units: splits.inUnitsOf(step.date, units),
            most: splits.inUnitsOf(step.date, largest([units, ...read])),
          });
        }
      }
    }
    const mix = mixes.find(securities[0]?.securityId ?? '');
    // Stock that never came from a plan and never returns to one has nothing to do with pools.
    if (planned === undefined && returns.length === 0 && mixture === undefined) continue;
    const classSplits = book.splitsOf(
      securities.find(({ classId }) => book.splitsOf(classId).splits.length > 0)?.classId
    );
    lineages.push({
      securities,
      planId: textOf(planned?.issuance.data ?? {}, 'stock_plan_id'),
      mixture,
      splits: classSplits,
      released: released.sort((a, b) => compareText(a.date, b.date)),
      returns: returns.sort((a, b) => compareText(a.date, b.date)),
      mix: mixedRoots.has(mix) ? mix : undefined,
      delivers,
      converts,
      mayKeepTerms: classSplits.splits.length > 0 && securities.some(({ family }) => family === 'equity_compensation'),
      granted: securities
        .flatMap(({ securityId, issued, issuedOn, splits }): Dated[] =>
          issued === undefined || issued.units < 0n || derived.has(securityId)
            ? []
            : [{ date: issuedOn, units: splits.inUnitsOf(issuedOn, issued.units) }]
        )
        .concat(paidOut)
        .sort((a, b) => compareText(a.date, b.date)),
      isUncertain,
    });
  }
  return { lineages, mixed };
}

/** What mixed certificates that have grants in common did for those grants. */
interface Mix {
  /** Whether they set enough shares free for every return that cancellations of the grants themselves do not explain. */
  readonly isBalanced: boolean;
  /** The last date of their lineages. */
  readonly end: string;
  /** What they had set free by each date, in the units of `end`. */
  readonly freed: readonly Dated[];
}

/**
 * A mixed certificate says nothing of whose shares were cancelled, so a return names the grant that they came from. Only
 * all lineages of the certificate together then tell whether that many shares were set free. Lineages whose shares are
 * in no certificate that set any free are left out.
 */
function readMixes(
  lineages: readonly Lineage[],
  mixed: ReadonlyMap<string, readonly string[]>
): ReadonlyMap<Lineage, Mix> {
  const lineageOf = new Map<string, Lineage>();
  for (const lineage of lineages) {
    if (lineage.mix === undefined) continue;
    for (const { securityId } of lineage.securities) lineageOf.set(securityId, lineage);
  }
  // Shares can go through several mixed certificates, so the last one is read first.
  const freeing = new Set<Lineage>();
  for (const [id, sources] of [...mixed].reverse()) {
    const certificate = lineageOf.get(id);
    if (certificate === undefined || (certificate.released.length === 0 && !freeing.has(certificate))) continue;
    for (const source of [id, ...sources].flatMap((other) => lineageOf.get(other) ?? [])) freeing.add(source);
  }

  const mixes = new Map<Lineage, Mix>();
  for (const group of groupBy(freeing, ({ mix }) => mix).values()) {
    const end = lastDate(group.flatMap(({ returns, released }) => [...returns, ...released]));
    const left = group.map(({ mixture, returns, released, splits }) => {
      const own = totalOn(end, released, splits) - totalOn(end, returns, splits);
      // What was cancelled of a grant itself is no excuse for a return that names another grant.
      return mixture === undefined && own > 0n ? 0n : own;
    });
    const isBalanced = sum(left) >= 0n && !group.some(({ isUncertain }) => isUncertain);
    const mix = { isBalanced, end, freed: freedByDate(group, end) };
    for (const lineage of group) mixes.set(lineage, mix);
  }
  return mixes;
}

/** What the certificates among connected lineages had set free in all after each of their cancellations. */
function freedByDate(group: readonly Lineage[], end: string): Dated[] {
  const freed = group.flatMap(({ mixture, released, splits }) =>
    mixture === undefined
      ? []
      : released.map(({ date, units }) => ({ date, units: splits.scaleBetween(units, date, end) }))
  );
  let total = 0n;
  return freed
    .sort((a, b) => compareText(a.date, b.date))
    .map(({ date, units }) => {
      total += units;
      return { date, units: total };
    });
}

/** Every split may round every quantity. */
function toleranceOf({ splits, returns, released }: Pick<Lineage, 'splits' | 'returns' | 'released'>): Units {
  return splits.splits.length > 0 ? ONE * BigInt(returns.length + released.length) : 0n;
}

function lastDate(entries: readonly Dated[]): string {
  return entries.reduce((latest, { date }) => (date > latest ? date : latest), '');
}

function totalOn(end: string, entries: readonly Dated[], splits: ClassSplits): Units {
  return sum(entries.map(({ date, units }) => splits.scaleBetween(units, date, end)));
}

/** What returned to pools, against what the same shares' cancellations and repurchases set free. */
function checkReturns(lineage: Lineage, mix: Mix | undefined, report: Reporter): void {
  const { returns, released, delivers, converts, mayKeepTerms, isUncertain, planId } = lineage;
  const [first] = returns;
  const last = returns[returns.length - 1];
  if (first === undefined || last === undefined) return;

  if (planId === undefined && lineage.mixture === undefined) {
    report.add('return_of_planless_security', {
      record: first.record,
      message: `${first.record.subject} returns shares of ${first.securityId}, which came from no stock plan`,
      recordIds: returns.map(({ record }) => record.id),
      securityIds: [...new Set(returns.map(({ securityId }) => securityId))],
    });
  }

  // Shares may have been withheld from an exercise, or cancelled in a certificate of another class or with others.
  const mayBeUnseen = delivers || converts || mayKeepTerms || lineage.mix !== undefined;
  const end = lastDate([...released, last]);
  const addFinding = (rule: OcfBookRuleId, tally: Tally, message: string): void => {
    const { returned, freed, outstanding } = tally;
    const securityIds = [...new Set(tally.returns.map(({ securityId }) => securityId))];
    report.add(rule, {
      record: (tally.returns[tally.returns.length - 1] ?? last).record,
      message: `${formatUnits(returned)} shares of ${nameSome(securityIds)} return to a pool, but only ${message}`,
      recordIds: tally.returns.map(({ record }) => record.id),
      securityIds,
      details: { returned: formatUnits(returned), released: formatUnits(freed), outstanding: formatUnits(outstanding) },
    });
  };
  const addExcess = (tally: Tally): void => {
    const { freed, outstanding, grantedAtMost } = tally;
    addFinding(
      'return_exceeds_released',
      tally,
      `${formatUnits(mayBeUnseen ? grantedAtMost : freed + outstanding)} can`
    );
  };

  // What is granted or set free later does not explain a return.
  const early = isUncertain ? undefined : firstExcess(lineage, end);
  if (early !== undefined) {
    addExcess(early);
    return;
  }

  const tally = tallyOn(end, lineage);
  const { returned, freed, outstanding, least, most, grantedAtMost, tolerance } = tally;
  if (returned <= freed + tolerance) {
    checkReturnDates(lineage, mix, tolerance, report);
    return;
  }
  const isPossible = least <= grantedAtMost + tolerance;
  // A mixed certificate can only have set free what is no longer in the grant.
  if (mix?.isBalanced === true && isPossible && returned + outstanding <= grantedAtMost + tolerance) {
    checkReturnDates(lineage, mix, tolerance, report);
    return;
  }

  // The primitive ReturnToPool is itself 'a terminal transaction', so a source may record only the return.
  if (isUncertain || least <= most + tolerance || (mayBeUnseen && isPossible)) {
    addFinding('return_quantity_uncertain', tally, `${formatUnits(freed)} were cancelled`);
  } else if (returned <= freed + outstanding + tolerance) {
    const message = `${formatUnits(freed)} were cancelled and the rest is still outstanding`;
    addFinding('return_without_cancellation', tally, message);
  } else if (least <= most + outstanding + tolerance) {
    addFinding('return_quantity_uncertain', tally, `${formatUnits(freed)} were cancelled`);
  } else {
    addExcess(tally);
  }
}

/** What a lineage had granted, set free and returned at the end of a day, in the units of that day. */
interface Tally {
  readonly returns: readonly PoolReturn[];
  readonly returned: Units;
  readonly freed: Units;
  readonly outstanding: Units;
  /** What the returns amount to at least, as sources write quantities on either side of a split. */
  readonly least: Units;
  /** What was set free at most. */
  readonly most: Units;
  /** No more can return than was granted, whatever the records leave open. */
  readonly grantedAtMost: Units;
  readonly tolerance: Units;
}

/** Every way to read a quantity on another day. */
const readingsOf = ({ date, units }: Dated, splits: ClassSplits, end: string): Units[] =>
  splits.readingsBetween(exactly(units), date, end).map((reading) => reading.units);

const leastOf = ({ date, fewest }: PoolReturn, splits: ClassSplits, end: string): Units =>
  smallest(readingsOf({ date, units: fewest }, splits, end));

function tallyOn(end: string, { securities, splits, ...lineage }: Lineage): Tally {
  const known = <T extends Dated>(entries: readonly T[]): T[] => entries.filter(({ date }) => date <= end);
  const [returns, released, granted] = [known(lineage.returns), known(lineage.released), known(lineage.granted)];
  const mostOf = (entries: readonly Dated[]): Units =>
    sum(entries.map((entry) => largest(readingsOf(entry, splits, end))));
  const freedAtMost = released.map(({ date, most }) => ({ date, units: most }));
  return {
    returns,
    returned: totalOn(end, returns, splits),
    freed: totalOn(end, released, splits),
    outstanding: sum(securities.map(({ splits: own, quantityOn }) => own.inUnitsOf(end, quantityOn(end) ?? 0n))),
    least: sum(returns.map((entry) => leastOf(entry, splits, end))),
    most: mostOf(freedAtMost),
    grantedAtMost: mostOf(granted),
    tolerance: toleranceOf({ splits, returns, released }),
  };
}

/** The first day by which more had returned than was granted, set free or outstanding until then, if there is one. */
function firstExcess(lineage: Lineage, end: string): Tally | undefined {
  const { returns, released, granted, splits } = lineage;
  let [least, grantedAtMost, most] = [0n, 0n, 0n];
  let [grant, release] = [0, 0];
  for (const [index, entry] of returns.entries()) {
    const { date } = entry;
    least += leastOf(entry, splits, end);
    for (let next = granted[grant]; next !== undefined && next.date <= date; next = granted[grant]) {
      grantedAtMost += largest(readingsOf(next, splits, end));
      grant += 1;
    }
    for (let next = released[release]; next !== undefined && next.date <= date; next = released[release]) {
      most += largest(readingsOf({ date: next.date, units: next.most }, splits, end));
      release += 1;
    }
    const allowance = splits.splits.length > 0 ? ONE * BigInt(index + 1 + release) : 0n;
    if (least <= grantedAtMost + allowance || least <= most + allowance) continue;
    // What is outstanding can still be more, as when a balance is overstated.
    const tally = tallyOn(date, lineage);
    const possible = largest([tally.grantedAtMost, tally.most + tally.outstanding]);
    return tally.least > possible + tally.tolerance ? tally : undefined;
  }
  return undefined;
}

function checkReturnDates(
  { returns, released, splits, mixture }: Lineage,
  mix: Mix | undefined,
  tolerance: Units,
  report: Reporter
): void {
  /** How many of the shares that returned by a date the mixed certificates may explain. */
  const freedInMix = (date: string): Units =>
    mix?.freed[countPrefix(mix.freed, (entry) => entry.date <= date) - 1]?.units ?? 0n;

  let [returned, freed]: [Units, Units] = [0n, 0n];
  let day = returns[0]?.date ?? EVER;
  let next = 0;
  for (const { record, securityId, date, units } of returns) {
    returned = splits.scaleBetween(returned, day, date) + units;
    freed = splits.scaleBetween(freed, day, date);
    day = date;
    for (let entry = released[next]; entry !== undefined && entry.date <= date; entry = released[next]) {
      freed += splits.scaleBetween(entry.units, entry.date, date);
      next += 1;
    }
    // What a mixed certificate set free itself is in the mix already.
    const missing = returned - (mixture === undefined ? freed : 0n) - tolerance;
    if (missing <= 0n || splits.scaleBetween(missing, date, mix?.end ?? date) <= freedInMix(date)) continue;
    report.add('return_before_event', {
      record,
      message: `${record.subject} returns shares of ${securityId} on ${date}, before a cancellation sets them free`,
      securityIds: [securityId],
      details: { returned: formatUnits(returned), released: formatUnits(freed) },
    });
    return;
  }
}

/**
 * Adds a lineage to the pools: its grants, and what gives shares back. Shares never come back more than once or before
 * they are granted, so a return of too many cannot hide an over-allocation. Returns the cancellations that no return
 * answers.
 */
function countLineage(lineage: Lineage, poolOf: (planId: string) => Pool, book: Book, lastDay: string): Released[] {
  const { planId, securities, splits, returns, mixture } = lineage;
  const granted: Dated[] = [];
  if (mixture?.issued !== undefined) {
    const { issued, issuedOn, splits: own } = mixture;
    granted.push({ date: issuedOn, units: own.inUnitsOf(issuedOn, issued.units) });
  }
  for (const security of securities) {
    const { securityId, issuance, issued, issuedOn, end } = security;
    const ownPlan = textOf(issuance.data, 'stock_plan_id');
    // Successors hold shares that were counted when they were granted.
    if (book.claims.has(securityId) || ownPlan === undefined || issued === undefined || issued.units < 0n) continue;
    // A retracted grant never took effect, except for the shares that were exercised or released from it.
    const units =
      end?.event.action === 'retraction'
        ? smallest([
            issued.units,
            security.splits.scaleBetween(sharesTaken(security).through(end.date), end.date, issuedOn),
          ])
        : issued.units;
    if (units === 0n && end?.event.action === 'retraction') continue;
    poolOf(ownPlan).granted.push({ date: issuedOn, units, record: issuance });
    granted.push({ date: issuedOn, units });
  }

  const unreturned = unreturnedOf(lineage);
  const back = [
    ...returns.map(({ date, units, securityId, planId: to }) => ({ date, units, securityId, to: to ?? planId })),
    ...(retiresShares(planId, book)
      ? []
      : [
          ...unreturned.map(({ date, units, security }) => ({ date, units, securityId: security.securityId })),
          ...expired(lineage, book, lastDay),
        ].map((entry) => ({ ...entry, to: planId }))),
  ].sort((a, b) => compareText(a.date, b.date));
  for (const { date, units, ownPlan } of grantedTwice(lineage, back, book)) {
    poolOf(ownPlan).granted.push({ date, units: -units });
    granted.push({ date, units: -units });
  }
  granted.sort((a, b) => compareText(a.date, b.date));
  let [left, day, next] = [0n, EVER, 0];
  for (const { date, units, to } of back) {
    left = splits.scaleBetween(left, day, date);
    day = date;
    for (let entry = granted[next]; entry !== undefined && entry.date <= date; entry = granted[next]) {
      left += splits.scaleBetween(entry.units, entry.date, date);
      next += 1;
    }
    const taken = units < left ? units : left;
    left -= taken;
    if (to === undefined || taken === 0n) continue;
    if (to === planId) poolOf(to).granted.push({ date, units: -taken });
    else poolOf(to).fromOthers.push({ date, units: taken });
  }
  return unreturned;
}

type ReturnedBy = Dated & Pick<PoolReturn, 'securityId'>;

/**
 * How the shares change that both a security and what looks like its balance count as granted. They are granted once.
 * When the security is not used any more, the balance has them, and otherwise either may give them back.
 */
function grantedTwice(
  { securities, splits }: Lineage,
  back: readonly ReturnedBy[],
  book: Book
): Array<Dated & { ownPlan: string }> {
  const shared = securities.flatMap((source) => {
    const unnamed = book.unnamedBalances.of.get(source);
    const balances = unnamed?.balances.filter(({ securityId }) => unnamedSourceOf(securityId, book) === source) ?? [];
    // A retracted grant never took effect, so what looks like its balance is all there is.
    const ownPlan = planOf(source);
    if (source.end?.event.action === 'retraction' || balances.length === 0 || ownPlan === undefined) return [];
    return [{ source, ownPlan, balances, replacedOn: unnamed?.replacedOn }];
  });
  if (shared.length === 0) return [];

  const returnedBy = groupBy(back, ({ securityId }) => securityId);
  return shared.flatMap(({ source, ownPlan, balances, replacedOn }) => {
    const issuedUnits = ({ splits: own, issuedOn, issued }: SecurityTimeline): Units =>
      own.inUnitsOf(issuedOn, issued?.units ?? 0n);
    const returns = (id: string): readonly ReturnedBy[] => returnedBy.get(id) ?? [];
    const changes = [
      ...balances.map((balance) => ({ date: balance.issuedOn, own: 0n, others: issuedUnits(balance) })),
      ...returns(source.securityId).map(({ date, units }) => ({ date, own: -units, others: 0n })),
      ...balances.flatMap(({ securityId }) =>
        returns(securityId).map(({ date, units }) => ({ date, own: 0n, others: -units }))
      ),
    ].sort((a, b) => compareText(a.date, b.date));

    const last = balances[balances.length - 1];
    let [own, others, twice, day] = [issuedUnits(source), 0n, 0n, source.issuedOn];
    return changes.flatMap((change) => {
      const { date } = change;
      const scaled = (units: Units): Units => splits.scaleBetween(units, day, date);
      own = largest([scaled(own) + change.own, 0n]);
      others = largest([scaled(others) + change.others, 0n]);
      const before = scaled(twice);
      twice =
        replacedOn !== undefined && last !== undefined && date >= replacedOn
          ? splits.scaleBetween(issuedUnits(last), last.issuedOn, date)
          : smallest([own, others]);
      day = date;
      return twice === before ? [] : [{ date, units: twice - before, ownPlan }];
    });
  });
}

function retiresShares(planId: string | undefined, book: Book): boolean {
  const plan = planId === undefined ? undefined : book.find('STOCK_PLAN', planId);
  const behavior = textOf(plan?.data ?? {}, 'default_cancellation_behavior');
  return behavior === 'RETIRE' || behavior === 'HOLD_AS_CAPITAL_STOCK';
}

/** The cancelled quantities that no return answers. The earliest cancellations are taken as answered first. */
function unreturnedOf({ released, returns, splits, delivers }: Lineage): Released[] {
  const end = lastDate([...released, ...returns]);
  let credit = sum(returns.map(({ date, units }) => splits.scaleBetween(units, date, end)));
  const unreturned: Released[] = [];
  for (const release of released) {
    const { step, security, date, units } = release;
    const scaled = splits.scaleBetween(units, date, end);
    const covered = credit < scaled ? credit : scaled;
    credit -= covered;
    // Stock from an exercise has left the pool for good, unless a return says otherwise.
    const isGrant = security.family === 'equity_compensation' || !delivers;
    if (!isGrant || step.event.action === 'retraction' || scaled === 0n) continue;
    const open = covered === 0n ? units : (units * (scaled - covered)) / scaled;
    // A split may leave a fraction of a share, in the units after it, that no return mentions.
    const least = splits.splits.length > 0 ? ONE : 1n;
    if (open >= least && (covered === 0n || scaled - covered >= least)) unreturned.push({ ...release, units: open });
  }
  return unreturned;
}

/**
 * Grants that lapsed by the last day of the book with no event to say so. Nobody can hold them any more, so they count
 * as returned. One that is still to lapse cures nothing yet.
 */
function expired({ securities }: Lineage, book: Book, lastDay: string): ReturnedBy[] {
  return securities.flatMap((security) => {
    const { family, issuance, end, steps } = security;
    const expiresOn = textOf(issuance.data, 'expiration_date');
    if (family !== 'equity_compensation' || end !== undefined || expiresOn === undefined) return [];
    if (steps.some(({ date }) => date > expiresOn)) return [];
    // What stayed in it is counted in the security that looks like its balance.
    if (book.unnamedBalances.of.get(security)?.replacedOn !== undefined) return [];
    const date = addPeriod(expiresOn, 1, 'DAYS');
    if (date === undefined || date < security.issuedOn || date > lastDay) return [];
    const units = security.quantityOn(date);
    return units === undefined || units === 0n ? [] : [{ date, units, securityId: security.securityId }];
  });
}

function reportUnreturned(plan: BookRecord, releases: readonly Released[], report: Reporter): void {
  const behavior = textOf(plan.data, 'default_cancellation_behavior');
  if (behavior === 'RETIRE' || behavior === 'HOLD_AS_CAPITAL_STOCK') return;
  // Repurchased plan stock often retires, whatever the plan says about cancelled grants.
  const cancellations = releases.filter(({ step }) => step.event.action === 'cancellation');
  if (cancellations.length === 0) return;
  report.add('cancelled_without_return', {
    record: plan,
    message:
      `${cancellations.length} cancellation(s) of securities from ${plan.subject} have no return to pool; ` +
      `they are counted as returned, because the plan ${behavior === undefined ? 'does not say what happens' : `says ${behavior}`}`,
    recordIds: cancellations.map(({ step }) => step.event.record.id),
    securityIds: cancellations.map(({ security }) => security.securityId),
    details: { behavior: behavior ?? null },
  });
}

function checkReserve(
  plan: BookRecord,
  { granted, fromOthers }: Pool,
  adjustments: readonly BookRecord[],
  book: Book,
  report: Reporter
): void {
  // OCF lets a plan list a class twice, which makes it no plan of several classes.
  const classIds = [...new Set(textsOf(plan.data, 'stock_class_ids'))];
  const split = classIds.filter((classId) => {
    const splits = book.splitsOf(classId);
    return splits.splits.length > 0 || splits.hasUnreadable;
  });
  if (split.length > 0 && classIds.length > 1) {
    report.add('plan_split_ambiguous', {
      record: plan,
      message: `The pool of ${plan.subject} is not checked from the first split on: it has ${classIds.length} classes, and ${nameSome(split)} splits`,
      details: { classIds, splitClassIds: split },
    });
    if (split.some((classId) => book.splitsOf(classId).hasUnreadable)) return;
  }
  // Until a class of several splits, the shares of all of them are counted alike.
  const firstSplit =
    classIds.length > 1
      ? split.flatMap((classId) => book.splitsOf(classId).splits.map(({ date }) => date)).sort()[0]
      : undefined;
  const counted = <T extends { readonly date: string }>(entries: readonly T[]): readonly T[] =>
    firstSplit === undefined ? entries : entries.filter(({ date }) => date < firstSplit);

  const limits: LimitChange[] = [
    { date: EVER, limit: unitsOf(plan.data, 'initial_shares_reserved') },
    ...adjustments.flatMap((record) => {
      const limit = unitsOf(record.data, 'shares_reserved');
      return record.date === undefined || limit === undefined ? [] : [{ date: record.date, limit, record }];
    }),
  ];
  const splits = firstSplit === undefined ? book.splitsOf(classIds[0]) : NO_SPLITS;
  const { excesses } = findExcesses({
    changes: counted(granted),
    limits: counted(limits),
    additions: counted(fromOthers),
    splits,
    limitIsScaled: true,
    tolerance: splits.splits.length > 0 ? ONE : 0n,
  });
  reportExcesses('plan_over_reserved', plan, excesses, 'shares granted, but', report);
}
