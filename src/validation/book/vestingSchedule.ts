import type { Book } from './book';
import { compareText } from './collections';
import { addPeriod, parseDate } from './dates';
import { objectOf, objectsOf, textOf, unitsOf } from './records';
import type { SecurityTimeline } from './timeline';
import { ONE, type Units } from './units';
import { StatedVestings } from './vesting';

/** More installments than any real schedule has, so a bad number cannot make this slow. */
const MAX_INSTALLMENTS = 10_000;

/**
 * The most that can have vested by each day under a security's vesting terms, or `undefined` when that cannot be told.
 *
 * Every reading is the one that vests the most and the earliest: all branches count, a relative period ends on the
 * first day of its month, and each tranche is rounded up. So shares over this had not vested under any reading.
 */
export function mostVestedByTerms(security: SecurityTimeline, book: Book): StatedVestings | undefined {
  const { issuance, issued, steps } = security;
  const terms = book.find('VESTING_TERMS', textOf(issuance.data, 'vesting_terms_id') ?? '');
  if (terms === undefined || issued === undefined || issued.units < 0n) return undefined;
  if (book.vestingGraphOf(textOf(terms.data, 'id'))?.best === undefined) return undefined;

  /** The first day on which a vesting record says that a condition was met. */
  const recorded = new Map<string, string>();
  for (const { date, event } of steps) {
    const id = textOf(event.record.data, 'vesting_condition_id');
    if (id !== undefined && !recorded.has(id)) recorded.set(id, date);
  }

  const conditions = new Map(objectsOf(terms.data, 'vesting_conditions').map((c) => [textOf(c, 'id') ?? '', c]));
  const tranches: Array<{ date: string; units: Units }> = [];
  const metOn = new Map<string, string | undefined>();
  let installments = 0;
  /** The conditions whose amount is unknown or that vest in too many installments. */
  const unreadable: string[] = [];

  const countsFrom = (id: string): string | undefined => {
    const trigger = objectOf(conditions.get(id) ?? {}, 'trigger') ?? {};
    return textOf(trigger, 'type') === 'VESTING_SCHEDULE_RELATIVE'
      ? textOf(trigger, 'relative_to_condition_id')
      : undefined;
  };
  const visit = (id: string): void => {
    const condition = conditions.get(id);
    const trigger = objectOf(condition ?? {}, 'trigger') ?? {};
    const days: string[] = [];
    const type = textOf(trigger, 'type');
    // A condition that counts from this one may do so from its first installment, cliff or not.
    const met = [recorded.get(id)];
    if (type === 'VESTING_SCHEDULE_RELATIVE') {
      const from = metOn.get(countsFrom(id) ?? '');
      if (from !== undefined) {
        const period = objectOf(trigger, 'period') ?? {};
        days.push(...installmentDays(from, period));
        met.push(installmentDays(from, { ...period, cliff_installment: 0 })[0]);
      }
    } else if (type === 'VESTING_SCHEDULE_ABSOLUTE') {
      met.push(parseDate(trigger.date));
    }
    const [first] = met.filter((day) => day !== undefined).sort(compareText);
    // A record of a condition that needs none counts too, which can only add to what has vested.
    const extra = type === 'VESTING_SCHEDULE_RELATIVE' ? recorded.get(id) : first;
    if (extra !== undefined) days.push(extra);
    const units = amountOf(condition ?? {}, issued.units);
    if (units === undefined || (installments += days.length) > MAX_INSTALLMENTS) unreadable.push(id);
    else for (const date of days) tranches.push({ date, units });
    metOn.set(id, first);
  };
  for (const id of conditions.keys()) {
    // Those it counts from first, so that a long chain needs no recursion. The graph has no circles.
    const chain: string[] = [];
    for (let next: string | undefined = id; next !== undefined && !metOn.has(next); next = countsFrom(next))
      chain.push(next);
    for (const one of chain.reverse()) visit(one);
  }
  if (unreadable.length > 0) return undefined;
  // This allocation puts what the other tranches round down into the first.
  const [earliest] = tranches.filter(({ units }) => units > 0n).sort((a, b) => compareText(a.date, b.date));
  if (earliest !== undefined && terms.data.allocation_type === 'FRONT_LOADED_TO_SINGLE_TRANCHE') {
    earliest.units += ONE * BigInt(tranches.length);
  }
  return new StatedVestings(tranches, true);
}

function installmentDays(from: string, period: Readonly<Record<string, unknown>>): string[] {
  const { length, occurrences, cliff_installment: cliff } = period;
  if (typeof length !== 'number' || typeof occurrences !== 'number') return [];
  const unit = period.type === 'DAYS' ? 'DAYS' : 'MONTHS';
  const dayOf = (index: number): string | undefined => {
    const day = addPeriod(from, length * index, unit);
    return unit === 'DAYS' || day === undefined ? day : `${day.slice(0, 8)}01`;
  };
  return Array.from({ length: Math.min(occurrences, MAX_INSTALLMENTS + 1) }, (_, index) =>
    dayOf(Math.max(index + 1, typeof cliff === 'number' ? Math.min(cliff, occurrences) : 1))
  ).filter((day) => day !== undefined);
}

function amountOf(condition: Readonly<Record<string, unknown>>, issued: Units): Units | undefined {
  const portion = objectOf(condition, 'portion');
  if (portion === undefined) return unitsOf(condition, 'quantity');
  const [numerator, denominator] = [unitsOf(portion, 'numerator'), unitsOf(portion, 'denominator')];
  if (numerator === undefined || denominator === undefined || denominator === 0n) return undefined;
  // A portion of the remainder is at most the same portion of the whole. Two negative terms make a positive one.
  const sign = denominator < 0n ? -1n : 1n;
  const whole = sign * denominator * ONE;
  return ((issued * sign * numerator + whole - 1n) / whole) * ONE;
}
