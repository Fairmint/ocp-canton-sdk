import type { Book } from '../book';
import { countPrefix, DisjointSets, pushTo } from '../collections';
import type { BookEvent, EventAction } from '../events';
import { objectOf, textOf, unitsOf } from '../records';
import { nameSome, type Reporter } from '../report';
import { exactly } from '../splits';
import type { SecurityStep, SecurityTimeline } from '../timeline';
import { absolute, formatUnits, largest, ONE, scaleUnits, smallest, sum, type Units } from '../units';
import { hasVesting, roundingTolerance, sharesTaken, statedVestings, VestedShares, type StepTotals } from '../vesting';

/** What a balance or result takes over from its source: the holder, the class, the terms and the vesting. */
export function checkSuccessorTerms(book: Book, report: Reporter): void {
  // Thousands of events can have one source, so what they all need of it is worked out once.
  const known = new Map<SecurityTimeline, SourceTerms>();
  const termsOf = (security: SecurityTimeline): SourceTerms => {
    const terms = known.get(security) ?? sourceTerms(security);
    known.set(security, terms);
    return terms;
  };
  for (const event of book.events) {
    if (event.action === 'consolidation') {
      checkConsolidation(event, book, report);
      continue;
    }
    const [effect] = book.effectsOf(event);
    if (effect === undefined) continue;
    const { security, step } = effect;
    const balance = successorOf(event.balanceId, security, book);
    if (balance !== undefined) {
      checkBalance(event, security, balance, report);
      checkBalanceTerms(event, security, balance, termsOf(security), step.date, report);
    }
    if (event.action === 'transfer') checkTransfer(event, security, book, report);
    if (event.action === 'reissuance') checkReissuance(event, security, book, report);
  }
  for (const handovers of handedOverTogether(book)) checkVestingLost(handovers, termsOf, report);
}

interface SourceTerms {
  /** In date order. */
  readonly repricings: readonly SecurityStep[];
  /** `undefined` when no readable vestings tell. */
  readonly vested: VestedShares | undefined;
  /** What was taken of the vested shares, or `undefined` when unvested ones may have been taken too. */
  readonly taken: StepTotals | undefined;
}

function sourceTerms(source: SecurityTimeline): SourceTerms {
  const vestings = statedVestings(source.issuance);
  return {
    repricings: source.steps.filter(({ event }) => event.action === 'repricing'),
    vested: vestings?.isReadable === true ? new VestedShares(source, vestings) : undefined,
    taken: source.issuance.data.early_exercisable === true ? undefined : sharesTaken(source),
  };
}

/** A successor of the same instrument. Another instrument is reported as a wrong reference. */
function successorOf(id: string | undefined, source: SecurityTimeline, book: Book): SecurityTimeline | undefined {
  const security = id === undefined || id === source.securityId ? undefined : book.securities.get(id);
  return security?.family === source.family ? security : undefined;
}

function differs(a: string | undefined, b: string | undefined): boolean {
  return a !== undefined && b !== undefined && a !== b;
}

function checkBalance(
  { record }: BookEvent,
  source: SecurityTimeline,
  balance: SecurityTimeline,
  report: Reporter
): void {
  const securityIds = [source.securityId, balance.securityId];
  if (differs(source.stakeholderId, balance.stakeholderId)) {
    report.add('balance_other_holder', {
      record,
      message: `${record.subject} leaves the balance of ${source.securityId} with ${balance.stakeholderId}, not with its holder ${source.stakeholderId}`,
      securityIds,
      details: { expected: source.stakeholderId, actual: balance.stakeholderId },
    });
  }
  const [expected, actual] = [source, balance].map(({ issuance }) => textOf(issuance.data, 'stock_class_id'));
  if (differs(expected, actual)) {
    report.add('balance_other_class', {
      record,
      message: `${record.subject} leaves the balance of ${source.securityId}, which is of class ${expected}, in class ${actual}`,
      securityIds,
      details: { expected, actual },
    });
  }
}

const CARRIED_FIELDS = ['compensation_type', 'convertible_type', 'stock_plan_id'] as const;
const PRICE_FIELDS = ['exercise_price', 'base_price'] as const;

function checkBalanceTerms(
  { record }: BookEvent,
  source: SecurityTimeline,
  balance: SecurityTimeline,
  { repricings }: SourceTerms,
  date: string,
  report: Reporter
): void {
  const [from, to] = [source.issuance.data, balance.issuance.data];
  const securityIds = [source.securityId, balance.securityId];
  const fields: string[] = CARRIED_FIELDS.filter((field) => differs(textOf(from, field), textOf(to, field)));
  fields.push(
    ...PRICE_FIELDS.filter(
      (field) => !keepsPrice(field, source, balance, field === 'exercise_price' ? repricings : [], date)
    )
  );
  if (fields.length > 0) {
    report.add('balance_terms_differ', {
      record,
      path: fields.join(','),
      message: `${record.subject} leaves a balance ${balance.securityId} with another ${fields.join(' and ')} than ${source.securityId}`,
      securityIds,
      details: { fields },
    });
  }
  if (textOf(from, 'stock_plan_id') !== undefined && textOf(to, 'stock_plan_id') === undefined) {
    report.add('balance_without_plan', {
      record,
      message: `${record.subject} leaves a balance ${balance.securityId} with no stock plan, although ${source.securityId} has one`,
      securityIds,
      details: { planId: textOf(from, 'stock_plan_id') },
    });
  }
}

/** Splits scale a price, and sources round the scaled one to cents. */
const PRICE_ROUNDING: Units = ONE / 100n;

/** Whether the balance has the price of its source: the issued one or that of a repricing, scaled by splits or not. */
function keepsPrice(
  field: (typeof PRICE_FIELDS)[number],
  source: SecurityTimeline,
  balance: SecurityTimeline,
  repricings: readonly SecurityStep[],
  date: string
): boolean {
  const [issued, carried] = [source, balance].map(({ issuance }) => objectOf(issuance.data, field));
  const actual = unitsOf(carried ?? {}, 'amount');
  // Another currency is a finding of its own.
  if (issued === undefined || actual === undefined || issued.currency !== carried?.currency) return true;

  // The last price before the day, and all of the day itself, because OCF does not order the events of one day.
  const earlier = countPrefix(repricings, (step) => step.date < date);
  const through = countPrefix(repricings, (step) => step.date <= date);
  const prices = earlier > 0 ? [] : [{ units: unitsOf(issued, 'amount'), since: source.issuedOn }];
  for (const { event, date: since } of repricings.slice(Math.max(0, earlier - 1), through)) {
    const repriced = objectOf(event.record.data, 'new_exercise_price');
    if (repriced === undefined || repriced.currency !== issued.currency) return true;
    prices.push({ units: unitsOf(repriced, 'amount'), since });
  }
  return prices.some(({ units, since }) => {
    if (units === undefined || units === actual) return true;
    const { splits } = source;
    // A balance that is issued later may have been adjusted for a split in between.
    return [date, balance.issuedOn].some((day) => {
      const [numerator, denominator] = splits.factor(splits.countThrough(since), splits.countThrough(day));
      if (numerator === denominator) return false;
      return absolute(scaleUnits(units, denominator, numerator) - actual) <= PRICE_ROUNDING;
    });
  });
}

function checkTransfer(event: BookEvent, source: SecurityTimeline, book: Book, report: Reporter): void {
  const { record, resultIds } = event;
  const results = resultIds.flatMap((id) => successorOf(id, source, book) ?? []);
  const others = results.filter(({ classId }) => differs(source.classId, classId));
  if (others.length > 0) {
    report.add('transfer_other_class', {
      record,
      message: `${record.subject} transfers ${source.securityId} of class ${source.classId} into class ${others[0]?.classId}`,
      securityIds: [source.securityId, ...others.map(({ securityId }) => securityId)],
      details: { classId: source.classId, resultClassIds: others.map(({ classId }) => classId) },
    });
  }
  const { stakeholderId } = source;
  if (
    stakeholderId !== undefined &&
    results.length > 0 &&
    results.length === resultIds.length &&
    results.every((result) => result.stakeholderId === stakeholderId)
  ) {
    report.add('transfer_to_self', {
      record,
      message: `${record.subject} transfers ${source.securityId} from ${stakeholderId} to ${stakeholderId}`,
      securityIds: [source.securityId, ...resultIds],
    });
  }
}

function checkReissuance(event: BookEvent, source: SecurityTimeline, book: Book, report: Reporter): void {
  const others = event.resultIds.flatMap((id) => {
    const result = book.securities.get(id);
    return result !== undefined && differs(source.stakeholderId, result.stakeholderId) ? [result] : [];
  });
  if (others.length === 0) return;
  report.add('reissuance_other_holder', {
    record: event.record,
    message: `${event.record.subject} reissues ${source.securityId} of ${source.stakeholderId} to ${nameSome([...new Set(others.flatMap(({ stakeholderId }) => stakeholderId ?? []))])}`,
    securityIds: [source.securityId, ...others.map(({ securityId }) => securityId)],
    details: { stakeholderId: source.stakeholderId, resultStakeholderIds: others.map((other) => other.stakeholderId) },
  });
}

function checkConsolidation(event: BookEvent, book: Book, report: Reporter): void {
  const { record, sourceIds, resultIds } = event;
  const securityIds = [...sourceIds, ...resultIds];
  const securities = securityIds.flatMap((id) => book.securities.get(id) ?? []);
  const holders = [...new Set(securities.flatMap(({ stakeholderId }) => stakeholderId ?? []))];
  const classes = [...new Set(securities.flatMap(({ classId }) => classId ?? []))];
  if (holders.length > 1) {
    report.add('consolidation_mixed_holders', {
      record,
      message: `${record.subject} joins securities of ${holders.length} stakeholders`,
      securityIds,
      details: { stakeholderIds: holders },
    });
  }
  if (classes.length > 1) {
    report.add('consolidation_mixed_classes', {
      record,
      message: `${record.subject} joins securities of ${classes.length} stock classes`,
      securityIds,
      details: { classIds: classes },
    });
  }
}

const HANDS_OVER: ReadonlySet<EventAction> = new Set(['transfer', 'cancellation', 'repurchase', 'reissuance']);

/** An event that leaves successors without vesting. */
interface Handover {
  readonly event: BookEvent;
  readonly source: SecurityTimeline;
  readonly step: SecurityStep;
  readonly unvesting: readonly SecurityTimeline[];
}

/** The events that leave successors without vesting, those together that share one of them. */
function handedOverTogether(book: Book): Handover[][] {
  const handovers = new Map<BookEvent, Handover>();
  const sets = new DisjointSets<BookEvent>();
  const claimants = new Set<BookEvent>();
  const seen = new Set<SecurityTimeline>();
  for (const event of book.events) {
    const [effect] = book.effectsOf(event);
    if (effect === undefined || !HANDS_OVER.has(event.action)) continue;
    const { security: source, step } = effect;
    const { balanceId, resultIds, record } = event;
    const unvesting = [...(balanceId === undefined ? [] : [balanceId]), ...resultIds]
      .flatMap((id) => successorOf(id, source, book) ?? [])
      .filter(({ issuance, issued }) => !hasVesting(issuance) && issued !== undefined);
    if (unvesting.length === 0) continue;
    // The certificates that carry out a split are in other units than their source.
    const isComparable = step.endedBy === undefined && textOf(record.data, 'split_transaction_id') === undefined;
    if (isComparable) handovers.set(event, { event, source, step, unvesting });
    for (const successor of unvesting) {
      // Thousands of events can share one certificate, so its claims are read once.
      if (seen.has(successor)) continue;
      seen.add(successor);
      for (const claim of book.claims.get(successor.securityId) ?? []) {
        claimants.add(claim.event);
        sets.merge(event, claim.event);
      }
    }
  }
  const groups = new Map<BookEvent, BookEvent[]>();
  for (const event of book.events) if (claimants.has(event)) pushTo(groups, sets.find(event), event);
  // What another kind of event brought to a shared certificate is not known.
  return [...groups.values()].flatMap((group) => {
    const all = group.flatMap((event) => handovers.get(event) ?? []);
    return all.length === group.length ? [all] : [];
  });
}

/**
 * Compares what the successors hold as fully vested with what had vested. Only explicit vestings tell how much that is:
 * the schedule of vesting terms is not evaluated.
 */
function checkVestingLost(
  handovers: readonly Handover[],
  termsOf: (security: SecurityTimeline) => SourceTerms,
  report: Reporter
): void {
  const [first] = handovers;
  if (first === undefined || handovers.every(({ source }) => termsOf(source).vested === undefined)) return;
  let vested = 0n;
  for (const handover of handovers) {
    const most = mostVested(handover, termsOf(handover.source), handovers.length > 1);
    if (most === undefined) return;
    vested += most;
  }
  const successors = [...new Set(handovers.flatMap(({ unvesting }) => unvesting))];
  const held = sum(successors.map(({ issued }) => issued?.units ?? 0n));
  if (held <= vested + sum(handovers.map(({ source }) => roundingTolerance(source, held, vested)))) return;
  const sourceIds = handovers.map(({ source }) => source.securityId);
  const leave = handovers.length > 1 ? 'together leave' : 'leaves';
  report.add('successor_vesting_lost', {
    record: first.event.record,
    message:
      `${nameSome(handovers.map(({ event }) => event.record.subject))} ${leave} ${formatUnits(held)} shares fully vested, ` +
      `but at most ${formatUnits(vested)} had vested in ${nameSome(sourceIds)}`,
    recordIds: handovers.map(({ event }) => event.record.id).filter((id) => id !== ''),
    securityIds: [...sourceIds, ...successors.map(({ securityId }) => securityId)],
    details: { held: formatUnits(held), vested: formatUnits(vested) },
  });
}

/** The most fully vested shares that an event can bring to its successors, or `undefined` when nothing tells. */
function mostVested(
  { event, source, step, unvesting }: Handover,
  { vested, taken }: SourceTerms,
  isShared: boolean
): Units | undefined {
  const { splits } = source;
  const { date } = step;
  // Performance units that paid out more than their target, for one, took fewer than the releases state.
  const used = step.uncertainty === undefined ? taken : undefined;
  const left = (most: Units, usedOfThem = 0n): Units => largest([most - usedOfThem, 0n]);
  // An event on the day of a split may be in the units from before it, and a later successor in those after another.
  const byVestings =
    vested === undefined
      ? undefined
      : largest([
          // The terms of a grant or warrant may not have been adjusted for a split.
          source.family === 'stock' ? 0n : left(vested.unadjusted(date), used?.unadjusted(date)),
          ...[
            { units: left(vested.atMost(date), used?.through(date)), from: splits.countThrough(date) },
            { units: left(vested.beforeSplit(date), used?.beforeSplit(date)), from: splits.countBefore(date) },
          ].flatMap(({ units, from }) =>
            unvesting
              .flatMap(({ issuedOn }) => splits.readingsOn(issuedOn, exactly(units), from))
              .map((reading) => reading.units)
          ),
        ]);
  const { quantity, balanceId } = event;
  if (!isShared || quantity === undefined || quantity.units < 0n) return byVestings;
  // Of a shared certificate, an event brings no more than it takes, whether or not all of that had vested.
  const balance = unvesting.find(({ securityId }) => securityId === balanceId);
  const brought = unvesting
    .filter((successor) => successor !== balance)
    .flatMap(({ issuedOn }) => splits.readingsBetween(exactly(quantity.units), date, issuedOn));
  const most = largest(brought.map(({ units }) => units)) + (balance?.issued?.units ?? 0n);
  return byVestings === undefined ? most : smallest([byVestings, most]);
}
