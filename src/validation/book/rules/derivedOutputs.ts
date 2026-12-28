import { soleResults, type Book } from '../book';
import { compareText, countPrefix, DisjointSets, pushTo } from '../collections';
import type { BookEvent } from '../events';
import { objectOf, objectsOf, textOf, unitsOf, type BookRecord } from '../records';
import { nameSome, type Reporter } from '../report';
import { asStated, exactly, hasFraction, type Counting, type Fraction, type RoundedUnits } from '../splits';
import type { SecurityTimeline } from '../timeline';
import { absolute, exceeds, formatUnits, largest, ONE, smallest, sum, type Units } from '../units';

/** What exercises, releases and stock conversions deliver, against the terms of what they take. */
export function checkDerivedOutputs(book: Book, report: Reporter): void {
  const outputs = book.events.filter(
    ({ action, resultIds }) =>
      resultIds.length > 0 && (action === 'conversion' || action === 'release' || action === 'exercise')
  );
  for (const event of outputs) checkOutputTerms(event, book, report);
  const adjustments = readAdjustments(book);
  const origins = new GrantOrigins(book);
  for (const group of settledTogether(outputs, book)) {
    if (group.every(isDelivery)) {
      if (checkDelivered(group, origins, book, report) || group.length < 2) continue;
      // Together they may deliver what they take although one event delivers more to certificates of its own.
      for (const event of group) checkDelivered([event], origins, book, report, soleResults(event, book));
    } else if (group.every(({ record }) => record.type === 'TX_STOCK_CONVERSION')) {
      checkConverted(group, adjustments, book, report);
    }
  }
}

/** The events that share a resulting security, which only add up together. */
function settledTogether(events: readonly BookEvent[], book: Book): BookEvent[][] {
  const sets = new DisjointSets<BookEvent>();
  const mixed = new Set<BookEvent>();
  // Each list of claims is read once, because thousands of events can share one certificate.
  for (const id of new Set(events.flatMap(({ resultIds }) => resultIds))) {
    const [first, ...others] = (book.claims.get(id) ?? []).map(({ event }) => event);
    if (first === undefined) continue;
    for (const other of others) sets.merge(first, other);
    // An event of another kind had a part in the result, so its quantity cannot be compared.
    if (others.some((other) => kindOf(other) !== kindOf(first))) mixed.add(first);
  }
  const mixedRoots = new Set([...mixed].map((event) => sets.find(event)));
  const groups = new Map<BookEvent, BookEvent[]>();
  for (const event of events) {
    const root = sets.find(event);
    if (!mixedRoots.has(root)) pushTo(groups, root, event);
  }
  return [...groups.values()];
}

const kindOf = (event: BookEvent): string => (isDelivery(event) ? 'delivery' : event.record.type);

/** An exercise or release of a stated quantity: that of a warrant has none. */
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

  if (textOf(security.issuance.data, 'compensation_type') === 'CSAR') {
    report.add('cash_settled_with_securities', {
      record,
      message: `${record.subject} is of the cash-settled ${security.securityId}, but results in ${nameSome(resultIds)}`,
      securityIds: [security.securityId, ...resultIds],
    });
  }
  const classId = isDelivery(event) ? security.classId : triggerTarget(event, security, book);
  const others = results.filter((result) => isOtherClass(classId, result));
  if (others.length > 0) {
    report.add('output_other_class', {
      record,
      message: `${record.subject} of ${security.securityId}, which is for class ${classId}, results in class ${others[0]?.classId}`,
      securityIds: securityIds(others),
      details: { classId, resultClassIds: others.map((result) => result.classId) },
    });
  }
}

const isOtherClass = (expected: string | undefined, { family, classId }: SecurityTimeline): boolean =>
  family === 'stock' && classId !== undefined && expected !== undefined && classId !== expected;

/** The class that the trigger of a warrant exercise or convertible conversion names, if it does. */
function triggerTarget({ record }: BookEvent, security: SecurityTimeline, book: Book): string | undefined {
  const trigger = book.triggersOf(security).get(textOf(record.data, 'trigger_id') ?? '') ?? {};
  return textOf(objectOf(trigger, 'conversion_right') ?? {}, 'converts_to_stock_class_id');
}

interface Settlement {
  readonly events: ReadonlyArray<{
    readonly event: BookEvent;
    readonly date: string;
    readonly quantity: Units;
    readonly source: SecurityTimeline;
  }>;
  readonly results: readonly SecurityTimeline[];
  /** Whether something other than stock resulted too, so less stock than was taken is no fault. */
  readonly hasOtherResults: boolean;
  readonly delivered: Units;
  readonly securityIds: readonly string[];
}

/** Events with their results, or `undefined` when a quantity is missing or not to be trusted. */
function settlementOf(
  group: readonly BookEvent[],
  book: Book,
  resultIds: ReadonlySet<string> = new Set(group.flatMap((event) => event.resultIds))
): Settlement | undefined {
  const events: Array<Settlement['events'][number]> = [];
  for (const event of group) {
    const [effect] = book.effectsOf(event);
    const { quantity } = event;
    if (effect === undefined || quantity === undefined || quantity.units < 0n) return undefined;
    events.push({ event, date: effect.step.date, quantity: quantity.units, source: effect.security });
  }
  const results: SecurityTimeline[] = [];
  let hasOtherResults = false;
  for (const id of resultIds) {
    const result = book.securities.get(id);
    // The remainder of a grant, or a warrant, is no delivery. Without it the stock alone may still be too much.
    if (result !== undefined && result.family !== 'stock') {
      hasOtherResults = true;
      continue;
    }
    if (result?.issued === undefined || result.issued.units < 0n) return undefined;
    if (book.issuances.get(id)?.length !== 1) return undefined;
    results.push(result);
  }
  return {
    events,
    results,
    hasOtherResults,
    delivered: sum(results.map(({ issued }) => issued?.units ?? 0n)),
    securityIds: [...events.map(({ source }) => source.securityId), ...results.map(({ securityId }) => securityId)],
  };
}

const NET_SETTLEMENT = /\bnet\b|cash-?less|withh|surrender|tax/i;

type Range = readonly [least: Units, most: Units];

const rangeOf = (readings: readonly RoundedUnits[]): Range => {
  const units = readings.map((reading) => reading.units);
  return [smallest(units), largest(units)];
};

/** What an event may have brought to one of its certificates, in the units of that certificate. */
interface Part {
  readonly range: Range;
  /** How far rounding may have moved the certificate from that. */
  readonly rounding: Units;
}

interface Parts {
  readonly on: string;
  readonly stated: Part;
  /** The same when a split may not have adjusted the grant. */
  readonly unadjusted: Part;
}

const addRanges = (ranges: readonly Range[]): Range => [
  sum(ranges.map(([least]) => least)),
  sum(ranges.map(([, most]) => most)),
];

/** The day a grant was first made: a balance or transferred grant may keep the terms of that day. */
class GrantOrigins {
  private readonly dates = new Map<string, string>();

  constructor(private readonly book: Book) {}

  dateOf(grant: SecurityTimeline): string {
    const path: string[] = [];
    let date = grant.issuedOn;
    let next: SecurityTimeline | undefined = grant;
    while (next !== undefined) {
      const known = this.dates.get(next.securityId);
      date = known ?? next.issuedOn;
      if (known !== undefined) break;
      // Set at once, so that a circle ends here.
      this.dates.set(next.securityId, date);
      path.push(next.securityId);
      next = this.sourceOf(next);
    }
    for (const id of path) this.dates.set(id, date);
    return date;
  }

  private sourceOf({ securityId, family }: SecurityTimeline): SecurityTimeline | undefined {
    const [sourceId] = this.book.claims.get(securityId)?.[0]?.event.sourceIds ?? [];
    const source = sourceId === undefined ? undefined : this.book.securities.get(sourceId);
    return source?.family === family ? source : undefined;
  }
}

/** One in the last decimal place of a fraction, which a source may have rounded there. */
function lastPlaceOf(units: Units): Units {
  if (!hasFraction(units)) return 0n;
  let place = 1n;
  while (units % (place * 10n) === 0n) place *= 10n;
  return place;
}

/** How far a certificate may be from the readings of what an event brings to it. */
function roundingOf(taken: RoundedUnits, readings: readonly RoundedUnits[], held: Units): Units {
  const isScaled = readings.some(({ units, tolerance }) => units !== taken.units || tolerance !== taken.tolerance);
  // Without a split, a certificate that has a fraction itself was not rounded to whole shares.
  if (!isScaled && hasFraction(held)) return lastPlaceOf(taken.units);
  return largest(readings.map(({ tolerance }) => tolerance));
}

/**
 * Exercised and released quantities against the stock they result in, or against only some of it, which may then be
 * less. Returns whether it is more.
 */
function checkDelivered(
  group: readonly BookEvent[],
  origins: GrantOrigins,
  book: Book,
  report: Reporter,
  someResults?: ReadonlySet<string>
): boolean {
  const settlement = settlementOf(group, book, someResults);
  if (settlement === undefined) return false;
  const { events, results, securityIds } = settlement;
  const [first] = events;
  const [firstResult] = results;
  if (first === undefined || firstResult === undefined) return false;
  const partsOfEvents: Parts[][] = [];
  const held = results.map(({ issued, issuedOn }) => ({ on: issuedOn, units: issued?.units ?? 0n }));
  // Performance units may pay out more than their target.
  let doubt = events.every(({ event }) => event.action === 'release')
    ? 'performance units may pay out more than was released'
    : undefined;
  for (const { event, quantity, date, source } of events) {
    // The quantity may be from before a split of its day, and a grant may not have been adjusted for one at all.
    const parts: Parts[] = [];
    const grantedOn = origins.dateOf(source);
    for (const id of event.resultIds) {
      const result = book.securities.get(id);
      if (result?.family !== 'stock' || someResults?.has(id) === false) continue;
      const { splits, issuedOn, issued } = result;
      // Shares of another class, or in units that no known split explains, cannot be compared.
      if (splits.hasUnreadable || isOtherClass(source.classId, result)) return false;
      const taken = { units: quantity, tolerance: hasFraction(quantity) ? ONE : 0n };
      const partFrom = (...days: string[]): Part => {
        const readings = days.flatMap((day) => splits.readingsBetween(taken, day, issuedOn));
        // A split may leave each of several certificates a fraction, even when it leaves none of them all.
        const shares = (event.resultIds.length > 1 ? days : []).flatMap((day) =>
          splits.readingsBetween(exactly(ONE), day, issuedOn)
        );
        const rounding = largest([
          roundingOf(taken, readings, issued?.units ?? 0n),
          ...shares.map(({ tolerance }) => tolerance),
        ]);
        return { range: rangeOf(readings), rounding };
      };
      parts.push({ on: issuedOn, stated: partFrom(date), unadjusted: partFrom(date, grantedOn) });
      const days = [grantedOn, date, issuedOn];
      doubt ??= days.map((day) => splits.doubtOn(day)).find(Boolean) ?? book.unitsDoubt(source.family, ...days);
    }
    if (parts.length === 0) return false;
    partsOfEvents.push(parts);
  }

  const compare = (reading: 'stated' | 'unadjusted', count: Counting) => {
    const [least, most] = addRanges(
      partsOfEvents.map((parts): Range => [
        smallest(parts.map((part) => count(part[reading].range[0], part.on))),
        largest(parts.map((part) => count(part[reading].range[1], part.on))),
      ])
    );
    const delivered = sum(held.map(({ units, on }) => count(units, on)));
    const roundings = [
      ...held.map(({ units, on }) => ({ units: lastPlaceOf(units), on })),
      ...partsOfEvents.flatMap((parts) => parts.map((part) => ({ units: part[reading].rounding, on: part.on }))),
    ];
    // Counting in other units rounds every number down.
    const slack = count === asStated ? 0n : BigInt(2 * roundings.length);
    const tolerance = sum(roundings.map(({ units, on }) => count(units, on))) + slack;
    const units = count === asStated ? '' : `, counted in shares of ${first.date}`;
    const isMore = exceeds(delivered, most, tolerance);
    return { least, most, delivered, units, isMore, isLess: exceeds(least, delivered, tolerance) };
  };
  // Certificates from both sides of a split only add up when they are counted in the same shares.
  const isOneDay = results.every(({ issuedOn }) => issuedOn === firstResult.issuedOn);
  const countingsIn = (...days: string[]): Counting[] =>
    isOneDay ? [asStated] : [asStated, ...firstResult.splits.countingsIn(...days)];
  const comparisons = countingsIn(first.date).map((count) => compare('stated', count));
  const unadjusted = (): typeof comparisons =>
    countingsIn(first.date, origins.dateOf(first.source)).map((count) => compare('unadjusted', count));

  const names = nameSome(group.map(({ record }) => record.subject));
  const findingOf = ({ most, delivered }: (typeof comparisons)[number]) => ({
    record: first.event.record,
    recordIds: group.map(({ record }) => record.id),
    securityIds,
    details: { taken: formatUnits(most), delivered: formatUnits(delivered) },
  });
  const more = comparisons.find(({ isMore }) => isMore);
  if (more !== undefined) {
    const finding = findingOf(more);
    const message = `${names} take ${formatUnits(more.most)} shares, but result in ${formatUnits(more.delivered)}${more.units}`;
    if (!unadjusted().some(({ isMore }) => isMore)) {
      report.add('split_units_ambiguous', {
        ...finding,
        path: 'resulting_security_ids',
        message: `${message}, as if a split had not adjusted the grant`,
      });
    } else if (doubt !== undefined) {
      const details = { check: 'exercise_output_exceeds', uncertainty: doubt, ...finding.details };
      report.add('quantity_mismatch_uncertain', {
        ...finding,
        path: 'exercise_output_exceeds',
        message: `${message} (not certain: ${doubt})`,
        details,
      });
    } else {
      report.add('exercise_output_exceeds', { ...finding, message });
    }
    return true;
  }
  if (someResults !== undefined || settlement.hasOtherResults) return false;
  const less = comparisons.find(({ isLess }) => isLess);
  if (less === undefined) return false;
  // Shares are withheld for tax on a release, and an appreciation right delivers only the gain.
  const isPlainExercise = events.every(
    ({ event, source }) =>
      event.action === 'exercise' &&
      (textOf(source.issuance.data, 'compensation_type') ?? 'OPTION').startsWith('OPTION') &&
      !NET_SETTLEMENT.test(textOf(event.record.data, 'consideration_text') ?? '')
  );
  if (!isPlainExercise) return false;
  const finding = findingOf(less);
  const message = `${names} take ${formatUnits(less.least)} shares, but result in only ${formatUnits(less.delivered)}${less.units}`;
  // After a reverse split, a grant that it did not adjust delivers fewer shares.
  if (!unadjusted().some(({ isLess }) => isLess)) {
    report.add('split_units_ambiguous', {
      ...finding,
      path: 'resulting_security_ids',
      message: `${message}, as if a split had not adjusted the grant`,
    });
    return false;
  }
  report.add('exercise_output_less', { ...finding, message });
  return false;
}

/** A conversion ratio with how its mechanism rounds the shares it gives. */
interface Ratio {
  readonly ratio: Fraction;
  readonly rounding: string | undefined;
}

/** The one ratio right of a class, with the class it names. */
function ratioRightOf(stockClass: BookRecord): (Ratio & { targetId: string }) | undefined {
  const [right, ...others] = objectsOf(stockClass.data, 'conversion_rights');
  if (right === undefined || others.length > 0 || right.converts_to_future_round === true) return undefined;
  const targetId = textOf(right, 'converts_to_stock_class_id');
  const ratio = ratioOf(objectOf(right, 'conversion_mechanism'));
  return targetId === undefined || ratio === undefined ? undefined : { targetId, ...ratio };
}

function ratioOf(mechanism: Readonly<Record<string, unknown>> = {}): Ratio | undefined {
  const ratio = objectOf(mechanism, 'ratio');
  const [numerator, denominator] = [unitsOf(ratio ?? {}, 'numerator'), unitsOf(ratio ?? {}, 'denominator')];
  return numerator === undefined || denominator === undefined || numerator <= 0n || denominator <= 0n
    ? undefined
    : { ratio: [numerator, denominator], rounding: textOf(mechanism, 'rounding_type') };
}

/** Whether shares are what a ratio gives, rounded per certificate or per holder the way the mechanism says. */
function isRounded(delivered: Units, { units, tolerance }: RoundedUnits, rounding: string | undefined, most: Units) {
  const difference = delivered - units;
  // A split in between rounds either way.
  const [below, above] = [rounding === 'CEILING' ? 0n : most, rounding === 'FLOOR' ? 0n : most];
  return (
    difference > -below - tolerance - 1n &&
    difference < above + tolerance + 1n &&
    absolute(difference) < most + tolerance
  );
}

function checkConverted(
  group: readonly BookEvent[],
  adjustments: ReadonlyMap<string, readonly DatedRatio[]>,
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
  if (right === undefined || settlement === undefined || settlement.hasOtherResults) return;
  const { events, results, delivered, securityIds } = settlement;
  const [{ date } = { date: '' }] = events;
  if (events.some((other) => other.source.classId !== classId || other.date !== date)) return;
  const [first] = results;
  if (results.some(({ classId: to, issuedOn }) => to !== right.targetId || issuedOn !== first?.issuedOn)) return;

  const converted = sum(events.map(({ quantity }) => quantity));
  const tolerance = ONE * BigInt(events.length + results.length);
  const ratios = ratiosInForce(right, classId, adjustments.get(classId) ?? [], date, book);
  const expected = ratios.flatMap(({ ratio: [numerator, denominator], rounding }) => {
    const shares = exactly((converted * numerator) / denominator);
    const readings = first === undefined ? [shares] : first.splits.readingsBetween(shares, date, first.issuedOn);
    return readings.map((reading) => ({ reading, rounding }));
  });
  if (expected.some(({ reading, rounding }) => isRounded(delivered, reading, rounding, tolerance))) return;
  const byDefault = expected[0]?.reading.units ?? 0n;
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

interface DatedRatio extends Ratio {
  readonly since: string;
}

/** The adjusted conversion ratios of each class, in date order. */
function readAdjustments(book: Book): Map<string, DatedRatio[]> {
  const adjustments = new Map<string, DatedRatio[]>();
  for (const { data, date } of book.ofType('TX_STOCK_CLASS_CONVERSION_RATIO_ADJUSTMENT')) {
    const [classId, ratio] = [
      textOf(data, 'stock_class_id'),
      ratioOf(objectOf(data, 'new_ratio_conversion_mechanism')),
    ];
    if (classId !== undefined && ratio !== undefined && date !== undefined)
      pushTo(adjustments, classId, { ...ratio, since: date });
  }
  for (const ratios of adjustments.values()) ratios.sort((a, b) => compareText(a.since, b.since));
  return adjustments;
}

/**
 * The ratios that may be in force on a date, the likeliest first: the right's own or the latest adjusted one, scaled by
 * the splits of either class since then, or not scaled where an adjustment is still to be recorded.
 */
function ratiosInForce(
  right: Ratio & { targetId: string },
  classId: string,
  adjustments: readonly DatedRatio[],
  date: string,
  book: Book
): Ratio[] {
  const before = countPrefix(adjustments, ({ since }) => since < date);
  const earlier = adjustments[before - 1] ?? { ...right, since: '' };
  const sameDay = adjustments
    .slice(
      before,
      countPrefix(adjustments, ({ since }) => since <= date)
    )
    .reverse();

  const [source, target] = [book.splitsOf(classId), book.splitsOf(right.targetId)];
  return [...sameDay, earlier].flatMap(({ ratio, rounding, since }) => {
    const factors = (splits: typeof source): Fraction[] => [
      splits.factor(splits.countThrough(since), splits.countThrough(date)),
      splits.factor(splits.countThrough(since), Math.max(splits.countThrough(since), splits.countBefore(date))),
      [1n, 1n],
    ];
    return factors(target).flatMap(([gain, loss]) =>
      factors(source).map(([more, fewer]): Ratio => ({
        ratio: [ratio[0] * gain * fewer, ratio[1] * loss * more],
        rounding,
      }))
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
