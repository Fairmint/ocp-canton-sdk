import { validateOcfBook } from '../../../src';
import { findings } from './bookFindings';
import {
  acceleration,
  authorize,
  condition,
  definitions,
  exerciseTrigger,
  monthsAfter,
  ON_EVENT,
  ON_START,
  option,
  optionCancellation,
  optionExercise,
  stock,
  stockCancellation,
  stockClass,
  stockPlan,
  stockSplit,
  stockTransfer,
  tx,
  vestingEvent,
  vestingStart,
  vestingTerms,
  warrant,
  type OcfJson,
} from './bookFixtures';

const D = '2021-01-01';
const LATER = '2022-01-01';
const part = (numerator: string, denominator: string): OcfJson => ({ portion: { numerator, denominator } });
const tranches = (...entries: Array<[date: string, amount: string]>) => ({
  vestings: entries.map(([date, amount]) => ({ date, amount })),
});

describe('vesting terms', () => {
  it('may be a cliff followed by monthly parts, in whole numbers or rounded decimals', () => {
    const schedule = (cliff: OcfJson, monthly: OcfJson) =>
      findings([
        vestingTerms('v', [
          condition('start', ON_START, ['cliff'], part('0', '1')),
          condition('cliff', monthsAfter('start', 12), ['monthly'], cliff),
          condition('monthly', monthsAfter('cliff', 1, 36), [], monthly),
        ]),
      ]);
    expect(schedule(part('12', '48'), part('1', '48'))).toEqual([]);
    expect(schedule(part('0.25', '1'), part('0.0208333333', '1'))).toEqual([]);
    // Percentages: 25% and 36 times 2.0833%, or 24% and 36 times 2.1112%.
    expect(schedule(part('25', '100'), part('2.0833', '100'))).toEqual([]);
    expect(schedule(part('24', '100'), part('2.1112', '100'))).toEqual([]);
    expect(schedule(part('24', '100'), part('2.112', '100'))).toEqual(['vesting_terms_exceed_whole?']);
    expect(schedule(part('12', '48'), part('1', '47'))).toEqual(['vesting_terms_exceed_whole?']);
    expect(schedule(part('12', '48'), part('1', '49'))).toEqual(['vesting_terms_below_whole?']);
  });

  it('may take a part of what remains each time', () => {
    const remaining = (numerator: string) =>
      findings([
        vestingTerms('v', [
          condition('start', ON_START, ['rest'], part('1', '2')),
          condition('rest', monthsAfter('start'), [], {
            portion: { numerator, denominator: '1', remainder: true },
          }),
        ]),
      ]);
    expect(remaining('1')).toEqual([]);
    expect(remaining('0.5')).toEqual(['vesting_terms_below_whole?']);
  });

  it('that vest too little say that parts of the remainder may be meant as equal parts of the whole', () => {
    const messageFor = (remainder: boolean) => {
      const portion = { numerator: '1', denominator: '4', remainder };
      const start = condition('start', ON_START, [], { portion });
      return validateOcfBook([...definitions(), vestingTerms('v', [start])]).violations.map(({ message }) => message);
    };
    expect(messageFor(true)).toEqual([expect.stringContaining('equal parts of the whole')]);
    expect(messageFor(false)).toEqual([expect.not.stringContaining('equal parts')]);
  });

  it('add up only the largest of several paths', () => {
    expect(
      findings([
        vestingTerms('v', [
          condition('start', ON_START, ['left', 'right'], part('1', '2')),
          condition('left', ON_EVENT, [], part('1', '2')),
          condition('right', ON_EVENT, [], part('1', '4')),
        ]),
      ])
    ).toEqual([]);
  });

  it('have no total when the number of occurrences cannot be read', () => {
    const repeated = (occurrences: unknown) => {
      const { period, ...trigger } = monthsAfter('start');
      const monthly = { ...trigger, period: { ...(period as OcfJson), occurrences } };
      return findings([
        vestingTerms('v', [
          condition('start', ON_START, ['monthly'], part('0', '1')),
          condition('monthly', monthly, [], part('1', '4')),
        ]),
      ]);
    };
    expect(repeated(4)).toEqual([]);
    expect(repeated(3)).toEqual(['vesting_terms_below_whole?']);
    for (const wrong of ['3', '5', null, [5], 0, 4.5, undefined, { toString: null, valueOf: null }]) {
      expect(repeated(wrong)).toEqual(['schema_violation']);
    }
  });

  it('that count from an event need no start condition', () => {
    expect(
      findings([
        vestingTerms('v', [
          condition('sale', ON_EVENT, ['after'], part('1', '2')),
          condition('after', monthsAfter('sale'), [], part('1', '2')),
        ]),
      ])
    ).toEqual([]);
  });

  it('may be thousands of conditions long, as a chain or a circle', () => {
    const LENGTH = 20_000;
    const chain = (last: string[]) =>
      vestingTerms(
        'v',
        Array.from({ length: LENGTH }, (_, index) =>
          condition(`c${index}`, ON_EVENT, index === LENGTH - 1 ? last : [`c${index + 1}`], part('1', `${LENGTH}`))
        )
      );
    expect(findings([chain([])])).toEqual([]);
    expect(findings([chain(['c0'])])).toEqual(['vesting_graph_cycle', 'not_writable?']);
  });

  it('report a condition that waits for itself', () => {
    expect(findings([vestingTerms('v', [condition('a', ON_START, ['a'])])])).toEqual([
      'vesting_graph_cycle',
      'not_writable?',
    ]);
  });
});

describe('vesting records', () => {
  const terms = vestingTerms('two', [
    condition('start', ON_START, ['first'], part('0', '1')),
    condition('first', ON_EVENT, ['second'], part('1', '2')),
    condition('second', ON_EVENT, [], part('1', '2')),
  ]);
  const grant = [terms, option('o', { vesting_terms_id: 'two' })];

  it('may be of one day, in any order', () => {
    expect(
      findings([
        ...grant,
        vestingEvent('b', 'o', 'second', { date: '2020-01-01' }),
        vestingEvent('a', 'o', 'first', { date: '2020-01-01' }),
        vestingStart('v', 'o'),
      ])
    ).toEqual([]);
  });

  it('may leave out a condition in between, but not go back', () => {
    const start = vestingStart('v', 'o');
    expect(findings([...grant, start, vestingEvent('b', 'o', 'second')])).toEqual([]);
    expect(
      findings([...grant, start, vestingEvent('b', 'o', 'second'), vestingEvent('a', 'o', 'first', { date: LATER })])
    ).toEqual(['vesting_off_path?']);
  });

  it('need no second start on the balance or the results of a started grant', () => {
    const history = [
      ...grant,
      optionCancellation('x', 'o', '40', { balance_security_id: 'b' }),
      option('b', { date: D, quantity: '60', vesting_terms_id: 'two' }),
    ];
    expect(findings([...history, vestingStart('v', 'o')])).toEqual([]);
    expect(findings(history)).toEqual(['vesting_not_started?']);
  });

  it('need a start on each security that a grant was divided into, unless the grant had one', () => {
    const divided = (startedId: string, date: string) =>
      findings([
        ...grant,
        tx('TX_EQUITY_COMPENSATION_TRANSFER', 'x', {
          security_id: 'o',
          quantity: '40',
          resulting_security_ids: ['t'],
          balance_security_id: 'b',
        }),
        option('t', { date: D, quantity: '40', vesting_terms_id: 'two', stakeholder_id: 'bob' }),
        option('b', { date: D, quantity: '60', vesting_terms_id: 'two' }),
        vestingStart('v', startedId, { date }),
      ]);
    expect(divided('o', '2020-01-01')).toEqual([]);
    expect(divided('t', D)).toEqual(['vesting_not_started?']);
  });

  describe('on a security made of others', () => {
    const started = [...grant, vestingStart('v', 'o')];
    const first = vestingEvent('e', 'o', 'first', { date: '2020-06-01' });
    const second = vestingEvent('f', 'o', 'second', { date: '2020-07-01' });
    const balance = [
      optionCancellation('x', 'o', '40', { balance_security_id: 'b' }),
      option('b', { date: D, quantity: '60', vesting_terms_id: 'two' }),
    ];
    const next = (conditionId: string, securityId = 'b', id = 'g') =>
      vestingEvent(id, securityId, conditionId, { date: LATER });

    it('go on from the conditions met before', () => {
      expect(findings([...started, first, ...balance, next('second')])).toEqual([]);
      expect(findings([...started, ...balance, next('first')])).toEqual([]);
      const twice = [
        optionCancellation('y', 'b', '10', { balance_security_id: 'c', date: '2021-06-01' }),
        option('c', { date: '2021-06-01', quantity: '50', vesting_terms_id: 'two' }),
      ];
      expect(findings([...started, first, ...balance, ...twice, next('second', 'c')])).toEqual([]);
    });

    it('may repeat the last of them, but not go back', () => {
      expect(findings([...started, first, ...balance, next('first'), next('second', 'b', 'h')])).toEqual([]);
      expect(findings([...started, first, second, ...balance, next('first')])).toEqual(['vesting_off_path?']);
    });

    it('do not go on from what its source met later', () => {
      const late = vestingEvent('e', 'o', 'first', { date: '2021-06-01' });
      expect(findings([...grant, late, ...balance, next('second')])).toEqual([
        'record_after_end?',
        'vesting_off_path?',
        'vesting_off_path?',
        'vesting_not_started?',
      ]);
    });

    it('may go on from conditions that other terms of its source name', () => {
      const other = vestingTerms('own', [
        condition('b-start', ON_START, ['b-first'], part('0', '1')),
        condition('b-first', ON_EVENT, ['b-second'], part('1', '2')),
        condition('b-second', ON_EVENT, [], part('1', '2')),
      ]);
      const [cancelled] = balance;
      const rewritten = [
        other,
        cancelled ?? {},
        option('b', { date: D, quantity: '60', vesting_terms_id: 'own' }),
        next('b-second'),
      ];
      expect(findings([...started, first, ...rewritten])).toEqual([]);
      expect(
        findings([...started, first, ...rewritten, vestingEvent('h', 'b', 'b-first', { date: '2023-01-01' })])
      ).toEqual(['vesting_off_path?']);
    });

    it('may take any path when other terms of its source use the same ids', () => {
      const branches = vestingTerms('own', [
        condition('start', ON_START, ['first', 'early'], part('0', '1')),
        condition('first', ON_EVENT, []),
        condition('early', ON_EVENT, [], part('1', '1')),
      ]);
      const continued = (termsId: string) =>
        findings([
          branches,
          terms,
          option('o', { vesting_terms_id: termsId }),
          vestingStart('v', 'o'),
          first,
          optionCancellation('x', 'o', '40', { balance_security_id: 'b' }),
          option('b', { date: D, quantity: '60', vesting_terms_id: 'own' }),
          next('early'),
        ]);
      expect(continued('two')).toEqual([]);
      expect(continued('own')).toEqual(['vesting_off_path?']);
    });

    it('may go on along either path when only one of its sources had other terms', () => {
      const branches = vestingTerms('own', [
        condition('start', ON_START, ['left', 'right'], part('0', '1')),
        condition('left', ON_EVENT, ['left-2'], part('1', '2')),
        condition('left-2', ON_EVENT, [], part('1', '2')),
        condition('right', ON_EVENT, ['right-2'], part('1', '2')),
        condition('right-2', ON_EVENT, [], part('1', '2')),
      ]);
      const merged = (otherTerms: string, ...conditionIds: string[]) =>
        findings([
          branches,
          terms,
          stock('s', { vesting_terms_id: 'own' }),
          vestingStart('v', 's'),
          vestingEvent('e', 's', 'left', { date: '2020-06-01' }),
          stock('t', { vesting_terms_id: otherTerms }),
          vestingStart('w', 't'),
          tx('TX_STOCK_CONSOLIDATION', 'x', { security_ids: ['s', 't'], resulting_security_id: 'm' }),
          stock('m', { date: D, quantity: '200', vesting_terms_id: 'own' }),
          ...conditionIds.map((id, index) => vestingEvent(`g${index}`, 'm', id, { date: `2022-0${index + 1}-01` })),
        ]);
      expect(merged('two', 'left-2', 'right-2')).toEqual([]);
      expect(merged('two', 'right-2', 'left-2')).toEqual([]);
      expect(merged('own', 'left-2', 'right', 'left')).toEqual(['vesting_off_path?', 'vesting_off_path?']);
    });

    it('go on from any of several sources', () => {
      const lot = (id: string) => stock(id, { vesting_terms_id: 'two' });
      const merged = (...met: OcfJson[]) =>
        findings([
          terms,
          lot('s'),
          lot('t'),
          ...met,
          tx('TX_STOCK_CONSOLIDATION', 'x', { security_ids: ['s', 't'], resulting_security_id: 'm' }),
          stock('m', { date: D, quantity: '200', vesting_terms_id: 'two' }),
          next('second', 'm'),
        ]);
      expect(merged(vestingStart('v', 's'))).toEqual([]);
      expect(merged(vestingStart('v', 't'))).toEqual([]);
      expect(merged()).toEqual(['vesting_off_path?', 'vesting_not_started?']);
    });

    it('go on along the path of each source, but take one path otherwise', () => {
      const branches = vestingTerms('two', [
        condition('start', ON_START, ['left', 'right'], part('0', '1')),
        condition('left', ON_EVENT, ['left-2'], part('1', '2')),
        condition('left-2', ON_EVENT, [], part('1', '2')),
        condition('right', ON_EVENT, ['right-2'], part('1', '2')),
        condition('right-2', ON_EVENT, [], part('1', '2')),
      ]);
      const lot = (id: string, conditionId: string) => [
        stock(id, { vesting_terms_id: 'two' }),
        vestingStart(`v-${id}`, id),
        vestingEvent(`e-${id}`, id, conditionId, { date: '2020-06-01' }),
      ];
      const merged = (ofS: string, ofT: string, ...more: OcfJson[]) =>
        findings([
          branches,
          ...lot('s', ofS),
          ...lot('t', ofT),
          tx('TX_STOCK_CONSOLIDATION', 'x', { security_ids: ['s', 't'], resulting_security_id: 'm' }),
          stock('m', { date: D, quantity: '200', vesting_terms_id: 'two' }),
          vestingEvent('g', 'm', 'left-2', { date: '2021-06-01' }),
          ...more,
        ]);
      const later = (securityId: string) => vestingEvent('h', securityId, 'right-2', { date: '2023-01-01' });
      expect(merged('left', 'right', later('m'))).toEqual([]);
      const sold = [
        stockTransfer('y', 'm', '200', ['n'], { date: LATER }),
        stock('n', { date: LATER, quantity: '200', vesting_terms_id: 'two', stakeholder_id: 'bob' }),
      ];
      expect(merged('left', 'right', ...sold, later('n'))).toEqual([]);
      expect(merged('left', 'left', later('m'))).toEqual(['vesting_off_path?']);
      expect(merged('left', 'left', ...sold, later('n'))).toEqual(['vesting_off_path?']);
    });

    it('may follow records that part of a book lacks', () => {
      const batch = [option('b', { vesting_terms_id: 'two' }), next('second')];
      expect(findings([terms, ...batch], { scope: 'partial' })).toEqual([]);
      expect(findings([terms, ...batch])).toEqual(['vesting_off_path?', 'vesting_not_started?']);
    });
  });

  it('are not missed on a grant that has ended or in part of a book', () => {
    expect(findings([...grant, optionCancellation('x', 'o', '100')])).toEqual([]);
    expect(validateOcfBook(grant, { scope: 'partial' }).violations).toEqual([]);
  });

  it('may state an acceleration from before the paper was made', () => {
    expect(
      findings([option('o', tranches(['2025-01-01', '100'])), acceleration('a', 'o', '50', { date: '2019-12-31' })])
    ).toEqual(['vesting_event_before_issuance?']);
  });
});

describe('explicit vestings', () => {
  it('may be written before or after an acceleration, but count once', () => {
    const accelerated = (quantity: string, ...entries: Array<[string, string]>) =>
      findings([option('o', tranches(...entries)), acceleration('a', 'o', quantity)]);
    expect(accelerated('60', ['2020-06-01', '40'], ['2025-01-01', '60'])).toEqual([]);
    expect(accelerated('60', ['2020-06-01', '40'], [D, '60'])).toEqual([]);
    expect(accelerated('61', ['2020-06-01', '40'], [D, '60'])).toEqual(['acceleration_exceeds_unvested?']);
  });

  it('are not accelerated twice', () => {
    const twice = (second: string) =>
      findings([
        option('o', tranches(['2025-01-01', '100'])),
        acceleration('a', 'o', '60'),
        acceleration('b', 'o', second, { date: LATER }),
      ]);
    expect(twice('40')).toEqual([]);
    expect(twice('41')).toEqual(['acceleration_exceeds_quantity']);
  });

  it('may miss the quantity by the rounding of their amounts', () => {
    const vested = (last: string) => findings([stock('s', tranches([D, '33.33'], [LATER, last]))]);
    for (const last of ['66.66', '65.68', '66.68', '67.66']) expect(vested(last)).toEqual([]);
    expect(vested('65.67')).toEqual(['vestings_below_quantity?']);
    expect(vested('67.67')).toEqual(['vestings_exceed_quantity']);
  });

  describe('beside vesting terms', () => {
    const fixed = (quantity: string): OcfJson => ({ portion: undefined, quantity });
    const NOTHING = fixed('0');
    const vested = (amount: string, conditions: OcfJson[], quantity = '100') =>
      findings([
        vestingTerms('v', conditions),
        option('o', { ...tranches([D, amount]), quantity, vesting_terms_id: 'v' }),
      ]);
    const forked = (left: OcfJson, right: OcfJson) => [
      condition('start', ON_START, ['left', 'right'], NOTHING),
      condition('left', ON_EVENT, [], left),
      condition('right', ON_EVENT, [], right),
    ];

    it('may be those of any one path, but not of several together', () => {
      expect(vested('100', forked(fixed('100'), part('1', '1')))).toEqual([]);
      expect(vested('100', forked(fixed('100'), fixed('120')))).toEqual([]);
      expect(vested('100', forked(NOTHING, part('1', '1')))).toEqual([]);
      expect(vested('100', forked(fixed('90'), fixed('120')))).toEqual(['vestings_and_terms_differ?']);
      expect(vested('200', forked(fixed('100'), part('1', '1')), '200')).toEqual([]);
      expect(vested('200', forked(fixed('100'), fixed('90')), '200')).toEqual(['vestings_and_terms_differ?']);
    });

    it('are those of a whole path, not of its beginning', () => {
      const chain = [
        condition('start', ON_START, ['end'], fixed('60')),
        condition('end', ON_EVENT, [], part('1', '2')),
      ];
      expect(vested('110', chain, '100')).toEqual(['vestings_exceed_quantity']);
      expect(vested('100', chain, '80')).toEqual(['vestings_exceed_quantity']);
      expect(vested('60', chain, '60')).toEqual(['vestings_and_terms_differ?']);
    });

    it('may follow terms that vest a part of what a fixed number leaves', () => {
      const rest = (portion: OcfJson) => [
        condition('start', ON_START, ['rest'], fixed('40')),
        condition('rest', monthsAfter('start', 1, 2), [], { portion: { ...portion, remainder: true } }),
      ];
      expect(vested('100', rest({ numerator: '1', denominator: '1' }))).toEqual([]);
      // 40, then half of 60, then half of 30.
      const half = rest({ numerator: '1', denominator: '2' });
      expect(vested('85', half)).toEqual(['vestings_below_quantity?']);
      expect(vested('100', half)).toEqual(['vestings_and_terms_differ?']);
      const huge = '9'.repeat(400);
      expect(vested('100', rest({ numerator: huge, denominator: huge }))).toEqual(['not_writable?']);
    });

    it('may miss the whole of a large grant by the rounding of a decimal portion', () => {
      const monthly = [
        condition('start', ON_START, ['monthly'], NOTHING),
        condition('monthly', monthsAfter('start', 1, 48), [], part('0.02083333', '1')),
      ];
      const plan = stockPlan('large', { initial_shares_reserved: '10000000' });
      const large = (amount: string) =>
        findings([
          plan,
          vestingTerms('v', monthly),
          option('o', {
            ...tranches([D, amount]),
            quantity: '10000000',
            vesting_terms_id: 'v',
            stock_plan_id: 'large',
          }),
        ]);
      expect(large('10000000')).toEqual([]);
      expect(large('9998000')).toEqual(['vestings_below_quantity?', 'vestings_and_terms_differ?']);
    });

    it('are not compared with more paths than can be followed', () => {
      const FORKS = 40;
      const forks = Array.from({ length: FORKS }, (_, index) => {
        const next = index === FORKS - 1 ? [] : [`left${index + 1}`, `right${index + 1}`];
        const amount = 2 ** index;
        return [
          condition(`left${index}`, ON_EVENT, next, fixed(`${amount}`)),
          condition(`right${index}`, ON_EVENT, next, NOTHING),
        ];
      }).flat();
      expect(vested('100', forks)).toEqual([]);
    });
  });

  it('of performance units may add up to more than their target', () => {
    const units = { compensation_type: 'RSU', exercise_price: undefined };
    expect(
      findings([option('o', { ...units, ...tranches(['2025-01-01', '100']) }), acceleration('a', 'o', '150')])
    ).toEqual(['acceleration_exceeds_unvested?']);
    const released = tx('TX_EQUITY_COMPENSATION_RELEASE', 'x', {
      security_id: 'o',
      quantity: '150',
      release_price: { amount: '1', currency: 'USD' },
      settlement_date: D,
      resulting_security_ids: ['s'],
    });
    expect(findings([option('o', units), released, stock('s', { date: D, quantity: '150' })])).toEqual([
      'quantity_mismatch_uncertain?',
    ]);
  });

  it('are only suspicious when a split of an unknown class may explain them', () => {
    const accelerated = (security: OcfJson, split: OcfJson[]) =>
      findings([
        stockClass('b'),
        stockPlan('wide', { stock_class_ids: ['common', 'b'] }),
        security,
        ...split,
        acceleration('a', 'o', '500'),
      ]).filter((rule) => rule !== 'grant_class_unclear?');
    const split = [
      stockSplit('sp', '10', '1', { date: '2020-06-01' }),
      authorize('au', '900000000', { date: '2020-06-01' }),
    ];
    const unvested = tranches(['2025-01-01', '100']);
    const either = option('o', { ...unvested, stock_class_id: undefined, stock_plan_id: 'wide' });
    expect(accelerated(either, split)).toEqual(['plan_split_ambiguous?', 'acceleration_exceeds_unvested?']);
    expect(accelerated(either, [])).toEqual(['acceleration_exceeds_quantity']);
    const triggers = [exerciseTrigger('t1'), exerciseTrigger('t2', 'b')];
    const open = warrant('o', { ...unvested, exercise_triggers: triggers });
    expect(accelerated(open, split)).toEqual(['acceleration_exceeds_unvested?']);
    expect(accelerated(open, [])).toEqual(['acceleration_exceeds_quantity']);
  });

  it('are only suspicious when several issuances share the security', () => {
    for (const make of [stock, option, warrant]) {
      const issued = make('s', tranches(['2025-01-01', '100']));
      const again = { ...issued, id: 'iss-s-again', custom_id: 'again', quantity: '200' };
      expect(findings([issued, again, acceleration('a', 's', '150')])).toEqual([
        'duplicate_security_id',
        'acceleration_exceeds_unvested?',
      ]);
    }
  });

  it('are only suspicious when a split may lie between an acceleration and the paper', () => {
    const paper = stock('s', { date: '2020-06-01', quantity: '10', ...tranches(['2025-01-01', '10']) });
    const accelerated = acceleration('a', 's', '50', { date: '2020-02-01' });
    const split = stockSplit('sp', '1', '10', { date: '2020-03-01' });
    expect(findings([paper, split, accelerated])).toEqual([
      'vesting_event_before_issuance?',
      'acceleration_exceeds_unvested?',
    ]);
    expect(findings([paper, accelerated])).toEqual(['acceleration_exceeds_quantity', 'vesting_event_before_issuance?']);
  });

  it('of an estimated warrant say little', () => {
    const estimated = { quantity_source: 'HUMAN_ESTIMATED' };
    expect(findings([warrant('w', { ...estimated, ...tranches([D, '150']) })])).toEqual(['vestings_exceed_uncertain?']);
    expect(findings([warrant('w', tranches([D, '150']))])).toEqual(['vestings_exceed_quantity']);
  });

  it('scale with splits', () => {
    const history = (quantity: string) =>
      findings([
        option('o', tranches(['2020-06-01', '50'], ['2025-01-01', '50'])),
        stockSplit('split', '2', '1'),
        authorize('auth', '20000000'),
        acceleration('a', 'o', quantity, { date: LATER }),
      ]);
    expect(history('100')).toEqual([]);
    expect(history('102')).toEqual(['acceleration_exceeds_unvested?']);
    expect(history('202')).toEqual(['acceleration_exceeds_quantity']);
  });

  it('allow an exercise of what has not vested only where the grant does', () => {
    const history = (fields: OcfJson) => [
      option('o', { ...tranches(['2025-01-01', '100']), ...fields }),
      optionExercise('x', 'o', '100', ['s']),
      stock('s', { date: D }),
    ];
    const early = (fields: OcfJson) => findings(history(fields));
    expect(early({})).toEqual(['exercise_unvested?']);
    const [violation] = validateOcfBook([...definitions(), ...history({})]).violations;
    expect(violation?.message).toContain('early_exercisable');
    expect(early({ early_exercisable: true })).toEqual([]);
    expect(early({ early_exercisable: false })).toEqual(['exercise_unvested?']);
  });

  it('allow an exercise of what was accelerated', () => {
    expect(
      findings([
        option('o', tranches(['2025-01-01', '100'])),
        acceleration('a', 'o', '30'),
        optionExercise('x', 'o', '30', ['s']),
        stock('s', { date: D, quantity: '30' }),
      ])
    ).toEqual([]);
  });

  it('may be left out by a successor of vested shares only', () => {
    const sold = (quantity: string) =>
      findings([
        stock('s', tranches(['2020-06-01', '50'], ['2025-01-01', '50'])),
        stockTransfer('x', 's', quantity, ['t'], { balance_security_id: 'b' }),
        stock('t', { date: D, quantity, stakeholder_id: 'bob' }),
        stock('b', {
          date: D,
          quantity: `${100 - Number(quantity)}`,
          ...tranches(['2025-01-01', `${100 - Number(quantity)}`]),
        }),
      ]);
    expect(sold('50')).toEqual([]);
    expect(sold('51')).toEqual(['successor_vesting_lost?']);
    // Unvested shares that go back to the company leave a vested balance.
    expect(
      findings([
        stock('s', tranches(['2020-06-01', '50'], ['2025-01-01', '50'])),
        stockCancellation('x', 's', '50', { balance_security_id: 'b' }),
        stock('b', { date: D, quantity: '50' }),
      ])
    ).toEqual([]);
  });

  it('may be left out by a successor only for vested shares that were not exercised before', () => {
    const sold = (exercised: string, left: string, fields: OcfJson = {}, more: OcfJson[] = []) =>
      findings([
        option('o', { ...tranches(['2020-06-01', '50'], ['2025-01-01', '50']), ...fields }),
        optionExercise('x', 'o', exercised, ['s'], { date: '2020-07-01' }),
        stock('s', { date: '2020-07-01', quantity: exercised }),
        ...more,
        tx('TX_EQUITY_COMPENSATION_TRANSFER', 'y', { security_id: 'o', quantity: left, resulting_security_ids: ['t'] }),
        option('t', { date: D, quantity: left, stakeholder_id: 'bob' }),
      ]);
    const lost = 'successor_vesting_lost?';
    expect(sold('50', '50')).toEqual([lost]);
    expect(sold('50', '50', { early_exercisable: true })).toEqual([]);
    // Unvested options that are cancelled leave the vested ones that were not exercised.
    const cancelled = (left: string) =>
      findings([
        option('o', tranches(['2020-06-01', '50'], ['2025-01-01', '50'])),
        optionExercise('x', 'o', '20', ['s'], { date: '2020-07-01' }),
        stock('s', { date: '2020-07-01', quantity: '20' }),
        optionCancellation('y', 'o', `${80 - Number(left)}`, { balance_security_id: 'b' }),
        option('b', { date: D, quantity: left }),
      ]);
    expect(cancelled('30')).toEqual([]);
    expect(cancelled('31')).toEqual([lost]);
  });

  it('may be left out for the same shares counted after a split', () => {
    const sold = (left: string, splitOn: string, exercisedOn: string, exercised: string) =>
      findings([
        option('o', tranches(['2020-06-01', '50'], ['2025-01-01', '50'])),
        stockSplit('sp', '2', '1', { date: splitOn }),
        authorize('au', '20000000', { date: splitOn }),
        optionExercise('x', 'o', exercised, ['s'], { date: exercisedOn }),
        stock('s', { date: exercisedOn, quantity: exercised }),
        optionCancellation('y', 'o', `${160 - Number(left)}`, { balance_security_id: 'b' }),
        option('b', { date: D, quantity: left }),
      ]);
    const lost = 'successor_vesting_lost?';
    // Of the 100 vested ones after the split, 40 were exercised, or 20 before it. A split allows for rounding.
    for (const [splitOn, exercisedOn, exercised] of [
      ['2020-08-01', '2020-07-01', '20'],
      ['2020-07-01', '2020-08-01', '40'],
      ['2020-07-01', '2020-07-01', '20'],
      [D, '2020-07-01', '20'],
      [D, D, '40'],
    ] as const) {
      expect(sold('60', splitOn, exercisedOn, exercised)).not.toContain(lost);
      expect(sold('82', splitOn, exercisedOn, exercised)).toContain(lost);
    }
  });

  it('may have paid out more than they state before a successor leaves them out', () => {
    const units = { compensation_type: 'RSU', exercise_price: undefined };
    expect(
      findings([
        option('o', { ...units, ...tranches(['2020-06-01', '50'], ['2020-10-01', '30'], ['2025-01-01', '20']) }),
        tx('TX_EQUITY_COMPENSATION_RELEASE', 'x', {
          security_id: 'o',
          quantity: '60',
          release_price: { amount: '1', currency: 'USD' },
          settlement_date: '2020-07-01',
          resulting_security_ids: ['s'],
          date: '2020-07-01',
        }),
        stock('s', { date: '2020-07-01', quantity: '60' }),
        optionCancellation('y', 'o', '20', { balance_security_id: 'b' }),
        option('b', { ...units, date: D, quantity: '30' }),
      ])
    ).not.toContain('successor_vesting_lost?');
  });

  describe('may be left out where a split explains the number', () => {
    const moved = (make: typeof stock, date: string, quantity: string, more: OcfJson[], fields: OcfJson = {}) =>
      findings([
        make('s', { ...tranches(['2020-01-01', '50'], ['2025-01-01', '50']), ...fields }),
        ...more,
        tx(make === stock ? 'TX_STOCK_TRANSFER' : 'TX_EQUITY_COMPENSATION_TRANSFER', 'x', {
          date,
          security_id: 's',
          quantity,
          resulting_security_ids: ['t'],
          balance_security_id: 'b',
        }),
        make('t', { date, quantity, stakeholder_id: 'bob' }),
      ]);
    const lost = 'successor_vesting_lost?';

    it('that did not change the terms of a grant', () => {
      const reverse = stockSplit('sp', '1', '10', { date: '2020-06-01' });
      expect(moved(option, D, '50', [reverse])).not.toContain(lost);
      expect(moved(option, D, '80', [reverse])).toContain(lost);
      expect(moved(option, D, '80', [reverse, acceleration('a', 's', '30', { date: '2020-05-01' })])).not.toContain(
        lost
      );
      expect(moved(stock, D, '50', [reverse])).toContain(lost);
    });

    it('of the same day', () => {
      const reverse = stockSplit('sp', '1', '10');
      expect(moved(stock, D, '50', [reverse])).not.toContain(lost);
      expect(moved(stock, D, '80', [reverse])).toContain(lost);
      expect(moved(stock, D, '80', [reverse, acceleration('a', 's', '30')])).not.toContain(lost);
      expect(moved(stock, D, '80', [reverse, acceleration('a', 's', '30', { date: '2020-05-01' })])).not.toContain(
        lost
      );
    });

    it('of the day of the issuance or of an acceleration', () => {
      const split = (date: string) => [stockSplit('sp', '10', '1', { date }), authorize('au', '900000000', { date })];
      expect(moved(stock, D, '500', split('2020-01-01'))).not.toContain(lost);
      expect(moved(stock, D, '510', split('2020-01-01'))).toContain(lost);
      const accelerated = [...split('2020-06-01'), acceleration('a', 's', '30', { date: '2020-06-01' })];
      expect(moved(stock, D, '800', accelerated)).not.toContain(lost);
      expect(moved(stock, D, '810', accelerated)).toContain(lost);
    });
  });

  it('allow an exercise of what was accelerated before a split that did not change the grant', () => {
    const exercised = (quantity: string) =>
      findings([
        option('o', tranches(['2025-01-01', '100'])),
        acceleration('a', 'o', '50', { date: '2020-05-01' }),
        stockSplit('sp', '1', '10', { date: '2020-06-01' }),
        optionExercise('x', 'o', quantity, ['s']),
        stock('s', { date: D, quantity }),
      ]);
    expect(exercised('50')).not.toContain('exercise_unvested?');
    expect(exercised('60')).toContain('exercise_unvested?');
  });

  it('are compared with all exercises in the same units', () => {
    const exercised = (first: string, second: string, splitOn = '2020-06-01') =>
      findings([
        option('o', { quantity: '200', ...tranches(['2020-01-01', '100'], ['2025-01-01', '100']) }),
        optionExercise('x', 'o', first, ['s'], { date: '2020-05-01' }),
        stock('s', { date: '2020-05-01', quantity: first }),
        stockSplit('sp', '1', '10', { date: splitOn }),
        optionExercise('y', 'o', second, ['t']),
        stock('t', { date: D, quantity: second }),
      ]);
    const unvested = 'exercise_unvested?';
    // Either 110 of 100, or 56 of 10.
    expect(exercised('60', '50')).toContain(unvested);
    // 100 of 100 when the split did not change the grant, and 10 of 10 when it did.
    expect(exercised('60', '40')).not.toContain(unvested);
    expect(exercised('60', '4')).not.toContain(unvested);
    expect(exercised('100', '5')).toContain(unvested);
    // On the day of the split, 60 may have been 6.
    expect(exercised('60', '4', '2020-05-01')).not.toContain(unvested);
  });

  it('counts what the lots of a consolidation had vested', () => {
    const joined = (lots: OcfJson[], quantity: string, fields: OcfJson = {}) =>
      findings([
        ...lots,
        tx('TX_STOCK_CONSOLIDATION', 'x', {
          security_ids: lots.map(({ security_id: id }) => id),
          resulting_security_id: 't',
        }),
        stock('t', { date: D, quantity, ...fields }),
      ]);
    const vestingLater = (id: string) => stock(id, tranches(['2025-01-01', '100']));
    const LOST = ['successor_vesting_lost?'];
    expect(joined([vestingLater('a'), vestingLater('b')], '200')).toEqual(LOST);
    expect(joined([vestingLater('a'), stock('b')], '200')).toEqual(LOST);
    expect(joined([vestingLater('a')], '100')).toEqual(LOST);
    expect(joined([vestingLater('a'), vestingLater('b')], '200', tranches(['2025-01-01', '200']))).toEqual([]);
    expect(joined([stock('a', tranches(['2020-06-01', '100'])), stock('b')], '200')).toEqual([]);
    // Only the terms tell what had vested
    expect(joined([stock('a', { vesting_terms_id: 'terms' }), stock('b')], '200', {})).not.toContain(LOST[0]);
  });

  describe('of several lots sold into one certificate', () => {
    const bob = { stakeholder_id: 'bob', date: D };
    const vestedLot = (id: string, vested: string, unvested: string) =>
      stock(id, tranches(['2020-06-01', vested], ['2025-01-01', unvested]));
    const sold = (lots: OcfJson[], quantity: string, more: OcfJson[] = []) =>
      findings([
        ...lots,
        ...lots.map(({ security_id: id }) => stockTransfer(`x-${String(id)}`, String(id), '100', ['t'])),
        ...more,
        stock('t', { ...bob, quantity }),
      ]);

    it('count together', () => {
      expect(sold([stock('a', tranches([D, '100'])), stock('b', tranches([D, '100']))], '200')).toEqual([
        'successor_shared?',
      ]);
      expect(sold([vestedLot('a', '99', '1'), stock('b', tranches([D, '100']))], '200')).toEqual([
        'successor_shared?',
        'successor_vesting_lost?',
      ]);
    });

    it('count in full when they had no vesting, and as unknown when only their terms tell', () => {
      const lot = stock('a', tranches([D, '100']));
      expect(sold([lot, stock('b')], '200')).toEqual(['successor_shared?']);
      expect(sold([vestedLot('a', '50', '50'), stock('b')], '200')).toEqual([
        'successor_shared?',
        'successor_vesting_lost?',
      ]);
      const byTerms = stock('b', { vesting_terms_id: 'terms' });
      expect(sold([lot, byTerms], '200', [vestingStart('v', 'b')])).toEqual(['successor_shared?']);
    });

    it('bring no more than was sold of each', () => {
      const partly = (id: string, unvested: OcfJson) => [
        stock('a', tranches(['2025-01-01', '100'])),
        stock('b', tranches(['2020-06-01', '100'])),
        stockTransfer('x', 'a', '50', ['t'], { balance_security_id: 'c' }),
        stock('c', { date: D, quantity: '50', ...tranches(['2025-01-01', '50']) }),
        stockTransfer('y', 'b', '50', ['t'], { balance_security_id: 'd' }),
        stock('d', { date: D, quantity: '50' }),
        stock(id, { ...bob, ...unvested }),
      ];
      expect(findings(partly('t', { quantity: '100' }))).toEqual(['successor_shared?', 'successor_vesting_lost?']);
      expect(findings(partly('t', { quantity: '100', ...tranches(['2025-01-01', '50'], [D, '50']) }))).toEqual([
        'successor_shared?',
      ]);
    });

    it('count in the units of the certificate', () => {
      const split = [stockSplit('sp', '10', '1'), authorize('au', '900000000')];
      const lots = [stock('a', tranches(['2020-06-01', '100'])), stock('b', tranches(['2020-06-01', '100']))];
      for (const quantity of ['2000', '200']) {
        expect(sold(lots, quantity, split)).not.toContain('successor_vesting_lost?');
      }
      expect(sold(lots, '2010', split)).toContain('successor_vesting_lost?');
    });

    it('give one finding, which names them all', () => {
      const history = [
        vestedLot('a', '50', '50'),
        vestedLot('b', '50', '50'),
        stockTransfer('x', 'a', '100', ['t']),
        stockTransfer('y', 'b', '100', ['t']),
        stock('t', { ...bob, quantity: '200' }),
      ];
      const lost = validateOcfBook([...definitions(), ...history]).violations.filter(
        ({ rule }) => rule === 'successor_vesting_lost'
      );
      expect(lost).toMatchObject([
        {
          subject: 'TX_STOCK_TRANSFER:x',
          recordIds: ['x', 'y'],
          securityIds: ['a', 'b', 't'],
          details: { held: '200', vested: '100' },
        },
      ]);
    });
  });

  it('counts accelerations in the units of each day', () => {
    const accelerated = (last: string) =>
      findings([
        option('o', { vesting_terms_id: 'terms' }),
        vestingStart('v', 'o'),
        stockSplit('sp', '10', '1', { date: '2020-06-01' }),
        authorize('au', '900000000', { date: '2020-06-01' }),
        acceleration('a', 'o', '900', { date: '2020-07-01' }),
        stockSplit('sq', '1', '10', { date: '2020-08-01' }),
        acceleration('b', 'o', last, { date: '2020-09-01' }),
      ]);
    expect(accelerated('10')).toEqual([]);
    expect(accelerated('12')).toEqual(['acceleration_exceeds_quantity']);
  });

  it('counts what had vested in the units of an issuance from the day of a split', () => {
    const accelerated = (make: typeof stock, quantity: string) =>
      findings([
        make('s', { date: '2020-02-01', ...tranches(['2020-06-01', '50'], ['2025-01-01', '50']) }),
        stockSplit('sp', '2', '1', { date: '2020-02-01' }),
        authorize('au', '20000000', { date: '2020-02-01' }),
        acceleration('a', 's', quantity),
      ]);
    for (const make of [stock, option]) {
      // The 50 that are left are 100 when the issuance is from before the split.
      for (const quantity of ['50', '100']) expect(accelerated(make, quantity)).toEqual([]);
      for (const quantity of ['101', '150']) {
        expect(accelerated(make, quantity)).toEqual(['acceleration_exceeds_unvested?']);
      }
    }
  });

  describe('of shares that a split reduced', () => {
    const LAST = '2022-01-01';
    const reversed = (
      make: typeof stock,
      splitOn: string,
      accelerations: Array<[quantity: string, date: string]>,
      fields: OcfJson = {}
    ) =>
      findings([
        make('s', { ...tranches(['2025-01-01', '100']), ...fields }),
        stockSplit('sp', '1', '10', { date: splitOn }),
        ...accelerations.map(([quantity, date], index) => acceleration(`a${index}`, 's', quantity, { date })),
      ]);

    it('are at most what the split left of stock, but a grant may keep its terms', () => {
      expect(reversed(stock, '2020-06-01', [['10', D]])).toEqual([]);
      expect(reversed(stock, '2020-06-01', [['10.9', D]])).toEqual([]);
      // Rounding moves a number by less than a share.
      expect(reversed(stock, '2020-06-01', [['11', D]])).toEqual(['acceleration_exceeds_quantity']);
      expect(reversed(stock, '2020-06-01', [['20', D]])).toEqual(['acceleration_exceeds_quantity']);
      for (const make of [option, warrant]) expect(reversed(make, '2020-06-01', [['100', D]])).toEqual([]);
    });

    it('may each be rounded up', () => {
      const [first, second, third, last] = [D, '2021-02-01', '2021-03-01', '2021-04-01'];
      // Four times 2.5, and then one more share than that can be.
      const each = (quantity: string) =>
        reversed(stock, '2020-06-01', [
          ['3', first],
          ['3', second],
          ['3', third],
          [quantity, last],
        ]);
      expect(each('3')).toEqual(['acceleration_exceeds_unvested?']);
      expect(each('5')).toEqual(['acceleration_exceeds_quantity']);
    });

    it('count what was accelerated before the split', () => {
      const before = '2020-05-01';
      expect(
        reversed(stock, '2020-06-01', [
          ['90', before],
          ['1', D],
        ])
      ).toEqual([]);
      expect(
        reversed(stock, '2020-06-01', [
          ['90', before],
          ['3', D],
        ])
      ).toEqual(['acceleration_exceeds_quantity']);
    });

    it('may be in the units of either side on the day of the split', () => {
      expect(reversed(stock, D, [['100', D]])).toEqual([]);
      expect(
        reversed(stock, D, [
          ['50', D],
          ['5', D],
        ])
      ).toEqual([]);
      expect(
        reversed(stock, D, [
          ['90', D],
          ['1', LAST],
        ])
      ).toEqual([]);
      expect(
        reversed(stock, D, [
          ['90', D],
          ['3', LAST],
        ])
      ).toEqual(['acceleration_exceeds_quantity']);
      expect(reversed(stock, D, [['100', LAST]], { date: D })).toEqual([]);
    });

    it('may be a grant that two splits left as it was', () => {
      const kept = (make: typeof stock, second: string) =>
        findings([
          make('o', tranches(['2025-01-01', '100'])),
          stockSplit('sp', '1', '10', { date: '2020-06-01' }),
          acceleration('a', 'o', '40', { date: '2020-07-01' }),
          stockSplit('sq', '10', '1', { date: '2020-08-01' }),
          authorize('au', '900000000', { date: '2020-08-01' }),
          acceleration('b', 'o', second),
        ]);
      for (const make of [option, warrant]) {
        expect(kept(make, '60')).toEqual([]);
        expect(kept(make, '62')).toEqual(['acceleration_exceeds_quantity']);
      }
      expect(kept(stock, '40')).toContain('acceleration_exceeds_quantity');
    });

    it('are too many for a grant when neither the split nor the old terms explain them', () => {
      for (const make of [option, warrant]) {
        const accelerated = (first: string) =>
          reversed(make, '2020-06-01', [
            [first, '2020-05-01'],
            ['50', D],
          ]);
        expect(accelerated('50')).toEqual([]);
        expect(accelerated('100')).toEqual(['acceleration_exceeds_quantity']);
      }
    });

    it('may be a grant that an earlier split had enlarged', () => {
      const enlarged = (quantity: string) =>
        findings([
          option('o', tranches(['2025-01-01', '100'])),
          stockSplit('sp', '10', '1', { date: '2020-06-01' }),
          authorize('au', '900000000', { date: '2020-06-01' }),
          stockSplit('sq', '1', '10'),
          acceleration('a', 'o', quantity),
          acceleration('b', 'o', '10', { date: LAST }),
        ]);
      expect(enlarged('900')).toEqual([]);
      expect(enlarged('1002')).toContain('acceleration_exceeds_quantity');
    });
  });
});
