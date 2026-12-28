import { validateOcfBook, type OcfBookViolation } from '../../../src';
import { findings } from './bookFindings';
import {
  authorize,
  definitions,
  issuer,
  option,
  optionCancellation,
  optionExercise,
  poolReturn,
  ratioRight,
  stakeholder,
  stock,
  stockCancellation,
  stockClass,
  stockPlan,
  stockRetraction,
  stockSplit,
  stockTransfer,
  tx,
  usd,
  type OcfJson,
} from './bookFixtures';

const D = '2021-01-01';
const LATER = '2022-01-01';

/** The findings on a book whose issuer and definitions are part of the history. */
const violations = (history: OcfJson[], definitionsOf = definitions()): OcfBookViolation[] => [
  ...validateOcfBook([...definitionsOf, ...history]).violations,
];

describe('authorized shares', () => {
  const small = (shares: string) => stockClass('b', { initial_shares_authorized: shares });
  const lot = (id: string, fields: OcfJson = {}) => stock(id, { stock_class_id: 'b', ...fields });
  const raise = (id: string, shares: string, date: string) => authorize(id, shares, { stock_class_id: 'b', date });

  it('are compared over the whole history, with one finding for each time they were exceeded', () => {
    const found = violations([
      small('100'),
      lot('s', { quantity: '150' }),
      lot('t', { quantity: '30', date: '2020-02-01' }),
      raise('a', '200', '2020-06-01'),
      lot('u', { quantity: '30', date: D }),
      stockCancellation('x', 'u', '30', { date: LATER }),
      lot('v', { quantity: '40', date: '2023-01-01' }),
    ]);
    expect(found).toMatchObject([
      {
        rule: 'class_over_authorized',
        subject: 'STOCK_CLASS:b/2020-01-01',
        recordIds: ['iss-s'],
        details: { cured: true, to: '2020-06-01', peakDate: '2020-02-01', total: '180', limit: '100', excess: '80' },
      },
      { subject: 'STOCK_CLASS:b/2021-01-01', details: { to: LATER, excess: '10' } },
      { subject: 'STOCK_CLASS:b/2023-01-01', details: { cured: false, excess: '20' } },
    ]);
  });

  it('may be raised, or freed by a cancellation, on the day of an issuance', () => {
    expect(findings([small('100'), lot('s', { quantity: '150' }), raise('a', '150', '2020-01-01')])).toEqual([]);
    expect(
      findings([small('100'), lot('s'), stockCancellation('x', 's', '100'), lot('t', { quantity: '100', date: D })])
    ).toEqual([]);
  });

  it('take the higher of two numbers of one day, whose order is unknown', () => {
    const history = [small('100'), lot('s', { quantity: '150' })];
    const both = [raise('up', '150', '2020-01-01'), raise('down', '120', '2020-01-01')];
    expect(findings([...history, ...both])).toEqual(['same_day_totals_differ?']);
    expect(findings([...history, ...both.reverse()])).toEqual(['same_day_totals_differ?']);
  });

  it('do not count a transferred lot twice, or a retracted one at all', () => {
    expect(
      findings([
        small('100'),
        lot('s'),
        stockTransfer('x', 's', '100', ['t']),
        lot('t', { stakeholder_id: 'bob', date: D }),
        lot('u'),
        stockRetraction('y', 'u', { date: LATER }),
      ])
    ).toEqual([]);
  });

  it('scale what is outstanding by a split, but not the authorization', () => {
    const history = [small('100'), lot('s'), stockSplit('split', '2', '1', { stock_class_id: 'b' })];
    expect(findings([...history, raise('a', '200', D)])).toEqual([]);
    expect(findings([...history, raise('a', '200', '2021-01-02')])).toEqual(['class_over_authorized?']);
    expect(findings([small('66'), lot('s'), stockSplit('split', '2', '3', { stock_class_id: 'b' })])).toEqual([
      'class_over_authorized?',
    ]);
  });

  it('allow for rounding after a split, but not for a whole share', () => {
    const split = [small('100'), lot('s'), stockSplit('x', '3', '2', { stock_class_id: 'b' }), raise('a', '150', D)];
    expect(findings([...split, lot('t', { quantity: '0.9', date: LATER })])).toEqual([]);
    expect(findings([...split, lot('t', { quantity: '1', date: LATER })])).toEqual(['class_over_authorized?']);
  });

  it('count certificates that were reissued for a split before its day only once', () => {
    const history = (quantity: string) =>
      findings([
        small('100'),
        lot('s'),
        stockSplit('x', '2', '1', { stock_class_id: 'b', date: '2021-01-05' }),
        raise('a', '200', D),
        tx('TX_STOCK_REISSUANCE', 'r', { security_id: 's', resulting_security_ids: ['t'], split_transaction_id: 'x' }),
        lot('t', { date: D, quantity: '200' }),
        // Another split applies to the new certificate as well.
        stockSplit('y', '3', '1', { stock_class_id: 'b', date: '2021-02-01' }),
        raise('c', '600', '2021-02-01'),
        lot('u', { date: LATER, quantity }),
      ]);
    expect(history('0.5')).toEqual(['reissuance_split_mismatch']);
    expect(history('10')).toEqual(['reissuance_split_mismatch', 'class_over_authorized?']);
  });

  it('count certificates that were reissued for a split in the old units until its day', () => {
    const history = (quantity: string) =>
      findings([
        small('100'),
        lot('s'),
        stockSplit('x', '2', '1', { stock_class_id: 'b', date: '2021-02-01' }),
        raise('a', '300', '2021-02-01'),
        tx('TX_STOCK_REISSUANCE', 'r', { security_id: 's', resulting_security_ids: ['t'], split_transaction_id: 'x' }),
        lot('t', { date: D, quantity: '200' }),
        lot('u', { date: '2021-01-20', quantity }),
        tx('TX_STOCK_CANCELLATION', 'c', { security_id: 'u', date: '2021-01-25', quantity, reason_text: 'x' }),
      ]);
    expect(history('0.5')).toEqual(['reissuance_split_mismatch']);
    expect(history('10')).toEqual(['reissuance_split_mismatch', 'class_over_authorized?']);
  });

  it('have no limit when the class is unlimited, until an adjustment sets one', () => {
    const history = [small('UNLIMITED'), lot('s', { quantity: '99999999999' })];
    expect(findings(history)).toEqual([]);
    expect(findings([...history, raise('a', '1000', D)])).toEqual(['class_over_authorized?']);
  });

  it('of the issuer hold for all classes together, each scaled by its own splits', () => {
    const book = (shares: string) =>
      violations(
        [
          stockSplit('split', '2', '1'),
          tx('TX_ISSUER_AUTHORIZED_SHARES_ADJUSTMENT', 'a', { issuer_id: 'issuer', new_shares_authorized: shares }),
          stock('s'),
          lot('t'),
        ],
        [
          issuer({ initial_shares_authorized: '200' }),
          stakeholder('alice'),
          stockClass('common', { initial_shares_authorized: 'NOT APPLICABLE' }),
          stockClass('b', { initial_shares_authorized: 'NOT APPLICABLE' }),
        ]
      );
    expect(book('300')).toEqual([]);
    expect(book('298')).toMatchObject([
      { rule: 'issuer_over_authorized', subject: 'ISSUER:issuer/2021-01-01', details: { total: '300', excess: '2' } },
    ]);
  });

  it('of a class count against the issuer only from the day the class is used', () => {
    const book = (first: string) =>
      violations(
        [
          tx('TX_ISSUER_AUTHORIZED_SHARES_ADJUSTMENT', 'a', { issuer_id: 'issuer', new_shares_authorized: '1500' }),
          stock('s'),
          lot('t', { date: first }),
        ],
        [
          issuer({ initial_shares_authorized: '1000' }),
          stakeholder('alice'),
          stockClass('common', { initial_shares_authorized: '1000' }),
          stockClass('b', { initial_shares_authorized: '500' }),
        ]
      ).map(({ rule, subject }) => [rule, subject]);
    expect(book(D)).toEqual([]);
    expect(book('2020-12-31')).toEqual([['class_authorizations_exceed_issuer', 'ISSUER:issuer/2020-12-31']]);
  });

  it('are not compared in part of a book', () => {
    expect(validateOcfBook([small('1'), lot('s')], { scope: 'partial' }).violations).toEqual([]);
  });
});

describe('stock plan pools', () => {
  const plan = (shares: string, fields: OcfJson = {}) =>
    stockPlan('small', { initial_shares_reserved: shares, default_cancellation_behavior: 'RETURN_TO_POOL', ...fields });
  const grant = (id: string, fields: OcfJson = {}) => option(id, { stock_plan_id: 'small', ...fields });
  const back = (id: string, from: string, quantity: string, fields: OcfJson = {}) =>
    poolReturn(id, from, quantity, { stock_plan_id: 'small', ...fields });

  it('keep counting what was exercised, and grant again what returned', () => {
    const history = [
      plan('100'),
      grant('o'),
      optionExercise('x', 'o', '40', ['s']),
      stock('s', { date: D, quantity: '40' }),
      optionCancellation('y', 'o', '60', { date: LATER }),
      back('r', 'o', '60', { date: LATER }),
    ];
    expect(findings([...history, grant('p', { date: LATER, quantity: '60' })])).toEqual([]);
    expect(findings([...history, grant('p', { date: LATER, quantity: '61' })])).toEqual(['plan_over_reserved?']);
    expect(findings([...history, grant('p', { date: '2021-12-31', quantity: '60' })])).toEqual(['plan_over_reserved?']);
  });

  it('do not count the balance of a grant twice', () => {
    expect(
      findings([
        plan('100'),
        grant('o'),
        optionCancellation('x', 'o', '40', { balance_security_id: 'b' }),
        back('r', 'o', '40'),
        grant('b', { date: D, quantity: '60' }),
        grant('p', { date: LATER, quantity: '40' }),
      ])
    ).toEqual([]);
  });

  it('never get back more than was granted', () => {
    const { violations: found } = validateOcfBook([
      ...definitions(),
      plan('100'),
      grant('o'),
      optionCancellation('x', 'o', '100'),
      back('r', 'o', '100'),
      back('q', 'o', '100', { date: '2021-01-02' }),
      grant('p', { date: LATER, quantity: '150' }),
    ]);
    expect(found).toMatchObject([
      { rule: 'return_exceeds_released', details: { returned: '200', released: '100' } },
      { rule: 'plan_over_reserved', details: { total: '150', limit: '100' } },
    ]);
  });

  it('get back the shares of one cancellation, however often it is recorded', () => {
    const history = (first: string, second: string, returned: string) =>
      findings([
        plan('100'),
        grant('o'),
        optionCancellation('x', 'o', first),
        optionCancellation('y', 'o', second, { date: '2021-01-02' }),
        back('r', 'o', returned, { date: LATER }),
      ]);
    expect(history('100', '100', '100')).toEqual(['two_terminal_events']);
    expect(history('100', '100', '200')).toEqual(['two_terminal_events', 'return_exceeds_released']);
    // A cancellation that names no balance leaves the rest to a later one.
    expect(history('40', '60', '100')).toEqual(['partial_without_balance?']);
    // But no more than that rest.
    expect(history('40', '80', '100')).toEqual(['overdraw', 'partial_without_balance?']);
    expect(history('40', '80', '120')).toEqual(['overdraw', 'return_exceeds_released', 'partial_without_balance?']);
  });

  it('get back no more than the rest, however often its cancellation is recorded and whatever splits follow', () => {
    const history = (returned: string, rest: string, more: OcfJson[] = []) =>
      findings([
        plan('1000'),
        grant('o'),
        optionCancellation('x', 'o', '40'),
        ...more,
        optionCancellation('y', 'o', rest, { date: '2021-03-01' }),
        optionCancellation('z', 'o', rest, { date: '2021-03-02' }),
        back('r', 'o', returned, { date: LATER }),
      ]).filter((finding) => finding === 'return_exceeds_released');
    expect(history('100', '60')).toEqual([]);
    expect(history('160', '60')).toEqual(['return_exceeds_released']);
    // After a 2:1 split, 40 old shares and 120 new ones are 200 new ones.
    const split = [stockSplit('split', '2', '1', { date: '2021-02-01' })];
    expect(history('200', '120', split)).toEqual([]);
    expect(history('320', '120', split)).toEqual(['return_exceeds_released']);
  });

  it('get back the rest when its issuance is retracted', () => {
    const history = (returned: string) =>
      findings([
        plan('1000'),
        stock('s', { stock_plan_id: 'small' }),
        stockCancellation('x', 's', '40'),
        stockRetraction('y', 's', { date: '2021-03-01' }),
        back('r', 's', returned, { date: LATER }),
      ]).filter((finding) => finding.startsWith('return'));
    expect(history('100')).toEqual([]);
    expect(history('101')).toEqual(['return_exceeds_released']);
  });

  it('never get back what was granted only later', () => {
    // The return of 150 takes back the 100 of `o`, and not 50 of `p`, whose shares end in the same certificate.
    const history = (others: string) =>
      findings([
        plan('100'),
        grant('o'),
        back('r', 'o', '150', { date: '2020-02-01' }),
        grant('q', { date: '2020-03-01', quantity: others }),
        grant('p', { date: '2020-04-01' }),
        optionCancellation('y', 'q', others, { date: '2020-04-01' }),
        back('w', 'q', others, { date: '2020-04-01' }),
        optionExercise('e', 'o', '10', ['m']),
        optionExercise('f', 'p', '10', ['m']),
        stock('m', { date: D, quantity: '20' }),
      ]);
    expect(history('100')).toEqual(['return_exceeds_released']);
    expect(history('101').sort()).toEqual(['plan_over_reserved?', 'return_exceeds_released']);
  });

  it('get back a return in full that comes before a split and a later grant', () => {
    const history = (last: string) =>
      findings([
        plan('1000'),
        stock('r', { quantity: '1000', stock_plan_id: 'small' }),
        stockCancellation('x', 'r', '900', { date: '2020-02-01', balance_security_id: 'b' }),
        stock('b', { date: '2020-02-01', quantity: '100', stock_plan_id: 'small' }),
        back('w', 'r', '900', { date: '2020-02-01' }),
        stockSplit('split', '1', '10', { date: '2020-03-01' }),
        stock('p', { date: '2020-04-01', quantity: '5', stock_plan_id: 'small' }),
        tx('TX_STOCK_CONSOLIDATION', 'c', { security_ids: ['b', 'p'], resulting_security_id: 'm' }),
        stock('m', { date: D, quantity: '15' }),
        grant('q', { date: LATER, quantity: last }),
      ]);
    expect(history('85')).toEqual([]);
    expect(history('87')).toEqual(['plan_over_reserved?']);
  });

  it('get cancelled shares back only when the plan does not retire them', () => {
    const history = (behavior: string | undefined) =>
      findings([
        plan('100', { default_cancellation_behavior: behavior }),
        grant('o'),
        optionCancellation('x', 'o', '100'),
        grant('p', { date: LATER }),
      ]);
    expect(history('RETURN_TO_POOL')).toEqual(['cancelled_without_return?']);
    expect(history('DEFINED_PER_PLAN_SECURITY')).toEqual(['cancelled_without_return?']);
    expect(history(undefined)).toEqual(['cancelled_without_return?']);
    expect(history('RETIRE')).toEqual(['plan_over_reserved?']);
    expect(history('HOLD_AS_CAPITAL_STOCK')).toEqual(['plan_over_reserved?']);
  });

  it('get expired grants back even when no event says so', () => {
    const history = (date: string) => [plan('100'), grant('o', { expiration_date: D }), grant('p', { date })];
    expect(findings(history('2021-01-02'))).toEqual([]);
    expect(findings(history(D))).toEqual(['plan_over_reserved?']);
  });

  it('are not cured by a grant that is still to expire', () => {
    const cured = (more: OcfJson[], asOf?: string) => {
      const history = [...definitions(), plan('100'), grant('o', { quantity: '150', expiration_date: LATER }), ...more];
      return validateOcfBook(history, { asOf }).violations.flatMap(({ rule, details }) =>
        rule === 'plan_over_reserved' ? [details.cured] : []
      );
    };
    expect(cured([])).toEqual([false]);
    expect(cured([], LATER)).toEqual([false]);
    // It has expired by the date of the book, or by that of a later record.
    expect(cured([], '2022-01-02')).toEqual([true]);
    expect(cured([stock('s', { date: '2022-01-02' })])).toEqual([true]);
    expect(cured([stock('s', { date: '2022-01-02' })], D)).toEqual([true]);
  });

  it('may receive shares from another plan', () => {
    const history = (to: string) =>
      findings([
        plan('100'),
        stockPlan('old', { initial_shares_reserved: '100' }),
        option('o', { stock_plan_id: 'old' }),
        optionCancellation('x', 'o', '100'),
        poolReturn('r', 'o', '100', { stock_plan_id: to }),
        grant('p', { date: LATER, quantity: '200' }),
      ]);
    expect(history('small')).toEqual([]);
    expect(history('old')).toEqual(['plan_over_reserved?']);
  });

  const adjust = (id: string, shares: string, date: string, fields: OcfJson = {}) =>
    tx('TX_STOCK_PLAN_POOL_ADJUSTMENT', id, { stock_plan_id: 'small', shares_reserved: shares, date, ...fields });

  it('hold what an adjustment says from its day on, up or down', () => {
    const history = (shares: string, date: string) =>
      findings([plan('100'), grant('o', { quantity: '150' }), adjust('a', shares, date)]);
    expect(history('150', '2019-12-31')).toEqual([]);
    expect(history('+0150.0', '2020-01-01')).toEqual([]);
    expect(history('150', '2020-01-02')).toEqual(['plan_over_reserved?']);
    expect(findings([plan('150'), grant('o', { quantity: '150' }), adjust('a', '149', LATER)])).toEqual([
      'plan_over_reserved?',
    ]);
  });

  it('of several classes are checked until one of them splits', () => {
    const history = (date: string) =>
      findings([
        stockClass('b'),
        plan('100', { stock_class_ids: ['common', 'b'] }),
        grant('o', { date, quantity: '101' }),
        stockSplit('split', '1', '2'),
      ]);
    expect(history('2020-12-31').sort()).toEqual(['plan_over_reserved?', 'plan_split_ambiguous?']);
    expect(history(D)).toEqual(['plan_split_ambiguous?']);
  });

  it('scale with the splits of their only class', () => {
    const history = [
      plan('100'),
      grant('o'),
      stockSplit('split', '2', '1'),
      authorize('a', '20000000'),
      optionCancellation('x', 'o', '200', { date: LATER }),
      back('r', 'o', '200', { date: LATER }),
    ];
    expect(findings([...history, grant('p', { date: LATER, quantity: '200' })])).toEqual([]);
    expect(findings([...history, grant('p', { date: LATER, quantity: '202' })])).toEqual(['plan_over_reserved?']);
  });

  describe('of plan stock that was reissued ahead of a split', () => {
    const EARLY = '2021-01-05';
    const SPLIT = '2021-02-01';
    /** 1000 shares, whose new certificate `t` is in the units after the split from its first day. */
    const history = (ratio: [string, string], quantity: string, more: OcfJson[]) =>
      findings([
        plan('1000'),
        stock('s', { quantity: '1000', stock_plan_id: 'small' }),
        stockSplit('split', ...ratio, { date: SPLIT }),
        authorize('a', '20000000', { date: SPLIT }),
        tx('TX_STOCK_REISSUANCE', 'e', {
          security_id: 's',
          resulting_security_ids: ['t'],
          split_transaction_id: 'split',
        }),
        stock('t', { date: D, quantity, stock_plan_id: 'small' }),
        ...more,
      ]).filter((rule) => rule !== 'reissuance_split_mismatch');
    const all = (quantity: string) => stockCancellation('x', 't', quantity, { date: EARLY });

    it('take back after the split what was cancelled before it', () => {
      const returned = (ratio: [string, string], quantity: string, sentBack: string) =>
        history(ratio, quantity, [all(quantity), back('r', 't', sentBack, { date: LATER })]);
      expect(returned(['1', '10'], '100', '100')).toEqual([]);
      expect(returned(['1', '10'], '100', '103')).toEqual(['return_quantity_uncertain?']);
      expect(returned(['2', '1'], '2000', '2000')).toEqual([]);
      expect(returned(['2', '1'], '2000', '2003')).toEqual(['return_exceeds_released']);
    });

    it('count what returned before the split in its units', () => {
      const granted = (ratio: [string, string], quantity: string, half: string, last: string) =>
        history(ratio, quantity, [
          stockCancellation('x', 't', half, { date: EARLY, balance_security_id: 'b' }),
          stock('b', { date: EARLY, quantity: half, stock_plan_id: 'small' }),
          back('r', 't', half, { date: EARLY }),
          grant('p', { date: LATER, quantity: last }),
        ]);
      expect(granted(['1', '10'], '100', '50', '50')).toEqual([]);
      expect(granted(['1', '10'], '100', '50', '52')).toEqual(['plan_over_reserved?']);
      expect(granted(['2', '1'], '2000', '1000', '1000')).toEqual([]);
      expect(granted(['2', '1'], '2000', '1000', '1002')).toEqual(['plan_over_reserved?']);
    });

    it('set free no more than the grant while some are outstanding', () => {
      const returned = (quantity: string) =>
        history(['2', '1'], '2000', [
          stockCancellation('x', 't', '1000', { date: EARLY, balance_security_id: 'b' }),
          stock('b', { date: EARLY, quantity: '1000', stock_plan_id: 'small' }),
          back('r', 't', quantity, { date: EARLY }),
        ]);
      expect(returned('2000')).toEqual(['return_without_cancellation?']);
      expect(returned('2500')).toEqual(['return_exceeds_released']);
    });

    it('take back all of a certificate that also holds shares in the units before it', () => {
      const returned = (held: string, quantity: string) =>
        history(['2', '1'], '2000', [
          stock('u', { quantity: '1000', stock_plan_id: 'small' }),
          tx('TX_STOCK_CONSOLIDATION', 'k', { security_ids: ['t', 'u'], resulting_security_id: 'm' }),
          stock('m', { date: D, quantity: held, stock_plan_id: 'small' }),
          stockCancellation('x', 'm', held, { date: EARLY }),
          back('r', 'm', quantity, { date: LATER }),
        ]).filter((rule) => rule.startsWith('return'));
      expect(returned('2000', '4000')).toEqual([]);
      expect(returned('4000', '4000')).toEqual([]);
      expect(returned('2000', '4500')).toEqual(['return_exceeds_released']);
      expect(returned('4000', '4500')).toEqual(['return_exceeds_released']);
    });

    it('may state a return before the split in the units of either certificate', () => {
      const returned = (from: string, quantity: string) =>
        history(['2', '1'], '2000', [all('2000'), back('r', from, quantity, { date: EARLY })]);
      expect(returned('t', '2000')).toEqual([]);
      expect(returned('s', '1000')).toEqual([]);
      expect(returned('s', '2000')).toEqual(['return_quantity_uncertain?']);
      expect(returned('s', '2005')).toEqual(['return_exceeds_released']);
      const reversed = (quantity: string) =>
        history(['1', '10'], '100', [all('100'), back('r', 't', quantity, { date: EARLY })]);
      expect(reversed('1000')).toEqual(['return_quantity_uncertain?']);
      expect(reversed('1003')).toEqual(['return_exceeds_released']);
    });
  });

  it('may be told of a cancellation in the units of either side of a split', () => {
    const history = (returned: string) =>
      findings([
        option('o'),
        stockSplit('split', '2', '1'),
        authorize('a', '20000000'),
        optionCancellation('x', 'o', '100'),
        poolReturn('r', 'o', returned),
      ]);
    expect(history('100')).toEqual(['split_units_ambiguous?']);
    expect(history('200')).toEqual(['split_units_ambiguous?', 'return_quantity_uncertain?']);
    expect(history('205')).toEqual(['return_exceeds_released', 'split_units_ambiguous?']);
  });

  it('may get back the shares after a split of a grant that kept its terms', () => {
    const history = (parts: Array<[cancelled: string, returned: string]>) =>
      findings([
        option('o'),
        stockSplit('split', '2', '1'),
        authorize('a', '20000000'),
        ...parts.flatMap(([cancelled, returned], index) => {
          const [id, date] = [index === 0 ? 'o' : 'b', `2021-0${index + 2}-01`];
          const isLast = index === parts.length - 1;
          return [
            optionCancellation(`x${index}`, id, cancelled, { date, balance_security_id: isLast ? undefined : 'b' }),
            ...(isLast ? [] : [option('b', { date, quantity: '60' })]),
            poolReturn(`r${index}`, id, returned, { date }),
          ];
        }),
      ]);
    expect(history([['100', '100']])).toEqual(['split_units_ambiguous?']);
    const known = ['split_units_ambiguous?', 'return_quantity_uncertain?'];
    expect(history([['100', '200']])).toEqual(known);
    expect(
      history([
        ['40', '80'],
        ['60', '120'],
      ])
    ).toEqual(known);
    expect(history([['100', '205']])).toEqual(['return_exceeds_released', 'split_units_ambiguous?']);
  });

  it('may get back the shares after the split of the day of a grant that kept its terms', () => {
    const history = (returned: string) =>
      findings([
        option('o', { date: D }),
        stockSplit('split', '2', '1'),
        authorize('a', '20000000'),
        optionCancellation('x', 'o', '100', { date: LATER }),
        poolReturn('r', 'o', returned, { date: LATER }),
      ]);
    expect(history('100')).toEqual([]);
    expect(history('200')).toEqual(['return_quantity_uncertain?']);
    expect(history('205')).toEqual(['return_exceeds_released']);
  });

  it('may get back the shares after a split of a grant whose class is not known', () => {
    const history = (split: string) =>
      findings([
        stockClass('b'),
        stockPlan('wide', { stock_class_ids: ['common', 'b'] }),
        option('o', { stock_plan_id: 'wide', stock_class_id: undefined }),
        optionCancellation('x', 'o', '100'),
        ...(split === ''
          ? []
          : [stockSplit('split', '2', '1', { date: split }), authorize('a', '20000000', { date: split })]),
        poolReturn('r', 'o', '200', { stock_plan_id: 'wide', date: LATER }),
      ]).filter((rule) => rule !== 'plan_split_ambiguous?' && rule !== 'grant_class_unclear?');
    expect(history('2021-01-05')).toEqual(['return_quantity_uncertain?']);
    expect(history('')).toEqual(['return_exceeds_released']);
  });

  it('are checked after a split when the plan lists its one class twice', () => {
    const history = (quantity: string) =>
      findings([
        plan('100', { stock_class_ids: ['common', 'common'] }),
        stockSplit('split', '2', '1', { date: D }),
        authorize('a', '20000000', { date: D }),
        grant('o', { date: LATER, quantity }),
      ]);
    expect(history('200')).toEqual([]);
    expect(history('201')).toEqual(['plan_over_reserved?']);
  });

  it('need not get back the fraction of a share that a reverse split leaves', () => {
    const history = (returned: string) =>
      findings([
        plan('100'),
        grant('o', { quantity: '35' }),
        optionCancellation('x', 'o', '35'),
        stockSplit('split', '1', '10', { date: '2021-01-05' }),
        poolReturn('r', 'o', returned, { date: LATER }),
      ]);
    expect(history('3')).not.toContain('cancelled_without_return?');
    expect(history('2')).toContain('cancelled_without_return?');
  });

  it('miss the return of a single share, also in a class that splits', () => {
    const history = (date: string) =>
      findings([
        plan('1'),
        grant('o', { quantity: '1' }),
        optionCancellation('x', 'o', '1'),
        stockSplit('split', '2', '1', { date: LATER }),
        authorize('a', '20000000', { date: LATER }),
        grant('p', { quantity: '1', date }),
      ]);
    expect(history('2021-02-01')).toEqual(['cancelled_without_return?']);
    expect(history('2020-12-31')).toEqual(['cancelled_without_return?', 'plan_over_reserved?']);
  });

  it('count plan stock, and its repurchase as a return', () => {
    const repurchased = [
      plan('100'),
      stock('s', { stock_plan_id: 'small' }),
      tx('TX_STOCK_REPURCHASE', 'x', { security_id: 's', quantity: '100', price: { amount: '1', currency: 'USD' } }),
    ];
    expect(findings([...repurchased, grant('p', { date: D })])).toEqual([]);
    expect(findings([...repurchased, grant('p', { date: '2020-12-31' })])).toEqual(['plan_over_reserved?']);
  });

  it('take returns in any number of parts and from any security of the chain', () => {
    const history = (last: string) =>
      findings([
        option('o'),
        optionCancellation('x', 'o', '40', { balance_security_id: 'b' }),
        option('b', { date: D, quantity: '60' }),
        optionCancellation('y', 'b', '60', { date: LATER }),
        poolReturn('r', 'o', '40'),
        poolReturn('q', 'b', '20', { date: LATER }),
        poolReturn('p', 'b', last, { date: LATER }),
      ]);
    expect(history('40')).toEqual([]);
    expect(history('41')).toEqual(['return_exceeds_released']);
  });

  describe('of two plans whose grants end in one certificate', () => {
    const plans = (behaviorOfA: string, behaviorOfB: string): OcfJson[] => [
      stockPlan('pa', { initial_shares_reserved: '100', default_cancellation_behavior: behaviorOfA }),
      stockPlan('pb', { initial_shares_reserved: '100', default_cancellation_behavior: behaviorOfB }),
    ];
    const history = (isShared: boolean): OcfJson[] => [
      option('g1', { stock_plan_id: 'pa' }),
      option('g2', { stock_plan_id: 'pb' }),
      optionExercise('e1', 'g1', '100', ['c1']),
      optionExercise('e2', 'g2', '50', [isShared ? 'c1' : 'c2']),
      stock('c1', { date: D, quantity: isShared ? '150' : '100' }),
      ...(isShared ? [] : [stock('c2', { date: D, quantity: '50' })]),
      optionCancellation('x', 'g2', '50', { date: '2021-02-01' }),
    ];
    const poolFindings = (book: OcfJson[]) =>
      violations(book)
        .filter(({ rule }) => rule !== 'successor_shared')
        .map(({ rule, subject }) => `${rule} ${subject}`);

    it('are each counted for themselves', () => {
      for (const [a, b] of [
        ['RETIRE', 'RETURN_TO_POOL'],
        ['RETURN_TO_POOL', 'RETIRE'],
      ] as const) {
        for (const isShared of [true, false]) {
          const again = option('g4', { stock_plan_id: 'pb', quantity: '50', date: '2021-03-01' });
          expect(poolFindings([...plans(a, b), ...history(isShared), again])).toEqual(
            b === 'RETIRE'
              ? ['plan_over_reserved STOCK_PLAN:pb/2021-03-01']
              : ['cancelled_without_return STOCK_PLAN:pb']
          );
        }
      }
    });

    it('get back what is repurchased of the certificate, but no more than it had', () => {
      const repurchased = (quantity: string, granted: string) =>
        poolFindings([
          ...plans('RETURN_TO_POOL', 'RETIRE'),
          ...history(true),
          tx('TX_STOCK_REPURCHASE', 'y', {
            security_id: 'c1',
            quantity: '150',
            price: usd('1'),
            date: '2021-03-01',
          }),
          poolReturn('r', 'c1', quantity, { stock_plan_id: 'pa', date: '2021-03-01' }),
          option('g5', { stock_plan_id: 'pa', quantity: granted, date: '2021-04-01' }),
        ]);
      expect(repurchased('100', '100')).toEqual([]);
      expect(repurchased('100', '101')).toEqual(['plan_over_reserved STOCK_PLAN:pa/2021-04-01']);
      expect(repurchased('500', '151')).toEqual([
        'return_exceeds_released TX_STOCK_PLAN_RETURN_TO_POOL:r',
        'plan_over_reserved STOCK_PLAN:pa/2021-04-01',
      ]);
    });
  });
});

describe('returns to a pool that not every record explains', () => {
  const plans = [
    ...definitions().filter(({ id }) => id !== 'plan'),
    ...['pa', 'pb'].map((id) => stockPlan(id, { default_cancellation_behavior: 'RETURN_TO_POOL' })),
  ];
  const found = (history: OcfJson[]) => violations(history, plans).map(({ rule, severity }) => `${severity} ${rule}`);
  const back = (from: string, quantity: string, plan = 'pa') =>
    poolReturn(`back-${from}`, from, quantity, { stock_plan_id: plan, date: LATER });

  /** Plan stock and stock of another plan or none in one certificate, some of which is bought back. */
  const mixed = (otherPlan: string | undefined, repurchased: string, returns: OcfJson[]) =>
    found([
      stock('r', { stock_plan_id: 'pa' }),
      stock('p', { quantity: '50', stock_plan_id: otherPlan }),
      tx('TX_STOCK_CONSOLIDATION', 'c', { security_ids: ['r', 'p'], resulting_security_id: 'm' }),
      stock('m', { date: D, quantity: '150' }),
      tx('TX_STOCK_REPURCHASE', 'x', {
        security_id: 'm',
        quantity: repurchased,
        price: usd('1'),
        date: LATER,
        balance_security_id: repurchased === '150' ? undefined : 'b',
      }),
      ...(repurchased === '150' ? [] : [stock('b', { date: LATER, quantity: `${150 - Number(repurchased)}` })]),
      ...returns,
    ]);

  it('may name the grant whose shares were cancelled in a mixed certificate', () => {
    expect(mixed(undefined, '150', [back('r', '100')])).toEqual([]);
    expect(mixed(undefined, '40', [back('r', '40')])).toEqual([]);
    expect(mixed('pb', '150', [back('r', '100'), back('p', '50', 'pb')])).toEqual([]);
    expect(mixed(undefined, '150', [back('m', '100')])).toEqual([]);
  });

  it('are still suspicious when the certificate did not set that many free', () => {
    expect(mixed(undefined, '40', [back('r', '100')])).toEqual(['warning return_quantity_uncertain']);
    expect(mixed('pb', '120', [back('r', '100'), back('p', '50', 'pb')])).toEqual([
      'warning return_quantity_uncertain',
      'warning return_quantity_uncertain',
    ]);
  });

  it('are never more than the grant', () => {
    expect(mixed(undefined, '150', [back('r', '101')])).toEqual(['error return_exceeds_released']);
    expect(mixed('pb', '150', [back('r', '40'), back('p', '60', 'pb')])).toEqual(['error return_exceeds_released']);
  });

  it('may include shares withheld from an exercise, but no more than were granted', () => {
    const exercised = (returned: string, splits: OcfJson[] = []) =>
      found([
        option('o', { stock_plan_id: 'pa' }),
        optionExercise('e', 'o', '10', ['s']),
        stock('s', { date: D, quantity: '10' }),
        optionCancellation('c', 'o', '90', { date: '2021-06-01' }),
        ...splits,
        back('o', returned),
      ]);
    expect(exercised('90')).toEqual([]);
    expect(exercised('100')).toEqual(['warning return_quantity_uncertain']);
    expect(exercised('101')).toEqual(['error return_exceeds_released']);
    expect(exercised('10000')).toEqual(['error return_exceeds_released']);
    const splits = [
      stockSplit('sp', '2', '1', { date: '2021-07-01' }),
      authorize('a', '20000000', { date: '2021-07-01' }),
    ];
    expect(exercised('200', splits)).toEqual(['warning return_quantity_uncertain']);
    expect(exercised('250', splits)).toEqual(['error return_exceeds_released']);
  });

  it('are never more than what was granted by their day', () => {
    const history = (returned: string, grantedOn: string, others: OcfJson[] = []) =>
      found([
        option('o', { stock_plan_id: 'pa' }),
        optionExercise('eo', 'o', '10', ['m'], { date: LATER }),
        poolReturn('r', 'o', returned, { stock_plan_id: 'pa', date: '2021-02-01' }),
        // Its shares end in the same certificate.
        option('p', { stock_plan_id: 'pa', date: grantedOn }),
        optionExercise('ep', 'p', '10', ['m'], { date: LATER }),
        stock('m', { date: LATER, quantity: '20' }),
        ...others,
      ]).filter((finding) => !finding.endsWith('successor_shared'));
    expect(history('150', '2021-02-01')).toEqual(['warning return_quantity_uncertain']);
    expect(history('150', '2021-02-02')).toEqual(['error return_exceeds_released']);
    expect(history('100', '2021-02-02')).toEqual(['warning return_quantity_uncertain']);
    const lapsed = [optionCancellation('x', 'p', '90', { date: LATER }), back('p', '90')];
    expect(history('150', '2021-02-02', lapsed)).toEqual(['error return_exceeds_released']);
  });

  it('may include all that performance units paid out beyond their target', () => {
    const history = (returned: string, cancelled: string) =>
      found([
        option('o', { stock_plan_id: 'pa', compensation_type: 'RSU', exercise_price: undefined }),
        tx('TX_EQUITY_COMPENSATION_RELEASE', 'e', {
          security_id: 'o',
          quantity: '300',
          release_price: usd('1'),
          settlement_date: D,
          resulting_security_ids: ['s'],
        }),
        // More than half is withheld for tax.
        stock('s', { date: D, quantity: '140' }),
        ...(cancelled === '0' ? [] : [optionCancellation('c', 'o', cancelled, { date: LATER })]),
        back('o', returned),
      ]).filter((finding) => finding.includes('return_'));
    expect(history('160', '0')).toEqual(['warning return_quantity_uncertain']);
    expect(history('220', '60')).toEqual(['warning return_quantity_uncertain']);
    expect(history('401', '0')).toEqual(['error return_exceeds_released']);
  });

  /** Options of two plans, 30 of each exercised into one certificate `m`. */
  const together = [
    option('o', { stock_plan_id: 'pa' }),
    option('u', { stock_plan_id: 'pb' }),
    optionExercise('eo', 'o', '30', ['m']),
    optionExercise('eu', 'u', '30', ['m']),
    stock('m', { date: D, quantity: '60' }),
  ];
  const repurchased = (id: string, quantity: string, date: string, fields: OcfJson = {}) =>
    tx('TX_STOCK_REPURCHASE', `rep-${id}`, { security_id: id, quantity, price: usd('1'), date, ...fields });
  const foundTogether = (history: OcfJson[]) =>
    found([...together, ...history]).filter((finding) => !finding.endsWith('successor_shared'));

  it('of a grant do not use what was cancelled of another grant in the same certificate', () => {
    const lapsed = optionCancellation('x', 'u', '70', { date: LATER });
    expect(foundTogether([lapsed, back('u', '70', 'pb')])).toEqual([]);
    expect(foundTogether([lapsed, back('o', '70')])).toContain('warning return_quantity_uncertain');
  });

  it('do not count what is still outstanding of the grant itself', () => {
    const all = repurchased('m', '60', LATER);
    expect(foundTogether([all, back('o', '30'), back('u', '30', 'pb')])).toEqual([]);
    expect(foundTogether([all, back('o', '60')])).toEqual(['warning return_quantity_uncertain']);
  });

  it('do not use what another certificate than the one of the grant set free', () => {
    const other = [
      option('w', { stock_plan_id: 'pb' }),
      optionExercise('eo2', 'o', '30', ['n']),
      optionExercise('ew', 'w', '30', ['n']),
      stock('n', { date: D, quantity: '60' }),
      repurchased('n', '60', LATER),
    ];
    expect(foundTogether([...other, back('o', '30'), back('w', '30', 'pb')])).toEqual([]);
    expect(foundTogether([...other, back('o', '30'), back('u', '30', 'pb')])).toContain(
      'warning return_quantity_uncertain'
    );
  });

  it('may name any grant in a certificate made of several mixed ones', () => {
    const history = (total: string, returns: OcfJson[]) =>
      foundTogether([
        option('v', { stock_plan_id: 'pa' }),
        option('w', { stock_plan_id: 'pb' }),
        optionExercise('ev', 'v', '30', ['n']),
        optionExercise('ew', 'w', '30', ['n']),
        stock('n', { date: D, quantity: '60' }),
        tx('TX_STOCK_CONSOLIDATION', 'c', { security_ids: ['m', 'n'], resulting_security_id: 'z', date: '2021-02-01' }),
        stock('z', { date: '2021-02-01', quantity: '120' }),
        repurchased('z', total, LATER, total === '120' ? {} : { balance_security_id: 'b' }),
        ...(total === '120' ? [] : [stock('b', { date: LATER, quantity: `${120 - Number(total)}` })]),
        ...returns,
      ]);
    const all = [back('o', '30'), back('u', '30', 'pb'), back('v', '30'), back('w', '30', 'pb')];
    expect(history('120', all)).toEqual([]);
    expect(history('110', all)).toEqual(all.map(() => 'warning return_quantity_uncertain'));
  });

  it('may follow the repurchase of a mixed certificate long before the rest of the grant lapses', () => {
    const whole = [repurchased('m', '60', '2021-06-01')];
    const history = (returnedOn: string, repurchases = whole) =>
      foundTogether([
        ...repurchases,
        poolReturn('ro', 'o', '30', { stock_plan_id: 'pa', date: returnedOn }),
        poolReturn('ru', 'u', '30', { stock_plan_id: 'pb', date: returnedOn }),
        optionCancellation('xo', 'o', '70', { date: LATER }),
        optionCancellation('xu', 'u', '70', { date: LATER }),
        back('o', '70'),
        back('u', '70', 'pb'),
      ]);
    expect(history('2021-06-01')).toEqual([]);
    expect(history('2021-05-31')).toEqual(['warning return_before_event', 'warning return_before_event']);
    const inTwoParts = [
      repurchased('m', '20', '2021-06-01', { balance_security_id: 'b' }),
      stock('b', { date: '2021-06-01', quantity: '40' }),
      repurchased('b', '40', '2021-09-01'),
    ];
    expect(history('2021-06-01', inTwoParts)).toEqual(['warning return_before_event', 'warning return_before_event']);
    expect(history('2021-09-01', inTwoParts)).toEqual([]);
  });

  it('of a mixed certificate come after its repurchase', () => {
    const history = (date: string) =>
      foundTogether([
        repurchased('m', '60', LATER),
        ...['o', 'm'].map((id) => poolReturn(`r-${id}`, id, '30', { stock_plan_id: 'pa', date })),
      ]);
    expect(history(LATER)).toEqual([]);
    expect(history('2021-06-01')).toEqual(['warning return_before_event', 'warning return_before_event']);
  });

  it('may be of plan stock that was converted into another class, up to the grant', () => {
    const converted = (returned: string) =>
      found([
        stockClass('b', { conversion_rights: [ratioRight('common')] }),
        stockPlan('both', { stock_class_ids: ['common', 'b'], default_cancellation_behavior: 'RETURN_TO_POOL' }),
        stock('r', { stock_plan_id: 'both', stock_class_id: 'b' }),
        tx('TX_STOCK_CONVERSION', 'v', {
          security_id: 'r',
          quantity_converted: '100',
          resulting_security_ids: ['m'],
        }),
        stock('m', { date: D }),
        repurchased('m', '100', LATER),
        back('r', returned, 'both'),
      ]);
    expect(converted('100')).toEqual(['warning return_quantity_uncertain']);
    expect(converted('101')).toEqual(['error return_exceeds_released']);
  });
});
