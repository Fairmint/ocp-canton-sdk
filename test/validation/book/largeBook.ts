import {
  authorize,
  exerciseTrigger,
  issuer,
  legend,
  option,
  optionCancellation,
  optionExercise,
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
  vestingTerms,
  warrant,
  type OcfJson,
} from './bookFixtures';

/** The day `days` after 1 January 2020. */
function day(days: number): string {
  return new Date(Date.UTC(2020, 0, 1) + days * 86_400_000).toISOString().slice(0, 10);
}

const CLASSES = ['common', 'b', 'c', 'd', 'e'];
/** Every class splits this often, far more than any contract version has allowed. */
const SPLITS_PER_CLASS = 70;
const FIRST_SPLIT_DAY = 500;
/** Lots merged in one consolidation. */
const CONSOLIDATED = 1_000;

/**
 * A legal book: the same small history for every holder, with the dates and classes varied, next to a history that
 * everyone shares. It must give no finding at all, so it keeps to what OCF's descriptions ask for.
 */
export function largeBook(holders: number): OcfJson[] {
  const book: OcfJson[] = [
    issuer(),
    legend('legend'),
    vestingTerms('terms'),
    ...CLASSES.map((id) => stockClass(id, { initial_shares_authorized: '1000000000' })),
    stockClass('preferred', {
      class_type: 'PREFERRED',
      conversion_rights: [ratioRight('common')],
      board_approval_date: day(0),
    }),
    ...CLASSES.map((id) => stockPlan(`plan-${id}`, { stock_class_ids: [id] })),
  ];

  for (const classId of CLASSES) {
    for (let index = 0; index < SPLITS_PER_CLASS; index += 1) {
      // Forward and reverse splits by turns, so that quantities stay small. The last two fall on one day.
      const forward = index % 2 === 0;
      const date = day(FIRST_SPLIT_DAY + (index === SPLITS_PER_CLASS - 1 ? index - 1 : index));
      const id = `split-${classId}-${index}`;
      book.push(stockSplit(id, forward ? '3' : '1', forward ? '1' : '3', { stock_class_id: classId, date }));
      book.push(authorize(`auth-${id}`, forward ? '3000000000' : '1000000000', { stock_class_id: classId, date }));
    }
  }

  for (let index = 0; index < holders; index += 1) book.push(...holderHistory(index));

  const lots = Array.from({ length: CONSOLIDATED }, (_, index) => `lot-${index}`);
  book.push(
    ...lots.map((id) => stock(id, { stakeholder_id: 'holder-0', quantity: '1' })),
    tx('TX_STOCK_CONSOLIDATION', 'merge', { security_ids: lots, resulting_security_id: 'merged', date: day(400) }),
    stock('merged', { stakeholder_id: 'holder-0', quantity: `${CONSOLIDATED}`, date: day(400) })
  );
  return book;
}

/** Twenty objects of one holder: grants, exercises, transfers and conversions on both sides of the splits. */
function holderHistory(index: number): OcfJson[] {
  const holder = `holder-${index}`;
  const buyer = `holder-${Math.max(0, index - 1)}`;
  const classId = CLASSES[index % CLASSES.length] ?? 'common';
  const start = index % 100;
  const [early, middle, late] = [day(start), day(start + 200), day(1000 + start)];
  const id = (name: string): string => `${name}-${index}`;
  const mine = { stakeholder_id: holder, stock_class_id: classId };

  return [
    stakeholder(holder),

    stock(id('founder'), { ...mine, date: early, quantity: '900', stock_legend_ids: ['legend'] }),
    tx('TX_STOCK_ACCEPTANCE', id('accept'), { security_id: id('founder'), date: middle }),
    // Sold in part after all the splits, which cancel out over each pair.
    stockTransfer(id('sale'), id('founder'), '300', [id('sold')], {
      date: late,
      balance_security_id: id('kept'),
    }),
    stock(id('sold'), { ...mine, stakeholder_id: buyer, date: late, quantity: '300' }),
    stock(id('kept'), { ...mine, date: late, quantity: '600' }),

    option(id('grant'), {
      ...mine,
      stock_plan_id: `plan-${classId}`,
      date: early,
      quantity: '1000',
      vesting_terms_id: 'terms',
    }),
    tx('TX_VESTING_START', id('vest'), {
      security_id: id('grant'),
      vesting_condition_id: 'start',
      date: early,
    }),
    optionExercise(id('exercise-1'), id('grant'), '250', [id('exercised-1')], { date: middle }),
    stock(id('exercised-1'), { ...mine, date: middle, quantity: '250' }),
    optionExercise(id('exercise-2'), id('grant'), '250', [id('exercised-2')], { date: late }),
    stock(id('exercised-2'), { ...mine, date: late, quantity: '250' }),
    // What an option holder leaves behind: the rest of the grant, cancelled in full.
    optionCancellation(id('forfeit'), id('grant'), '500', { date: day(1200) }),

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
    stock(id('preferred'), { stakeholder_id: holder, stock_class_id: 'preferred', date: middle, quantity: '12.5' }),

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
