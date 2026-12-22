import type { Book } from '../book';
import { compareText, DisjointSets, groupBy } from '../collections';
import type { BookEvent } from '../events';
import { objectOf, objectsOf, textOf, unitsOf, type BookRecord } from '../records';
import { nameSome, type Reporter } from '../report';
import { hasFraction, type Fraction } from '../splits';
import type { SecurityTimeline } from '../timeline';
import { absolute, formatUnits, ONE, sum, type Units } from '../units';

/** What exercises, releases and stock conversions deliver, against the terms of what they take. */
export function checkDerivedOutputs(book: Book, report: Reporter): void {
  const outputs = book.events.filter(
    ({ action, families, resultIds }) =>
      resultIds.length > 0 &&
      (action === 'conversion' ||
        action === 'release' ||
        (action === 'exercise' && families.includes('equity_compensation')))
  );
  for (const event of outputs) checkOutputTerms(event, book, report);
  const adjustments = groupBy(book.ofType('TX_STOCK_CLASS_CONVERSION_RATIO_ADJUSTMENT'), ({ data }) =>
    textOf(data, 'stock_class_id')
  );
  for (const group of settledTogether(outputs, book)) {
    if (group.every(({ action }) => action !== 'conversion')) checkDelivered(group, book, report);
    else if (group.every(({ record }) => record.type === 'TX_STOCK_CONVERSION')) {
      checkConverted(group, adjustments, book, report);
    }
  }
}

/** The events that share a resulting security, which only add up together. */
function settledTogether(events: readonly BookEvent[], book: Book): BookEvent[][] {
  const sets = new DisjointSets<BookEvent>();
  const shared = new Set<BookEvent>();
  for (const event of events) {
    for (const id of event.resultIds) {
      for (const { event: other } of book.claims.get(id) ?? []) {
        if (other !== event) sets.merge(event, other);
        // An event of another kind had a part in the result, so its quantity cannot be compared.
        if (other.action !== event.action && !(isDelivery(other) && isDelivery(event))) shared.add(event);
      }
    }
  }
  const groups = new Map<BookEvent, BookEvent[]>();
  for (const event of events) {
    const root = sets.find(event);
    const group = groups.get(root) ?? [];
    group.push(event);
    groups.set(root, group);
  }
  return [...groups.values()].filter((group) => !group.some((event) => shared.has(event)));
}

const isDelivery = ({ action, families }: BookEvent): boolean =>
  action === 'release' || (action === 'exercise' && families.includes('equity_compensation'));

function checkOutputTerms(event: BookEvent, book: Book, report: Reporter): void {
  const { record, resultIds } = event;
  const [source] = book.effectsOf(event);
  if (source === undefined) return;
  const { security } = source;
  const results = resultIds.flatMap((id) => book.securities.get(id) ?? []);
  const securityIds = (others: readonly SecurityTimeline[]): string[] => [
    security.securityId,
    ...others.map(({ securityId }) => securityId),
  ];

  const strangers = results.filter(
    ({ stakeholderId }) =>
      stakeholderId !== undefined && security.stakeholderId !== undefined && stakeholderId !== security.stakeholderId
  );
  if (strangers.length > 0) {
    report.add('output_other_holder', {
      record,
      message: `${record.subject} on ${security.securityId}, which ${security.stakeholderId} holds, results in a security of ${strangers[0]?.stakeholderId}`,
      securityIds: securityIds(strangers),
      details: { stakeholderId: security.stakeholderId, resultStakeholderIds: strangers.map((s) => s.stakeholderId) },
    });
  }
  if (record.type === 'TX_STOCK_CONVERSION') checkTarget(event, security, results, book, report);
  if (!isDelivery(event)) return;

  if (textOf(security.issuance.data, 'compensation_type') === 'CSAR') {
    report.add('cash_settled_with_securities', {
      record,
      message: `${record.subject} is of the cash-settled ${security.securityId}, but results in ${nameSome(resultIds)}`,
      securityIds: [security.securityId, ...resultIds],
    });
  }
  const others = results.filter((result) => isOtherClass(security, result));
  if (others.length > 0) {
    report.add('output_other_class', {
      record,
      message: `${record.subject} of ${security.securityId}, which is for class ${security.classId}, results in class ${others[0]?.classId}`,
      securityIds: securityIds(others),
      details: { classId: security.classId, resultClassIds: others.map(({ classId }) => classId) },
    });
  }
}

const isOtherClass = (source: SecurityTimeline, { family, classId }: SecurityTimeline): boolean =>
  family === 'stock' && classId !== undefined && source.classId !== undefined && classId !== source.classId;

interface Settlement {
  readonly events: ReadonlyArray<{
    readonly event: BookEvent;
    readonly date: string;
    readonly quantity: Units;
    readonly source: SecurityTimeline;
  }>;
  readonly results: readonly SecurityTimeline[];
  readonly delivered: Units;
  readonly securityIds: readonly string[];
}

/** Events with all their results, or `undefined` when a quantity is missing or not to be trusted. */
function settlementOf(group: readonly BookEvent[], book: Book): Settlement | undefined {
  const events: Array<Settlement['events'][number]> = [];
  for (const event of group) {
    const [effect] = book.effectsOf(event);
    const { quantity } = event;
    if (effect === undefined || quantity === undefined || quantity.units < 0n) return undefined;
    events.push({ event, date: effect.step.date, quantity: quantity.units, source: effect.security });
  }
  const results: SecurityTimeline[] = [];
  for (const id of new Set(group.flatMap(({ resultIds }) => resultIds))) {
    const result = book.securities.get(id);
    if (result?.family !== 'stock' || result.issued === undefined || result.issued.units < 0n) return undefined;
    if (book.issuances.get(id)?.length !== 1) return undefined;
    results.push(result);
  }
  return {
    events,
    results,
    delivered: sum(results.map(({ issued }) => issued?.units ?? 0n)),
    securityIds: [...events.map(({ source }) => source.securityId), ...results.map(({ securityId }) => securityId)],
  };
}

const NET_SETTLEMENT = /\bnet\b|cash-?less|withh|surrender|tax/i;

/** Exercised and released quantities against the stock they result in. */
function checkDelivered(group: readonly BookEvent[], book: Book, report: Reporter): void {
  const settlement = settlementOf(group, book);
  if (settlement === undefined) return;
  const { events, results, delivered, securityIds } = settlement;
  // Shares of another class, or in units that no known split explains, cannot be compared.
  if (results.some((result) => result.splits.hasUnreadable || events.some((e) => isOtherClass(e.source, result))))
    return;

  let [most, least, tolerance]: [Units, Units, Units] = [0n, 0n, 0n];
  for (const { quantity, date } of events) {
    // The quantity may be from before a split of its day, and a grant may not have been adjusted for one at all.
    const readings = [quantity];
    for (const { issuedOn, splits } of results) {
      const through = splits.countThrough(issuedOn);
      readings.push(splits.scale(quantity, splits.countThrough(date), through));
      readings.push(splits.scale(quantity, splits.countBefore(date), through));
    }
    most += readings.reduce((a, b) => (a > b ? a : b));
    least += readings.reduce((a, b) => (a < b ? a : b));
    if (readings.some(hasFraction)) tolerance += ONE;
  }
  if (tolerance === 0n && results.some(({ issued }) => hasFraction(issued?.units ?? 0n))) tolerance = ONE;

  const [first] = events;
  if (first === undefined) return;
  const names = nameSome(group.map(({ record }) => record.subject));
  const finding = {
    record: first.event.record,
    recordIds: group.map(({ record }) => record.id),
    securityIds,
    details: { taken: formatUnits(most), delivered: formatUnits(delivered) },
  };
  if (delivered > most + tolerance) {
    report.add('exercise_output_exceeds', {
      ...finding,
      message: `${names} take ${formatUnits(most)} shares, but result in ${formatUnits(delivered)}`,
    });
    return;
  }
  if (delivered >= least - tolerance) return;
  // Shares are withheld for tax on a release, and an appreciation right delivers only the gain.
  const isPlainExercise = events.every(
    ({ event, source }) =>
      event.action === 'exercise' &&
      (textOf(source.issuance.data, 'compensation_type') ?? 'OPTION').startsWith('OPTION') &&
      !NET_SETTLEMENT.test(textOf(event.record.data, 'consideration_text') ?? '')
  );
  if (!isPlainExercise) return;
  report.add('exercise_output_less', {
    ...finding,
    message: `${names} take ${formatUnits(least)} shares, but result in only ${formatUnits(delivered)}`,
  });
}

/** The one ratio right of a class, with the class it names. */
function ratioRightOf(stockClass: BookRecord): { targetId: string; ratio: Fraction } | undefined {
  const [right, ...others] = objectsOf(stockClass.data, 'conversion_rights');
  if (right === undefined || others.length > 0 || right.converts_to_future_round === true) return undefined;
  const targetId = textOf(right, 'converts_to_stock_class_id');
  const ratio = ratioOf(objectOf(right, 'conversion_mechanism'));
  return targetId === undefined || ratio === undefined ? undefined : { targetId, ratio };
}

function ratioOf(mechanism: Readonly<Record<string, unknown>> | undefined): Fraction | undefined {
  const ratio = objectOf(mechanism ?? {}, 'ratio');
  const [numerator, denominator] = [unitsOf(ratio ?? {}, 'numerator'), unitsOf(ratio ?? {}, 'denominator')];
  return numerator === undefined || denominator === undefined || numerator <= 0n || denominator <= 0n
    ? undefined
    : [numerator, denominator];
}

function checkConverted(
  group: readonly BookEvent[],
  adjustments: ReadonlyMap<string, readonly BookRecord[]>,
  book: Book,
  report: Reporter
): void {
  const [event] = group;
  const [effect] = event === undefined ? [] : book.effectsOf(event);
  if (event === undefined || effect === undefined) return;
  const { classId } = effect.security;
  const stockClass = classId === undefined ? undefined : book.find('STOCK_CLASS', classId);
  if (stockClass === undefined || classId === undefined) return;
  const right = ratioRightOf(stockClass);
  const settlement = settlementOf(group, book);
  if (right === undefined || settlement === undefined) return;
  const { events, results, delivered, securityIds } = settlement;
  const [{ date } = { date: '' }] = events;
  if (events.some((other) => other.source.classId !== classId || other.date !== date)) return;
  if (results.some((result) => result.classId !== right.targetId || result.issuedOn !== date)) return;

  const converted = sum(events.map(({ quantity }) => quantity));
  // Fractions are rounded per certificate or per holder, up or down.
  const tolerance = ONE * BigInt(events.length + results.length);
  const ratios = ratiosInForce(right, classId, adjustments.get(classId) ?? [], date, book);
  const expected = ratios.map(([numerator, denominator]) => (converted * numerator) / denominator);
  if (expected.some((shares) => absolute(shares - delivered) < tolerance)) return;
  const [byDefault = 0n] = expected;
  report.add('stock_conversion_ratio', {
    record: event.record,
    message:
      `${event.record.subject} converts ${formatUnits(converted)} shares of ${classId} into ${formatUnits(delivered)}, ` +
      `but the ratio in force gives ${formatUnits(byDefault)}`,
    recordIds: group.map(({ record }) => record.id),
    securityIds,
    details: { converted: formatUnits(converted), expected: formatUnits(byDefault), actual: formatUnits(delivered) },
  });
}

/**
 * The ratios that may be in force on a date, the likeliest first: the right's own or the latest adjusted one, scaled by
 * the splits of either class since then, or not scaled where an adjustment is still to be recorded.
 */
function ratiosInForce(
  right: { targetId: string; ratio: Fraction },
  classId: string,
  records: readonly BookRecord[],
  date: string,
  book: Book
): Fraction[] {
  const adjustments = records.flatMap((record) => {
    const ratio = ratioOf(objectOf(record.data, 'new_ratio_conversion_mechanism'));
    return ratio === undefined || record.date === undefined || record.date > date
      ? []
      : [{ ratio, since: record.date }];
  });
  adjustments.sort((a, b) => compareText(a.since, b.since));
  const bases = [{ ratio: right.ratio, since: '' }, ...adjustments];
  const earlier = bases.filter(({ since }) => since < date).slice(-1);
  const sameDay = bases.filter(({ since }) => since === date).reverse();

  const [source, target] = [book.splitsOf(classId), book.splitsOf(right.targetId)];
  return [...sameDay, ...earlier].flatMap(({ ratio, since }) => {
    const factors = (splits: typeof source): Fraction[] => [
      splits.factor(splits.countThrough(since), splits.countThrough(date)),
      splits.factor(splits.countThrough(since), Math.max(splits.countThrough(since), splits.countBefore(date))),
      [1n, 1n],
    ];
    return factors(target).flatMap(([gain, loss]) =>
      factors(source).map(([more, fewer]): Fraction => [ratio[0] * gain * fewer, ratio[1] * loss * more])
    );
  });
}

function checkTarget(
  { record }: BookEvent,
  source: SecurityTimeline,
  results: readonly SecurityTimeline[],
  book: Book,
  report: Reporter
): void {
  const stockClass = book.find('STOCK_CLASS', source.classId ?? '');
  const targets = objectsOf(stockClass?.data ?? {}, 'conversion_rights').map((right) =>
    textOf(right, 'converts_to_stock_class_id')
  );
  // A right without a class, as one into a future round, says nothing about where it leads.
  if (targets.length === 0 || targets.includes(undefined)) return;
  const others = results.filter(
    ({ family, classId }) => family === 'stock' && classId !== undefined && !targets.includes(classId)
  );
  if (others.length === 0) return;
  report.add('stock_conversion_target', {
    record,
    message: `${record.subject} converts class ${source.classId} into class ${others[0]?.classId}, which its conversion rights do not name`,
    securityIds: [source.securityId, ...others.map(({ securityId }) => securityId)],
    details: { targets, resultClassIds: others.map(({ classId }) => classId) },
  });
}
