import {
  acceleration,
  authorize,
  condition,
  exerciseTrigger,
  issuer,
  legend,
  monthsAfter,
  ON_EVENT,
  ON_START,
  option,
  optionCancellation,
  optionExercise,
  poolReturn,
  ratioRight,
  safe,
  safeTrigger,
  stakeholder,
  stock,
  stockClass,
  stockPlan,
  stockSplit,
  stockTransfer,
  tx,
  usd,
  vestingEvent,
  vestingStart,
  vestingTerms,
  warrant,
  type OcfJson,
} from './bookFixtures';

/** The day `days` after 1 January 2020. */
export function day(days: number): string {
  return new Date(Date.UTC(2020, 0, 1) + days * 86_400_000).toISOString().slice(0, 10);
}

const CLASSES = ['common', 'b', 'c', 'd', 'e'];
/** Every class splits this often, far more than any contract version has allowed. */
const SPLITS_PER_CLASS = 70;
const FIRST_SPLIT_DAY = 500;
/** Lots merged in one consolidation. */
const CONSOLIDATED = 1_000;
/** What each holder ends up with in a common class, and in the preferred one. */
const COMMON_PER_HOLDER = 1_500;
const PREFERRED_PER_HOLDER = 12;
const GRANTED_PER_HOLDER = 1_000;
/** The day the pools grow, by which only some holders have a grant. */
const POOL_INCREASE_DAY = 50;

/**
 * A legal book: the same small history for every holder, with the dates and classes varied, next to a history that
 * everyone shares. It must give no finding at all, so it keeps to what OCF's descriptions ask for. Authorizations and
 * pools are exactly as large as they have to be, so that a miscounted share is a finding.
 */
export function largeBook(holders: number): OcfJson[] {
  const holdersOf = (classId: string, startsBefore = Infinity): number =>
    Array.from({ length: holders }, (_, index) => index).filter(
      (index) => classOf(index) === classId && startOf(index) < startsBefore
    ).length;
  const authorized = new Map(
    CLASSES.map((id) => [id, holdersOf(id) * COMMON_PER_HOLDER + (id === 'common' ? CONSOLIDATED : 0)])
  );
  const preferred = holders * PREFERRED_PER_HOLDER;
  const common = [...authorized.values()].reduce((sum, shares) => sum + shares, 0);

  const book: OcfJson[] = [
    issuer({ initial_shares_authorized: `${common + preferred}` }),
    legend('legend'),
    vestingTerms('terms', [
      condition('start', ON_START, ['monthly'], { portion: { numerator: '1', denominator: '4' } }),
      condition('monthly', monthsAfter('start', 1, 12), ['listing'], {
        portion: { numerator: '1', denominator: '48' },
      }),
      condition('listing', ON_EVENT, [], { portion: { numerator: '1', denominator: '2' } }),
    ]),
    ...CLASSES.map((id) => stockClass(id, { initial_shares_authorized: `${authorized.get(id)}` })),
    stockClass('preferred', {
      class_type: 'PREFERRED',
      conversion_rights: [ratioRight('common')],
      board_approval_date: day(0),
      initial_shares_authorized: `${preferred}`,
    }),
    ...CLASSES.map((id) =>
      stockPlan(`plan-${id}`, {
        stock_class_ids: [id],
        default_cancellation_behavior: 'RETURN_TO_POOL',
        initial_shares_reserved: `${holdersOf(id, POOL_INCREASE_DAY) * GRANTED_PER_HOLDER}`,
      })
    ),
    ...CLASSES.map((id) =>
      tx('TX_STOCK_PLAN_POOL_ADJUSTMENT', `pool-${id}`, {
        stock_plan_id: `plan-${id}`,
        shares_reserved: `${holdersOf(id) * GRANTED_PER_HOLDER}`,
        date: day(POOL_INCREASE_DAY),
      })
    ),
  ];

  for (let index = 0; index < SPLITS_PER_CLASS; index += 1) {
    // Forward and reverse splits by turns, so that quantities stay small.
    const forward = index % 2 === 0;
    const factor = forward ? 3 : 1;
    const date = day(FIRST_SPLIT_DAY + index);
    for (const classId of CLASSES) {
      const id = `split-${classId}-${index}`;
      const shares = `${(authorized.get(classId) ?? 0) * factor}`;
      book.push(stockSplit(id, forward ? '3' : '1', forward ? '1' : '3', { stock_class_id: classId, date }));
      book.push(authorize(`auth-${id}`, shares, { stock_class_id: classId, date }));
    }
    book.push(
      tx('TX_ISSUER_AUTHORIZED_SHARES_ADJUSTMENT', `auth-issuer-${index}`, {
        issuer_id: 'issuer',
        new_shares_authorized: `${common * factor + preferred}`,
        date,
      })
    );
  }

  for (let index = 0; index < holders; index += 1) book.push(...holderHistory(index, holders));

  const lots = Array.from({ length: CONSOLIDATED }, (_, index) => `lot-${index}`);
  book.push(
    ...lots.map((id) => stock(id, { stakeholder_id: 'holder-0', quantity: '1' })),
    tx('TX_STOCK_CONSOLIDATION', 'merge', { security_ids: lots, resulting_security_id: 'merged', date: day(400) }),
    stock('merged', { stakeholder_id: 'holder-0', quantity: `${CONSOLIDATED}`, date: day(400) })
  );
  return book;
}

const classOf = (index: number): string => CLASSES[index % CLASSES.length] ?? 'common';
const startOf = (index: number): number => index % 100;

/** The objects of one holder: grants, vesting, exercises, transfers and conversions on both sides of the splits. */
function holderHistory(index: number, holders: number): OcfJson[] {
  const holder = `holder-${index}`;
  const buyer = `holder-${(index + 1) % holders}`;
  const classId = classOf(index);
  const start = startOf(index);
  const [early, middle, late] = [day(start), day(start + 200), day(1000 + start)];
  const id = (name: string): string => `${name}-${index}`;
  const mine = { stakeholder_id: holder, stock_class_id: classId };
  const grant = { ...mine, stock_plan_id: `plan-${classId}` };
  const laterVesting = { date: day(1500), amount: '600' };
  const preferred = {
    stock_class_id: 'preferred',
    quantity: `${PREFERRED_PER_HOLDER}`,
    share_numbers_issued: [
      {
        starting_share_number: `${index * PREFERRED_PER_HOLDER + 1}`,
        ending_share_number: `${(index + 1) * PREFERRED_PER_HOLDER}`,
      },
    ],
  };

  return [
    stakeholder(holder),

    stock(id('founder'), {
      ...mine,
      date: early,
      quantity: '900',
      stock_legend_ids: ['legend'],
      vestings: [{ date: middle, amount: '300' }, laterVesting],
    }),
    tx('TX_STOCK_ACCEPTANCE', id('accept'), { security_id: id('founder'), date: middle }),
    // What has vested is sold after all the splits, which cancel out over each pair. The rest is accelerated.
    stockTransfer(id('sale'), id('founder'), '300', [id('sold')], {
      date: late,
      balance_security_id: id('kept'),
    }),
    stock(id('sold'), { ...mine, stakeholder_id: buyer, date: late, quantity: '300' }),
    stock(id('kept'), { ...mine, date: late, quantity: '600', vestings: [laterVesting] }),
    acceleration(id('faster'), id('kept'), '600', { date: day(1250) }),

    option(id('grant'), {
      ...grant,
      date: early,
      quantity: `${GRANTED_PER_HOLDER}`,
      vesting_terms_id: 'terms',
      expiration_date: day(start + 3650),
    }),
    vestingStart(id('vest'), id('grant'), { date: early }),
    vestingEvent(id('listed'), id('grant'), 'listing', { date: day(900) }),
    optionExercise(id('exercise-1'), id('grant'), '250', [id('exercised-1')], { date: middle }),
    stock(id('exercised-1'), { ...mine, date: middle, quantity: '250' }),
    optionExercise(id('exercise-2'), id('grant'), '250', [id('exercised-2')], { date: late }),
    stock(id('exercised-2'), { ...mine, date: late, quantity: '250' }),
    // What an option holder leaves behind: the rest of the grant, cancelled in full and granted again.
    optionCancellation(id('forfeit'), id('grant'), '500', { date: day(1200) }),
    poolReturn(id('returned'), id('grant'), '500', { stock_plan_id: `plan-${classId}`, date: day(1200) }),
    option(id('regrant'), { ...grant, stakeholder_id: buyer, date: day(1200), quantity: '500' }),

    safe(id('safe'), {
      stakeholder_id: holder,
      date: early,
      investment_amount: usd('25000.50'),
      conversion_triggers: [safeTrigger('c1', 'preferred')],
    }),
    tx('TX_CONVERTIBLE_CONVERSION', id('round'), {
      security_id: id('safe'),
      resulting_security_ids: [id('preferred')],
      reason_text: 'Equity financing',
      trigger_id: 'c1',
      date: middle,
    }),
    stock(id('preferred'), { ...preferred, stakeholder_id: holder, date: middle }),
    stockTransfer(id('secondary'), id('preferred'), `${PREFERRED_PER_HOLDER}`, [id('bought')], { date: late }),
    stock(id('bought'), { ...preferred, stakeholder_id: buyer, date: late }),

    warrant(id('warrant'), {
      stakeholder_id: holder,
      date: early,
      exercise_triggers: [exerciseTrigger('w1', classId)],
    }),
    tx('TX_WARRANT_EXERCISE', id('call'), {
      security_id: id('warrant'),
      trigger_id: 'w1',
      resulting_security_ids: [id('called')],
      date: middle,
    }),
    stock(id('called'), { ...mine, date: middle, quantity: '100' }),
  ];
}
