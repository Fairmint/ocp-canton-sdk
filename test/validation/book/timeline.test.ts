import { validateOcfBook } from '../../../src';
import { buildBook } from '../../../src/validation/book/book';
import { readRecords } from '../../../src/validation/book/records';
import { Reporter } from '../../../src/validation/book/report';
import type { SecurityTimeline } from '../../../src/validation/book/timeline';
import { formatUnits } from '../../../src/validation/book/units';
import { findings } from './bookFindings';
import {
  authorize,
  definitions,
  exerciseTrigger,
  option,
  optionCancellation,
  optionExercise,
  safe,
  safeTrigger,
  stock,
  stockCancellation,
  stockClass,
  stockPlan,
  stockSplit,
  stockTransfer,
  tx,
  usd,
  vestingStart,
  warrant,
  type OcfJson,
} from './bookFixtures';

const D = '2021-01-01';
const LATER = '2022-01-01';

const forward = (id = 'split', fields: OcfJson = {}): OcfJson[] => [
  stockSplit(id, '2', '1', fields),
  authorize(`auth-${id}`, '20000000', fields),
];
const note = (id: string, overrides: OcfJson = {}): OcfJson =>
  safe(id, { convertible_type: 'NOTE', custom_id: `CN-${id}`, ...overrides });
const convertibleTransfer = (id: string, from: string, amount: string, to: string[], fields: OcfJson = {}): OcfJson =>
  tx('TX_CONVERTIBLE_TRANSFER', id, {
    security_id: from,
    amount: usd(amount),
    resulting_security_ids: to,
    ...fields,
  });
const conversion = (id: string, from: string, to: string[], fields: OcfJson = {}): OcfJson =>
  tx('TX_CONVERTIBLE_CONVERSION', id, {
    security_id: from,
    resulting_security_ids: to,
    reason_text: 'Round',
    trigger_id: 'c1',
    ...fields,
  });
const consolidation = (id: string, from: string[], to: string, fields: OcfJson = {}): OcfJson =>
  tx('TX_STOCK_CONSOLIDATION', id, { security_ids: from, resulting_security_id: to, ...fields });
const reissuance = (id: string, from: string, to: string[], fields: OcfJson = {}): OcfJson =>
  tx('TX_STOCK_REISSUANCE', id, { security_id: from, resulting_security_ids: to, ...fields });
const warrantExercise = (id: string, from: string, to: string[], fields: OcfJson = {}): OcfJson =>
  tx('TX_WARRANT_EXERCISE', id, { security_id: from, resulting_security_ids: to, trigger_id: 't1', ...fields });
const warrantCancellation = (id: string, from: string, quantity: string, fields: OcfJson = {}): OcfJson =>
  tx('TX_WARRANT_CANCELLATION', id, { security_id: from, quantity, reason_text: 'Lapsed', ...fields });

describe('partial exercises', () => {
  const exercised = [
    option('o'),
    optionExercise('x', 'o', '30', ['s']),
    stock('s', { date: D, quantity: '30' }),
    optionExercise('y', 'o', '30', ['t']),
    stock('t', { date: D, quantity: '30' }),
  ];

  it('leave the original security in use until its remainder is gone', () => {
    expect(findings([...exercised, optionCancellation('z', 'o', '40', { date: LATER })])).toEqual([]);
    expect(findings([...exercised, optionCancellation('z', 'o', '39', { date: LATER })])).toEqual([
      'partial_without_balance?',
    ]);
    expect(findings([...exercised, optionCancellation('z', 'o', '41', { date: LATER })])).toEqual(['overdraw']);
  });

  it('count before a cancellation of the same day, whatever the input order', () => {
    expect(findings([optionCancellation('z', 'o', '40'), ...exercised])).toEqual([]);
  });

  it('blame the first over-draw for what follows from it', () => {
    const { violations } = validateOcfBook([
      ...definitions(),
      option('o'),
      optionExercise('x', 'o', '150', ['s']),
      stock('s', { date: D, quantity: '150' }),
      optionExercise('y', 'o', '1', ['t'], { date: LATER }),
      stock('t', { date: LATER, quantity: '1' }),
    ]);
    expect(violations).toMatchObject([
      { rule: 'overdraw', recordIds: ['x'], details: { expected: '100', actual: '150' } },
      { rule: 'overdraw', recordIds: ['y'], details: { expected: '0' }, causedBy: { rule: 'overdraw' } },
    ]);
    expect(violations[0]?.causedBy).toBeUndefined();
  });

  it('make later paperwork suspicious once nothing is left', () => {
    const history = [option('o'), optionExercise('x', 'o', '100', ['s']), stock('s', { date: D })];
    const accept = (date: string) => tx('TX_EQUITY_COMPENSATION_ACCEPTANCE', 'a', { security_id: 'o', date });
    expect(findings([...history, accept(D)])).toEqual([]);
    expect(findings([...history, accept(LATER)])).toEqual(['record_after_end?']);
  });
});

describe('splits', () => {
  it('scale what was issued before them, on every later event', () => {
    const history = [
      stock('s'),
      ...forward(),
      stockTransfer('x', 's', '50', ['t'], { date: LATER, balance_security_id: 'b' }),
      stock('t', { date: LATER, quantity: '50', stakeholder_id: 'bob' }),
    ];
    expect(findings([...history, stock('b', { date: LATER, quantity: '150' })])).toEqual([]);
    expect(findings([...history, stock('b', { date: LATER, quantity: '50' })])).toEqual(['balance_quantity']);
  });

  it('leave securities of other classes, and those issued after them, alone', () => {
    expect(
      findings([
        stockClass('b'),
        ...forward(),
        stock('s', { stock_class_id: 'b' }),
        stockCancellation('x', 's', '100', { date: LATER }),
        stock('t', { date: '2021-01-02' }),
        stockCancellation('y', 't', '100', { date: LATER }),
      ])
    ).toEqual([]);
  });

  it.each([
    ['after the split', '200', []],
    ['before the split', '100', ['split_units_ambiguous?']],
    ['neither', '150', ['stock_partial_without_balance']],
  ])('accept an event of the same day in units from %s', (_name, quantity, expected) => {
    expect(findings([stock('s'), ...forward(), stockCancellation('x', 's', quantity)])).toEqual(expected);
  });

  it('accept a same-day event in old units whose balance is in new ones', () => {
    expect(
      findings([
        stock('s'),
        ...forward(),
        stockCancellation('x', 's', '40', { balance_security_id: 'b' }),
        stock('b', { date: D, quantity: '120' }),
      ])
    ).toEqual(['split_units_ambiguous?']);
  });

  it('accept a lot issued before one reverse split of its day and cancelled in full before another of that day', () => {
    const history = (quantity: string) =>
      findings([
        stock('s', { quantity: '4' }),
        stockSplit('x', '1', '2', { date: '2020-01-01' }),
        stockSplit('y', '1', '4'),
        stockCancellation('c', 's', quantity),
      ]);
    expect(history('2')).toEqual(['split_units_ambiguous?']);
    expect(history('3')).toContain('stock_partial_without_balance');
  });

  it('accept a lot issued on the day of a split in either units', () => {
    const lot = [stock('s', { date: D }), ...forward()];
    expect(findings([...lot, stockCancellation('x', 's', '100', { date: LATER })])).toEqual([]);
    expect(findings([...lot, stockCancellation('x', 's', '200', { date: LATER })])).toEqual(['split_units_ambiguous?']);
    expect(findings([...lot, stockCancellation('x', 's', '300', { date: LATER })])).toEqual(['overdraw']);
  });

  it('may leave a grant or warrant unadjusted, but not a lot of stock', () => {
    const cancel = { date: LATER };
    expect(findings([option('o'), ...forward(), optionCancellation('x', 'o', '100', cancel)])).toEqual([
      'split_units_ambiguous?',
    ]);
    expect(findings([warrant('w'), ...forward(), warrantCancellation('x', 'w', '200', cancel)])).toEqual([]);
    expect(findings([warrant('w'), ...forward(), warrantCancellation('x', 'w', '100', cancel)])).toEqual([
      'split_units_ambiguous?',
    ]);
    expect(findings([stock('s'), ...forward(), stockCancellation('x', 's', '100', cancel)])).toEqual([
      'stock_partial_without_balance',
    ]);
  });

  it('may share a date and have no limit in number', () => {
    const splits = Array.from({ length: 65 }, (_, index) => stockSplit(`split-${index}`, '1', '1'));
    const last = [stockSplit('a', '1', '2'), stockSplit('b', '1', '5')];
    expect(
      findings([stock('s'), ...splits, ...last, stockCancellation('x', 's', '10', { date: LATER })]).filter(
        (rule) => rule !== 'duplicate_split?'
      )
    ).toEqual([]);
  });

  it('may share a day in no known order, which leaves the quantities of that day open', () => {
    const splits = [...forward('x'), stockSplit('y', '3', '1'), authorize('z', '60000000')];
    const quiet = (history: OcfJson[]) =>
      findings(history).filter((rule) => rule !== 'output_after_event?' && rule !== 'same_day_totals_differ?');
    for (const between of ['200', '300']) {
      const cancelled = [stock('s'), ...splits, stockCancellation('c', 's', between)];
      expect(quiet(cancelled)).toEqual(['quantity_mismatch_uncertain?']);
      const issued = [stock('s', { date: D }), ...splits, stockCancellation('c', 's', between, { date: LATER })];
      expect(quiet(issued)).toEqual(['split_units_ambiguous?', 'quantity_mismatch_uncertain?']);
      const balance = [
        stock('s', { quantity: '110' }),
        stockCancellation('c', 's', '10', { date: '2020-06-01', balance_security_id: 'b' }),
        stock('b', { date: D, quantity: between }),
      ];
      expect(quiet([...balance, ...splits])).toEqual(['quantity_mismatch_uncertain?']);
      const sold = [
        stock('s'),
        ...splits,
        stockTransfer('t', 's', '100', ['b'], { date: '2020-06-01' }),
        stock('b', { date: D, quantity: between, stakeholder_id: 'bob' }),
      ];
      expect(quiet(sold)).toEqual(['quantity_mismatch_uncertain?']);
    }
    const later = [stock('s'), ...splits, stockCancellation('c', 's', '200', { date: LATER })];
    expect(findings(later)).toEqual(['stock_partial_without_balance', 'same_day_totals_differ?']);
  });

  it('may leave a grant from the day of an earlier split unadjusted', () => {
    const history = (quantity: string) =>
      findings([
        option('o'),
        ...forward('x', { date: '2020-01-01' }),
        stockSplit('y', '1', '10'),
        optionCancellation('c', 'o', quantity, { date: LATER }),
      ]);
    expect(history('10')).toEqual([]);
    for (const other of ['20', '100', '200']) expect(history(other)).toEqual(['split_units_ambiguous?']);
    expect(history('201')).toEqual(['overdraw']);
  });

  it('may be recorded as a reissuance of every certificate', () => {
    const reissued = (date: string, quantity: string, fields: OcfJson = {}) => [
      stock('s'),
      ...forward(),
      reissuance('r', 's', ['t', 'u'], { date, ...fields }),
      stock('t', { date, quantity }),
      stock('u', { date, quantity }),
      stockCancellation('x', 't', quantity, { date: LATER }),
    ];
    const named = { split_transaction_id: 'split' };
    expect(findings(reissued(D, '100', named))).toEqual([]);
    expect(findings(reissued('2021-02-01', '100', named))).toEqual([]);
    // Prepared before the split takes effect. The new certificates are not scaled once more.
    expect(findings(reissued('2020-12-01', '100', named))).toEqual(['reissuance_split_mismatch']);
    expect(findings(reissued('2021-02-01', '50', named))).toEqual(['reissuance_sum']);
  });

  it('allow rounding by less than a share, only after a split and never silently', () => {
    const lot = [stock('s', { quantity: '101' }), stockSplit('split', '1', '2')];
    const cancel = (quantity: string) => findings([...lot, stockCancellation('x', 's', quantity, { date: LATER })]);
    expect(cancel('50.5')).toEqual([]);
    expect(cancel('50')).toEqual(['split_rounding?']);
    expect(cancel('51')).toEqual(['split_rounding?']);
    expect(cancel('49.5')).toEqual(['stock_partial_without_balance']);
    expect(cancel('51.5')).toEqual(['overdraw']);
    expect(findings([stock('s', { quantity: '50.5' }), stockCancellation('x', 's', '50')])).toEqual([
      'stock_partial_without_balance',
    ]);
  });

  it('with an unreadable ratio make later quantities uncertain', () => {
    expect(
      findings([stock('s'), stockSplit('split', '0', '1'), stockCancellation('x', 's', '70', { date: LATER })])
    ).toEqual(['split_ratio_not_positive', 'quantity_mismatch_uncertain?', 'not_writable?']);
  });

  it('of an unknown class make a grant uncertain, not wrong', () => {
    const plan = stockPlan('wide', { stock_class_ids: ['common', 'b'] });
    const grant = option('o', { stock_plan_id: 'wide', stock_class_id: undefined });
    const cancel = optionCancellation('x', 'o', '70', { date: LATER });
    expect(findings([stockClass('b'), plan, grant, cancel])).toEqual([
      'partial_without_balance?',
      'grant_class_unclear?',
    ]);
    expect(findings([stockClass('b'), plan, grant, cancel, ...forward()])).toEqual([
      'quantity_mismatch_uncertain?',
      'grant_class_unclear?',
      'plan_split_ambiguous?',
    ]);
  });

  it('can ask for an authorization within another window', () => {
    const history = [stockSplit('split', '2', '1'), authorize('a', '20000000', { date: LATER })];
    expect(findings(history)).toEqual(['split_without_authorized_adjustment?']);
    expect(findings(history, { splitAuthorizationWindowDays: 365 })).toEqual([]);
    expect(findings(history, { splitAuthorizationWindowDays: 364 })).toEqual(['split_without_authorized_adjustment?']);

    const sameDay = [stockSplit('split', '2', '1'), authorize('a', '20000000')];
    expect(findings(sameDay, { splitAuthorizationWindowDays: 0 })).toEqual([]);
  });

  it('leave a fraction that is not outstanding once the whole shares are exercised', () => {
    const exercised = (quantity: string) =>
      findings(
        [
          option('o', { quantity: '101', vesting_terms_id: 'terms', expiration_date: '2020-12-31' }),
          vestingStart('vs', 'o'),
          stockSplit('split', '1', '2', { date: '2020-06-01' }),
          optionExercise('x', 'o', quantity, ['s'], { date: '2020-07-01' }),
          stock('s', { date: '2020-07-01', quantity }),
        ],
        { asOf: '2021-01-01' }
      );
    expect(exercised('50')).toEqual([]);
    expect(exercised('49')).toEqual(['expired_outstanding?']);
  });

  it('need no authorization in part of a book, which may lack it', () => {
    expect(findings([stockSplit('split', '2', '1')], { scope: 'partial' })).toEqual([]);
    expect(findings([stockSplit('split', '2', '1')])).toEqual(['split_without_authorized_adjustment?']);
  });
});

describe('warrants', () => {
  it('have no certain quantity after an exercise, because OCF does not record how much was exercised', () => {
    const history = [warrant('w'), warrantExercise('x', 'w', ['s']), stock('s', { date: D, quantity: '40' })];
    expect(findings([...history, warrantCancellation('y', 'w', '60', { date: LATER })])).toEqual([]);
    expect(
      findings([
        ...history,
        warrantExercise('y', 'w', ['t'], { date: LATER }),
        stock('t', { date: LATER, quantity: '60' }),
      ])
    ).toEqual(['warrant_second_exercise?']);
  });

  it('hold no more after an exercise than before it', () => {
    const exercised = (fields: OcfJson, ...later: OcfJson[]) =>
      findings([
        warrant('w', fields),
        warrantExercise('x', 'w', ['s']),
        stock('s', { date: D, quantity: '30' }),
        ...later,
      ]);
    const cancelled = (quantity: string, balance?: string, fields: OcfJson = {}) =>
      exercised(
        fields,
        warrantCancellation('y', 'w', quantity, {
          date: LATER,
          ...(balance === undefined ? {} : { balance_security_id: 'b' }),
        }),
        ...(balance === undefined ? [] : [warrant('b', { date: LATER, quantity: balance })])
      );
    const UNCERTAIN = ['quantity_mismatch_uncertain?'];
    // OCF does not say how many of the 100 were exercised, so any part of them may be left.
    for (const quantity of ['1', '70', '100']) expect(cancelled(quantity)).toEqual([]);
    for (const quantity of ['101', '1050']) expect(cancelled(quantity)).toEqual(UNCERTAIN);
    expect(cancelled('1050', undefined, { quantity_source: 'INSTRUMENT_MAX' })).toEqual(UNCERTAIN);
    expect(cancelled('50', '20')).toEqual([]);
    expect(cancelled('50', '50')).toEqual([]);
    expect(cancelled('50', '51')).toEqual(UNCERTAIN);
    expect(
      exercised(
        {},
        tx('TX_WARRANT_TRANSFER', 'y', {
          security_id: 'w',
          quantity: '1050',
          resulting_security_ids: ['v'],
          date: LATER,
        }),
        warrant('v', { date: LATER, quantity: '1050', stakeholder_id: 'bob' })
      )
    ).toEqual(UNCERTAIN);
  });

  it('hold what splits make of them after an exercise', () => {
    const cancelled = (quantity: string, date = LATER) =>
      findings([
        warrant('w'),
        warrantExercise('x', 'w', ['s']),
        stock('s', { date: D, quantity: '30' }),
        stockSplit('split', '3', '1', { date: '2021-06-01' }),
        authorize('a', '30000000', { date: '2021-06-01' }),
        warrantCancellation('y', 'w', quantity, { date }),
      ]);
    expect(cancelled('300')).toEqual([]);
    expect(cancelled('301')).toEqual(['quantity_mismatch_uncertain?']);
    expect(cancelled('300', '2021-06-01')).toEqual([]);
    expect(cancelled('300', '2021-05-31')).toEqual(['quantity_mismatch_uncertain?']);
  });

  it('may grow by their own terms, but do not shrink', () => {
    const largest = { quantity_source: 'INSTRUMENT_MAX' };
    expect(findings([warrant('w', largest), warrantCancellation('x', 'w', '120')])).toEqual([
      'quantity_mismatch_uncertain?',
    ]);
    expect(findings([warrant('w'), warrantCancellation('x', 'w', '120')])).toEqual(['overdraw']);
    expect(findings([warrant('w'), warrantCancellation('x', 'w', '80')])).toEqual(['partial_without_balance?']);
  });

  it('without a quantity are not compared', () => {
    const open = { quantity: undefined, quantity_source: undefined };
    expect(
      findings([
        warrant('w', open),
        tx('TX_WARRANT_TRANSFER', 'x', { security_id: 'w', quantity: '10', resulting_security_ids: ['v'] }),
        warrant('v', { ...open, date: D, stakeholder_id: 'bob' }),
      ])
    ).toEqual([]);
  });

  it('keep to the triggers of their own issuance', () => {
    const { violations } = validateOcfBook([
      ...definitions(),
      warrant('w'),
      tx('TX_WARRANT_TRANSFER', 'x', { security_id: 'w', quantity: '100', resulting_security_ids: ['v'] }),
      warrant('v', { date: D, stakeholder_id: 'bob', exercise_triggers: [exerciseTrigger('t2')] }),
      warrantExercise('y', 'v', ['s'], { date: LATER }),
      stock('s', { date: LATER, stakeholder_id: 'bob' }),
    ]);
    expect(violations).toMatchObject([{ rule: 'unknown_trigger', details: { predecessorSecurityId: 'w' } }]);
  });
});

describe('convertibles', () => {
  it('compare amounts of principal', () => {
    const history = (balance: string) => [
      safe('c'),
      convertibleTransfer('x', 'c', '40', ['d'], { balance_security_id: 'b' }),
      safe('d', { date: D, investment_amount: usd('40'), stakeholder_id: 'bob' }),
      safe('b', { date: D, investment_amount: usd(balance) }),
    ];
    expect(findings(history('60'))).toEqual([]);
    expect(findings(history('61'))).toEqual(['quantity_mismatch_uncertain?']);
    expect(
      findings([
        safe('c'),
        convertibleTransfer('x', 'c', '40', ['d']),
        safe('d', { date: D, investment_amount: usd('40'), stakeholder_id: 'bob' }),
      ])
    ).toEqual(['partial_without_balance?']);
  });

  it('may transfer more than the principal, as interest or as the price of the sale', () => {
    const transfer = (from: OcfJson, to: OcfJson) => findings([from, convertibleTransfer('x', 'c', '110', ['d']), to]);
    const grown = { date: D, investment_amount: usd('110'), stakeholder_id: 'bob' };
    expect(transfer(safe('c'), safe('d', grown))).toEqual(['quantity_mismatch_uncertain?']);
    expect(transfer(note('c'), note('d', grown))).toEqual(['quantity_mismatch_uncertain?']);
  });

  it('are not summed across currencies', () => {
    expect(
      findings([
        safe('c'),
        convertibleTransfer('x', 'c', '9', ['d'], { amount: { amount: '9', currency: 'EUR' } }),
        safe('d', { date: D, investment_amount: { amount: '7', currency: 'GBP' }, stakeholder_id: 'bob' }),
      ])
    ).toEqual(['convertible_currency_changed?']);
  });

  it('may convert together into one certificate, whoever held them and whenever they convert', () => {
    const converted = (holder: string, date: string) =>
      findings([
        safe('c'),
        safe('d', { stakeholder_id: holder }),
        conversion('x', 'c', ['s']),
        conversion('y', 'd', ['s'], { date }),
        stock('s', { date: D }),
      ]);
    expect(converted('alice', D)).toEqual(['successor_shared?']);
    // Affiliates may hold through one of them.
    expect(converted('bob', D)).toEqual(['successor_shared?', 'output_other_holder?']);
    expect(converted('alice', '2020-12-31')).toEqual(['successor_shared?']);
    expect(converted('alice', '2020-12-01')).toEqual(['output_after_event?', 'successor_shared?']);
  });

  it('may state a converted quantity that is no amount of principal', () => {
    const converted = (quantity: string, more: OcfJson[] = [], fields: OcfJson = {}) =>
      findings([
        safe('c'),
        conversion('x', 'c', ['s'], { quantity_converted: quantity, ...fields }),
        stock('s', { date: D }),
        ...more,
      ]);
    expect(converted('2')).toEqual(['quantity_mismatch_uncertain?']);
    // One unit is the whole note, unless some of it is left.
    expect(converted('1')).toEqual([]);
    const rest = safe('b', { date: D, investment_amount: usd('50') });
    expect(converted('1', [rest], { balance_security_id: 'b' })).toEqual(['quantity_mismatch_uncertain?']);
    expect(converted('1', [conversion('y', 'c', ['t'], { date: LATER }), stock('t', { date: LATER })])).toEqual([
      'two_terminal_events',
    ]);
    // One share of stock is one share.
    expect(
      findings([
        stock('p'),
        tx('TX_STOCK_CONVERSION', 'x', { security_id: 'p', quantity_converted: '1', resulting_security_ids: ['s'] }),
        stock('s', { date: D, quantity: '1' }),
      ])
    ).toEqual(['stock_partial_without_balance']);
  });
});

describe('events of zero', () => {
  it('are not suspicious in a convertible that says what was given instead of money', () => {
    const nothing = { investment_amount: usd('0') };
    expect(findings([safe('c', { ...nothing, consideration_text: 'Services' })])).toEqual([]);
    expect(findings([safe('c', nothing)])).toEqual(['zero_quantity?']);
    expect(findings([safe('c', { ...nothing, consideration_text: ' ' })])).toContain('zero_quantity?');
    expect(findings([warrant('w', { quantity: '0', consideration_text: 'Services' })])).toEqual(['zero_quantity?']);
  });

  it('change nothing and are suspicious only as such', () => {
    const nothing = stockCancellation('x', 's', '0');
    expect(findings([stock('s'), nothing])).toEqual(['zero_quantity?']);
    expect(findings([stock('s'), nothing, stockCancellation('y', 's', '100', { date: LATER })])).toEqual([
      'zero_quantity?',
    ]);
  });
});

describe('large and unusual histories', () => {
  it('consolidate any number of lots, and compare every one', () => {
    const lots = Array.from({ length: 500 }, (_, index) => `lot-${index}`);
    const merged = (quantity: string) => [
      ...lots.map((id) => stock(id, { quantity: '1.5' })),
      consolidation('x', lots, 'all'),
      stock('all', { date: D, quantity }),
    ];
    expect(findings(merged('750'))).toEqual([]);
    expect(findings(merged('748.5'))).toEqual(['consolidation_sum']);
  });

  it('carry any number of vesting tranches', () => {
    const vestings = Array.from({ length: 2_000 }, () => ({ date: D, amount: '1' }));
    expect(findings([stock('s', { quantity: '2000', vestings })])).toEqual([]);
  });

  it('follow very long chains and cycles without recursion', () => {
    const LENGTH = 20_000;
    const chain = Array.from({ length: LENGTH }, (_, index) => [
      stock(`s${index}`, { date: D }),
      reissuance(`r${index}`, `s${index}`, [`s${index + 1}`]),
    ]).flat();
    expect(findings([...chain, stock(`s${LENGTH}`, { date: D })])).toEqual([]);
    const closed = validateOcfBook([
      ...definitions(),
      ...chain,
      stock(`s${LENGTH}`, { date: D }),
      reissuance('last', `s${LENGTH}`, ['s0']),
    ]);
    expect(closed.violations.map(({ rule, securityIds }) => [rule, securityIds.length])).toEqual([
      ['successor_cycle', LENGTH + 1],
    ]);
  });
});

describe('the computed timeline', () => {
  const timelineOf = (securityId: string, history: OcfJson[]): SecurityTimeline => {
    const report = new Reporter();
    const { records } = readRecords([...definitions(), ...history], report);
    const security = buildBook(records, true).securities.get(securityId);
    if (security === undefined) throw new Error(`No security ${securityId}`);
    return security;
  };
  const quantities = (security: SecurityTimeline, dates: string[]) =>
    dates.map((date) => {
      const units = security.quantityOn(date);
      return units === undefined ? undefined : formatUnits(units);
    });

  it('tells what a security holds at the end of any day, in the units of that day', () => {
    const security = timelineOf('o', [
      option('o'),
      ...forward(),
      optionExercise('x', 'o', '20', ['s'], { date: '2020-06-01' }),
      optionExercise('y', 'o', '10', ['t'], { date: '2021-06-01' }),
      optionCancellation('z', 'o', '150', { date: LATER }),
    ]);
    expect(
      quantities(security, [
        '2019-12-31',
        '2020-01-01',
        '2020-06-01',
        '2020-12-31',
        D,
        '2021-06-01',
        '2021-12-31',
        LATER,
      ])
    ).toEqual(['0', '100', '80', '80', '160', '150', '150', '0']);
    expect(security.intervals).toMatchObject([
      { from: '2020-01-01', to: '2020-06-01' },
      { from: '2020-06-01', to: '2021-06-01' },
      { from: '2021-06-01', to: LATER },
      { from: LATER, units: 0n },
    ]);
    expect(security).toMatchObject({ family: 'equity_compensation', classId: 'common', stakeholderId: 'alice' });
    expect(security.end?.event.record.id).toBe('z');
  });

  it('knows no quantity after an unreadable one', () => {
    const security = timelineOf('o', [option('o'), optionExercise('x', 'o', 'some', ['s'])]);
    expect(quantities(security, ['2020-12-31', D])).toEqual(['100', undefined]);
  });

  it('takes the class of a warrant from the stock it converts to', () => {
    const triggers = [exerciseTrigger('t1', 'common'), exerciseTrigger('t2', 'common')];
    expect(timelineOf('w', [warrant('w', { exercise_triggers: triggers })]).classId).toBe('common');
    triggers.push(exerciseTrigger('t3', 'b'));
    expect(timelineOf('w', [warrant('w', { exercise_triggers: triggers })]).classId).toBeUndefined();
    expect(
      timelineOf('c', [safe('c', { conversion_triggers: [safeTrigger('c1', 'common')] })]).classId
    ).toBeUndefined();
  });
});
