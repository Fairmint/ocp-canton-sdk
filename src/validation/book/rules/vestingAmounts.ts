import type { Book } from '../book';
import { objectsOf, textOf, unitsOf } from '../records';
import { indexPath, type Reporter } from '../report';
import { hasFraction } from '../splits';
import { partsOf, type SecurityStep, type SecurityTimeline } from '../timeline';
import { absolute, exceeds, formatUnits, largest, ONE, smallest, type Units } from '../units';
import {
  accelerationsOf,
  hasVesting,
  roundingTolerance,
  sharesTaken,
  statedVestings,
  VestedShares,
  type StatedVestings,
} from '../vesting';
import { PORTION_TOLERANCE } from '../vestingGraph';
import { mostVestedByTerms } from '../vestingSchedule';

/**
 * How much vests: explicit vestings against the quantity, accelerations against what is unvested, and exercises against
 * what has vested. Vesting terms give no more than an upper bound, which only exercises are held against.
 */
export function checkVestingAmounts(book: Book, report: Reporter): void {
  for (const security of book.securities.values()) {
    if (security.family === 'convertible') continue;
    const vestings = statedVestings(security.issuance);
    if (vestings !== undefined) checkVestings(security, vestings, book, report);
    else checkTermsQuantity(security, book, report);
    checkAccelerations(security, vestings, book, report);
    // A balance keeps the terms of a larger security, so its terms do not tell what has vested of it.
    const vested = vestings ?? (book.claims.has(security.securityId) ? undefined : mostVestedByTerms(security, book));
    if (vested?.isReadable === true) checkUnvestedExercises(security, vested, report);
  }
}

/** Whether no more than the quantity can vest. A warrant's may be an estimate, and performance units have a target. */
function hasFixedQuantity({ family, issuance }: SecurityTimeline): boolean {
  if (family === 'equity_compensation') return textOf(issuance.data, 'compensation_type') !== 'RSU';
  const source = textOf(issuance.data, 'quantity_source');
  return family !== 'warrant' || source === 'INSTRUMENT_FIXED' || source === 'INSTRUMENT_MAX';
}

function checkVestings(security: SecurityTimeline, vestings: StatedVestings, book: Book, report: Reporter): void {
  const { issuance: record, securityId, issued } = security;
  const securityIds = [securityId];
  const amounts = objectsOf(record.data, 'vestings').map((vesting) => unitsOf(vesting, 'amount'));
  const indexesOf = (matches: (units: Units) => boolean): number[] =>
    amounts.flatMap((units, index) => (units !== undefined && matches(units) ? [index] : []));
  const negative = indexesOf((units) => units < 0n);
  if (negative.length > 0) {
    report.add('negative_quantity', {
      record,
      path: indexPath('vestings', negative),
      message: `${record.subject} has ${negative.length} vesting(s) with a negative amount`,
      securityIds,
      details: { field: 'vestings', indexes: negative },
    });
  }
  const zero = indexesOf((units) => units === 0n);
  if (zero.length > 0) {
    report.add('zero_vesting_amount', {
      record,
      path: indexPath('vestings', zero),
      message: `${record.subject} has ${zero.length} vesting(s) with an amount of zero`,
      securityIds,
      details: { indexes: zero },
    });
  }

  if (!vestings.isReadable || issued === undefined || issued.units < 0n) return;
  const { total } = vestings;
  const difference = total - issued.units;
  const details = { quantity: formatUnits(issued.units), vestings: formatUnits(total) };
  const message = `The vestings of ${record.subject} add up to ${details.vestings}, but its quantity is ${details.quantity}`;
  // Less than a share is the rounding of decimal amounts.
  if (absolute(difference) >= ONE) {
    const excess = hasFixedQuantity(security) ? 'vestings_exceed_quantity' : 'vestings_exceed_uncertain';
    report.add(difference > 0n ? excess : 'vestings_below_quantity', { record, message, securityIds, details });
  }

  // Nothing tells which path was taken, so the vestings may be those of any.
  const totals = book.vestingGraphOf(textOf(record.data, 'vesting_terms_id'))?.totals ?? [];
  const shares = totals.map(({ portion }) => portion * Number(issued.units));
  if (totals.length === 0 || !shares.every(Number.isFinite)) return;
  const byTerms = totals
    .map(({ quantity }, index) => BigInt(Math.round(shares[index] ?? 0)) + quantity)
    .reduce((a, b) => (absolute(b - total) < absolute(a - total) ? b : a));
  // Rounded decimal portions miss the whole of a large security by several shares.
  if (absolute(byTerms - total) < largest([ONE, BigInt(Math.round(Number(issued.units) * PORTION_TOLERANCE))])) return;
  const closest = totals.length > 1 ? ' on the path that comes closest' : '';
  report.add('vestings_and_terms_differ', {
    record,
    message: `The vestings of ${record.subject} add up to ${details.vestings}, but its vesting terms vest ${formatUnits(byTerms)}${closest}`,
    securityIds,
    details: { ...details, terms: formatUnits(byTerms) },
  });
}

function checkTermsQuantity(security: SecurityTimeline, book: Book, report: Reporter): void {
  const { issuance: record, securityId, issued } = security;
  const best = book.vestingGraphOf(textOf(record.data, 'vesting_terms_id'))?.best;
  // A balance keeps the terms of a larger security.
  if (best === undefined || issued === undefined || book.claims.has(securityId) || !hasFixedQuantity(security)) return;
  if (best.quantity <= issued.units) return;
  report.add('vesting_terms_exceed_quantity', {
    record,
    message: `The vesting terms of ${record.subject} vest ${formatUnits(best.quantity)} shares, but its quantity is ${formatUnits(issued.units)}`,
    securityIds: [securityId],
    details: { quantity: formatUnits(issued.units), terms: formatUnits(best.quantity) },
  });
}

/** Whether the issued quantity or the step's is in units that the book may not explain, or is stated more than once. */
function isInDoubt(security: SecurityTimeline, { event, date, uncertainty }: SecurityStep, book: Book): boolean {
  const { family, securityId, classId, splits } = security;
  // The timeline moves a record of no known day, or from before the issuance, and a split may lie in between.
  if (event.record.date !== date && splits.splits.length > 0) return true;
  if (family !== 'warrant') return uncertainty !== undefined;
  // What a warrant has left can be uncertain although what it was issued for is not.
  const isRepeated = (book.issuances.get(securityId)?.length ?? 0) > 1;
  return isRepeated || (classId === undefined && book.ofType('TX_STOCK_CLASS_SPLIT').length > 0);
}

const movedUnits = ({ event }: SecurityStep): Units => event.quantity?.units ?? 0n;

function checkAccelerations(
  security: SecurityTimeline,
  vestings: StatedVestings | undefined,
  book: Book,
  report: Reporter
): void {
  const { securityId, issuance, issued, issuedOn, splits } = security;
  const securityIds = [securityId];
  const accelerations = accelerationsOf(security);
  const [first] = accelerations;
  if (first === undefined) return;
  if (!hasVesting(issuance)) {
    for (const { event } of accelerations) {
      report.add('acceleration_on_fully_vested', {
        record: event.record,
        message: `${event.record.subject} accelerates ${securityId}, which has no vesting and so was fully vested when issued`,
        securityIds,
      });
    }
    return;
  }

  if (issued === undefined || issued.units < 0n || splits.hasUnreadable) return;
  const accelerate = partsOf(issued.units, splits, issuedOn);
  // The terms of a grant or warrant may not have been adjusted for any split. Stock is always split.
  const unadjusted = security.family === 'stock' ? 0n : issued.units;
  // What was accelerated before, as stated and in the units of the day.
  let [stated, least, day] = [0n, 0n, first.date];
  let sameDay = { date: '', units: 0n };
  let excessOfAll = 0n;
  const unitsOn = (on: string): number[] => [splits.countBefore(on), splits.countThrough(on)];
  for (const [index, step] of accelerations.entries()) {
    const { date, event } = step;
    const units = movedUnits(step);
    const { whole, excess } = accelerate(units, date);
    excessOfAll += excess;
    const quantity = largest([whole, unadjusted]);
    if (date !== day) {
      // What was accelerated on the day of a split may be in the units from before it.
      least = smallest(unitsOn(day).map((from) => splits.scale(least, from, splits.countThrough(date))));
      day = date;
    }
    const tolerance = roundingTolerance(security, quantity, units, vestings?.total ?? 0n);
    if (sameDay.date !== date) sameDay = { date, units: 0n };

    // Some sources write the vestings as they stand after the acceleration, so those of its own day do not count
    // against it, and earlier accelerations count once, whether or not the vestings show them.
    const before = (other: string): Units => (vestings?.isReadable === true ? vestings.before(other) : 0n);
    const [byDay, byFirst] = [before(date), before(first.date)];
    // The issuance and its vestings are in the same units, also when it is from the day of a split.
    const unvestedIn = (from: number, to: number): Units => {
      const scaled = (part: Units): Units => splits.scale(part, from, to);
      return scaled(issued.units) - largest([scaled(byDay) + sameDay.units, scaled(byFirst) + least]);
    };
    const most = largest([
      ...unitsOn(issuedOn).flatMap((from) => unitsOn(date).map((to) => unvestedIn(from, to))),
      unadjusted - largest([byDay + sameDay.units, byFirst + stated]),
      0n,
    ]);
    const isTooMuch = exceeds(excess, 0n, tolerance) && exceeds(stated + units, unadjusted, tolerance);
    const isCertain =
      // Each of several accelerations may have been rounded up by less than a share.
      exceeds(excessOfAll, 0n, tolerance * BigInt(index + 1)) &&
      hasFixedQuantity(security) &&
      !isInDoubt(security, step, book) &&
      book.unitsDoubt(security.family, issuedOn, date) === undefined;
    if (isTooMuch || exceeds(units, most, tolerance)) {
      const unvested = isTooMuch ? smallest([most, units - excess]) : most;
      report.add(isTooMuch && isCertain ? 'acceleration_exceeds_quantity' : 'acceleration_exceeds_unvested', {
        record: event.record,
        message: `${event.record.subject} accelerates ${formatUnits(units)} shares of ${securityId}, but at most ${formatUnits(unvested)} were unvested`,
        securityIds,
        details: { quantity: formatUnits(quantity), unvested: formatUnits(unvested), accelerated: formatUnits(units) },
      });
    }
    stated += units;
    least += units;
    sameDay = { date, units: sameDay.units + units };
  }
}

function checkUnvestedExercises(security: SecurityTimeline, vestings: StatedVestings, report: Reporter): void {
  const { family, issuance, splits, securityId } = security;
  if (family !== 'equity_compensation' || issuance.data.early_exercisable === true || splits.hasUnreadable) return;
  const [vestedShares, takenShares] = [new VestedShares(security, vestings), sharesTaken(security)];
  for (const { date, event } of takenShares.steps) {
    // A split may have left the terms of the grant unchanged. What was taken and what had vested are then as stated.
    const [adjusted, unadjusted] = [
      { taken: takenShares.through(date), vested: vestedShares.atMost(date) },
      { taken: takenShares.unadjusted(date), vested: vestedShares.unadjusted(date) },
    ];
    const excess = ({ taken, vested }: typeof adjusted): Units => taken - vested;
    const { taken, vested } = excess(unadjusted) < excess(adjusted) ? unadjusted : adjusted;
    if (!exceeds(taken, vested, hasFraction(taken) || hasFraction(vested) ? ONE : 0n)) continue;
    report.add('exercise_unvested', {
      record: event.record,
      message: `${event.record.subject} brings the shares taken from ${securityId} to ${formatUnits(taken)}, but only ${formatUnits(vested)} had vested and the grant does not say that it is early_exercisable`,
      securityIds: [securityId],
      details: { taken: formatUnits(taken), vested: formatUnits(vested) },
    });
    return;
  }
}
