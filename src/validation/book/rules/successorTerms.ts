import type { Book } from '../book';
import { countPrefix } from '../collections';
import type { BookEvent } from '../events';
import { objectOf, textOf, unitsOf } from '../records';
import type { Reporter } from '../report';
import { exactly } from '../splits';
import type { SecurityStep, SecurityTimeline } from '../timeline';
import { formatUnits, largest, ONE, scaleUnits, sum, type Units } from '../units';
import { hasVesting, roundingTolerance, statedVestings, VestedShares } from '../vesting';

/** What a balance or result takes over from its source: the holder, the class, the terms and the vesting. */
export function checkSuccessorTerms(book: Book, report: Reporter): void {
  // Thousands of events can have one source, so what they all need of it is worked out once.
  const terms = new Map<SecurityTimeline, SourceTerms>();
  for (const event of book.events) {
    if (event.action === 'consolidation') {
      checkConsolidation(event, book, report);
      continue;
    }
    const [effect] = book.effectsOf(event);
    if (effect === undefined) continue;
    const { security, step } = effect;
    const source = terms.get(security) ?? sourceTerms(security);
    terms.set(security, source);
    const balance = successorOf(event.balanceId, security, book);
    if (balance !== undefined) {
      checkBalance(event, security, balance, report);
      checkBalanceTerms(event, security, balance, source, step.date, report);
    }
    if (event.action === 'transfer') checkTransfer(event, security, book, report);
    checkVestingLost(event, security, source, step, book, report);
  }
}

interface SourceTerms {
  /** In date order. */
  readonly repricings: readonly SecurityStep[];
  /** `undefined` when no readable vestings tell. */
  readonly vested: VestedShares | undefined;
}

function sourceTerms(source: SecurityTimeline): SourceTerms {
  const vestings = statedVestings(source.issuance);
  return {
    repricings: source.steps.filter(({ event }) => event.action === 'repricing'),
    vested: vestings?.isReadable === true ? new VestedShares(source, vestings) : undefined,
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
    const [numerator, denominator] = splits.factor(splits.countThrough(since), splits.countThrough(date));
    if (numerator === denominator) return false;
    const difference = scaleUnits(units, denominator, numerator) - actual;
    return difference <= PRICE_ROUNDING && difference >= -PRICE_ROUNDING;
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

/**
 * Compares what the successors hold as fully vested with what had vested. Only explicit vestings tell how much that is:
 * the schedule of vesting terms is not evaluated.
 */
function checkVestingLost(
  event: BookEvent,
  source: SecurityTimeline,
  { vested: vestedShares }: SourceTerms,
  step: SecurityStep,
  book: Book,
  report: Reporter
): void {
  const { record, action, balanceId, resultIds } = event;
  if (action !== 'transfer' && action !== 'cancellation' && action !== 'repurchase' && action !== 'reissuance') return;
  // The certificates that carry out a split are in other units than their source.
  if (step.endedBy !== undefined || textOf(record.data, 'split_transaction_id') !== undefined) return;
  if (vestedShares === undefined) return;

  const unvesting = [...(balanceId === undefined ? [] : [balanceId]), ...resultIds]
    .flatMap((id) => successorOf(id, source, book) ?? [])
    .filter(({ issuance, issued }) => !hasVesting(issuance) && issued !== undefined);
  if (unvesting.length === 0) return;
  const held = sum(unvesting.map(({ issued }) => issued?.units ?? 0n));
  // A successor that is dated later may be in the units after a split.
  const { splits } = source;
  const vestedThen = exactly(vestedShares.atMost(step.date));
  const vested = largest(
    unvesting.flatMap(({ issuedOn }) =>
      splits.readingsOn(issuedOn, vestedThen, splits.countThrough(step.date)).map(({ units }) => units)
    )
  );
  if (held <= vested + roundingTolerance(source, held, vested)) return;
  report.add('successor_vesting_lost', {
    record,
    message:
      `${record.subject} leaves ${formatUnits(held)} shares fully vested, ` +
      `but at most ${formatUnits(vested)} had vested in ${source.securityId}`,
    securityIds: [source.securityId, ...unvesting.map(({ securityId }) => securityId)],
    details: { held: formatUnits(held), vested: formatUnits(vested) },
  });
}
