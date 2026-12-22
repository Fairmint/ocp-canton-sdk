import { DisjointSets, pushTo } from './collections';
import { ISSUANCE_FAMILIES, issuedQuantity, readEvent, type BookEvent, type SecurityFamily } from './events';
import { objectOf, objectsOf, textOf, textsOf, type BookRecord } from './records';
import { indexSplits, NO_SPLITS, type ClassSplits } from './splits';
import { buildTimeline, mayAccrueInterest, type SecurityStep, type SecurityTimeline } from './timeline';
import { parseUnits, type Units } from './units';
import { readVestingGraph, type VestingGraph } from './vestingGraph';

/** An event that says it creates a security. */
export interface SuccessorClaim {
  readonly event: BookEvent;
  readonly role: 'balance' | 'result';
}

/** An event seen from one of its sources. */
export interface EventEffect {
  readonly security: SecurityTimeline;
  readonly step: SecurityStep;
}

/**
 * The book as every rule group sees it: indexes over the records and one computed timeline per security. It is built
 * once, reports nothing, and holds the book's faults as they are.
 *
 * Indexes and timelines use the first of several objects that share a type and id (`records`); `allRecords` has them all.
 * Both, and every list made from them, are in the order that `readRecords` gives, whatever the order of the input.
 */
export interface Book {
  readonly allRecords: readonly BookRecord[];
  readonly records: readonly BookRecord[];
  /** Whether the input claims to be the whole book. */
  readonly full: boolean;
  /**
   * Why quantities of different dates may differ in units that this input does not explain. Part of a book may lack a
   * split, which changes nothing within one day and no amount of money.
   */
  readonly unitsDoubt: (family: SecurityFamily, ...dates: string[]) => string | undefined;
  /** The records of one `object_type`, in date order. */
  readonly ofType: (type: string) => readonly BookRecord[];
  readonly find: (type: string, id: string) => BookRecord | undefined;
  /** Some object with this id, whatever its type, to explain a reference that names the wrong kind of thing. */
  readonly findAnyType: (id: string) => BookRecord | undefined;
  /** Every issuance per `security_id`. More than one is a fault, and the timeline follows the first. */
  readonly issuances: ReadonlyMap<string, readonly BookRecord[]>;
  readonly securities: ReadonlyMap<string, SecurityTimeline>;
  /** Every event on securities, those on unknown or wrong securities included. */
  readonly events: readonly BookEvent[];
  /** What an event did to each security it could be applied to. */
  readonly effectsOf: (event: BookEvent) => readonly EventEffect[];
  /** Per security, the events that name it as their balance or result. An event never claims its own source. */
  readonly claims: ReadonlyMap<string, readonly SuccessorClaim[]>;
  readonly splitsOf: (classId: string | undefined) => ClassSplits;
  /**
   * The security that stands for all those made of the same shares: by transfers, balances, reissuances,
   * consolidations, exercises and releases. A conversion makes other shares, so it starts a new lineage.
   */
  readonly lineageOf: (securityId: string) => string;
  /** The triggers a warrant or convertible was issued with, by `trigger_id`. The first of several with one id counts. */
  readonly triggersOf: (security: SecurityTimeline) => ReadonlyMap<string, Readonly<Record<string, unknown>>>;
  /** The graph of a VestingTerms object, or `undefined` when the book has none with this id. */
  readonly vestingGraphOf: (termsId: string | undefined) => VestingGraph | undefined;
}

/** The number of shares an authorization allows, or `undefined` for `UNLIMITED`, `NOT APPLICABLE` and bad values. */
export function finiteAuthorization(value: unknown): Units | undefined {
  return parseUnits(value);
}

function firstOfEach(allRecords: readonly BookRecord[]): BookRecord[] {
  const seen = new Set<string>();
  return allRecords.filter(({ id, subject }) => {
    if (id === '') return true;
    if (seen.has(subject)) return false;
    seen.add(subject);
    return true;
  });
}

export function buildBook(allRecords: readonly BookRecord[], full: boolean): Book {
  const records = firstOfEach(allRecords);
  const byType = new Map<string, BookRecord[]>();
  const bySubject = new Map<string, BookRecord>();
  const byId = new Map<string, BookRecord>();
  const issuances = new Map<string, BookRecord[]>();
  const events: BookEvent[] = [];
  for (const record of records) {
    pushTo(byType, record.type, record);
    if (record.id !== '') {
      bySubject.set(record.subject, record);
      if (!byId.has(record.id)) byId.set(record.id, record);
    }
    const securityId = textOf(record.data, 'security_id');
    if (ISSUANCE_FAMILIES.has(record.type) && securityId !== undefined) pushTo(issuances, securityId, record);
    const event = readEvent(record);
    if (event !== undefined) events.push(event);
  }

  const ofType = (type: string): readonly BookRecord[] => byType.get(type) ?? [];
  const find = (type: string, id: string): BookRecord | undefined => bySubject.get(`${type}:${id}`);
  const splits = indexSplits(ofType('TX_STOCK_CLASS_SPLIT'));
  const splitsOf = (classId: string | undefined): ClassSplits =>
    (classId === undefined ? undefined : splits.get(classId)) ?? NO_SPLITS;
  const claims = indexClaims(events);

  const eventsOn = new Map<string, BookEvent[]>();
  for (const event of events) {
    for (const sourceId of event.sourceIds) {
      const issuance = issuances.get(sourceId)?.[0];
      const family = issuance === undefined ? undefined : ISSUANCE_FAMILIES.get(issuance.type);
      if (family !== undefined && event.families.includes(family)) pushTo(eventsOn, sourceId, event);
    }
  }

  const splitsAhead = new Map<string, BookRecord>();
  for (const [securityId, claimed] of claims) {
    const split = splitBehind(claimed, find);
    if (split !== undefined) splitsAhead.set(securityId, split);
  }
  // What is made of such a certificate before the split is in the same units. The map grows while it is read.
  for (const [securityId, split] of splitsAhead) {
    for (const { action, balanceId, resultIds } of eventsOn.get(securityId) ?? []) {
      if (action === 'conversion') continue;
      for (const id of balanceId === undefined ? resultIds : [balanceId, ...resultIds]) {
        const issuedOn = issuances.get(id)?.[0]?.date;
        if (splitsAhead.has(id) || issuedOn === undefined || split.date === undefined) continue;
        if (issuedOn < split.date) splitsAhead.set(id, split);
      }
    }
  }

  const reissuedFor = new Map<BookRecord, ClassSplits>();
  /** A certificate made for a split is in its units already, even when it is dated before that split. */
  const splitsOn = (securityId: string, classId: string | undefined): ClassSplits => {
    const all = splitsOf(classId);
    const split = splitsAhead.get(securityId);
    if (split === undefined || textOf(split.data, 'stock_class_id') !== classId) return all;
    const others = reissuedFor.get(split) ?? all.without(split);
    reissuedFor.set(split, others);
    return others;
  };

  const planUnits = new Map<BookRecord, UnitsClass>();
  const securities = new Map<string, SecurityTimeline>();
  for (const [securityId, issuancesOfId] of issuances) {
    const [issuance] = issuancesOfId;
    const family = issuance === undefined ? undefined : ISSUANCE_FAMILIES.get(issuance.type);
    if (issuance === undefined || family === undefined) continue;
    const units = unitsClass(issuance, family, { find, splitsOf, anySplits: splits.size > 0 }, planUnits);
    securities.set(
      securityId,
      buildTimeline({
        securityId,
        family,
        issuance,
        classId: units.classId,
        splits: splitsOn(securityId, units.classId),
        uncertainty: issuancesOfId.length > 1 ? 'several issuances share the security_id' : units.uncertainty,
        events: eventsOn.get(securityId) ?? [],
        issuedBy: (id) => {
          const issued = issuances.get(id)?.[0];
          return issued === undefined ? undefined : { date: issued.date, quantity: issuedQuantity(issued)?.units };
        },
      })
    );
  }

  const effects = new Map<BookEvent, EventEffect[]>();
  for (const security of securities.values()) {
    for (const step of security.steps) pushTo(effects, step.event, { security, step });
  }

  const lineages = new DisjointSets<string>();
  for (const [securityId, claimed] of claims) {
    for (const { event } of claimed) {
      if (event.action !== 'conversion') for (const id of event.sourceIds) lineages.merge(id, securityId);
    }
  }

  const triggers = new Map<SecurityTimeline, Map<string, Readonly<Record<string, unknown>>>>();
  const triggersOf: Book['triggersOf'] = (security) => {
    const known = triggers.get(security);
    if (known !== undefined) return known;
    const named = new Map<string, Readonly<Record<string, unknown>>>();
    for (const trigger of statedTriggers(security.issuance)) {
      const id = textOf(trigger, 'trigger_id');
      if (id !== undefined && !named.has(id)) named.set(id, trigger);
    }
    triggers.set(security, named);
    return named;
  };

  const vestingGraphs = new Map<BookRecord, VestingGraph>();
  const vestingGraphOf = (termsId: string | undefined): VestingGraph | undefined => {
    const terms = termsId === undefined ? undefined : find('VESTING_TERMS', termsId);
    if (terms === undefined) return undefined;
    const graph = vestingGraphs.get(terms) ?? readVestingGraph(terms);
    vestingGraphs.set(terms, graph);
    return graph;
  };

  return {
    allRecords,
    records,
    full,
    unitsDoubt: (family, ...dates) =>
      full || family === 'convertible' || new Set(dates).size < 2
        ? undefined
        : 'the input is part of a book, which may lack a split',
    ofType,
    find,
    findAnyType: (id) => byId.get(id),
    issuances,
    securities,
    events,
    effectsOf: (event) => effects.get(event) ?? [],
    claims,
    splitsOf,
    lineageOf: (securityId) => lineages.find(securityId),
    triggersOf,
    vestingGraphOf,
  };
}

/** The triggers of a warrant or convertible issuance, as listed. */
function statedTriggers({ data }: BookRecord): Array<Readonly<Record<string, unknown>>> {
  return [...objectsOf(data, 'exercise_triggers'), ...objectsOf(data, 'conversion_triggers')];
}

function indexClaims(events: readonly BookEvent[]): Map<string, SuccessorClaim[]> {
  const claims = new Map<string, SuccessorClaim[]>();
  for (const event of events) {
    const { balanceId, resultIds, sourceIds } = event;
    if (balanceId !== undefined && !sourceIds.includes(balanceId))
      pushTo(claims, balanceId, { event, role: 'balance' });
    for (const resultId of resultIds) {
      if (resultId !== balanceId && !sourceIds.includes(resultId)) pushTo(claims, resultId, { event, role: 'result' });
    }
  }
  return claims;
}

function splitBehind(claims: readonly SuccessorClaim[], find: Book['find']): BookRecord | undefined {
  for (const { event } of claims) {
    const splitId = event.action === 'reissuance' ? textOf(event.record.data, 'split_transaction_id') : undefined;
    if (splitId !== undefined) return find('TX_STOCK_CLASS_SPLIT', splitId);
  }
  return undefined;
}

interface UnitsClass {
  readonly classId: string | undefined;
  readonly uncertainty: string | undefined;
}

type UnitsContext = Pick<Book, 'find' | 'splitsOf'> & { readonly anySplits: boolean };

/** The stock class whose splits scale a security, and why its quantity may not be certain. */
function unitsClass(
  issuance: BookRecord,
  family: SecurityFamily,
  context: UnitsContext,
  planUnits: Map<BookRecord, UnitsClass>
): UnitsClass {
  const { data } = issuance;
  if (family === 'convertible') {
    return {
      classId: undefined,
      uncertainty: mayAccrueInterest(issuance) ? 'the convertible may have accrued interest' : undefined,
    };
  }
  if (family === 'warrant') {
    const units = unitsOfClasses(
      objectsOf(data, 'exercise_triggers').flatMap(
        (trigger) => textOf(objectOf(trigger, 'conversion_right') ?? {}, 'converts_to_stock_class_id') ?? []
      ),
      context
    );
    return textOf(data, 'quantity_source') === 'INSTRUMENT_FIXED'
      ? units
      : { ...units, uncertainty: 'the instrument does not fix the warrant quantity' };
  }

  const classId = textOf(data, 'stock_class_id');
  const plan = classId === undefined ? context.find('STOCK_PLAN', textOf(data, 'stock_plan_id') ?? '') : undefined;
  if (plan === undefined) return unitsOfClasses(classId === undefined ? [] : [classId], context);
  // A plan can have many classes and many grants, so its classes are read once.
  const units = planUnits.get(plan) ?? unitsOfClasses(textsOf(plan.data, 'stock_class_ids'), context);
  planUnits.set(plan, units);
  return units;
}

function unitsOfClasses(candidates: readonly string[], { splitsOf, anySplits }: UnitsContext): UnitsClass {
  const distinct = new Set(candidates);
  const [first] = distinct;
  const classId = distinct.size === 1 ? first : undefined;
  if (classId !== undefined) {
    return {
      classId,
      uncertainty: splitsOf(classId).hasUnreadable ? 'a split of the class cannot be read' : undefined,
    };
  }
  const mayHaveSplit =
    distinct.size === 0
      ? anySplits
      : [...distinct].some((id) => splitsOf(id).splits.length > 0 || splitsOf(id).hasUnreadable);
  return {
    classId,
    uncertainty: mayHaveSplit ? 'the stock class is not known, so neither are its splits' : undefined,
  };
}
