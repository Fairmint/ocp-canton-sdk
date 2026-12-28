import { validateOcfBook, type ValidateOcfBookOptions } from '../../../src';
import { findings } from './bookFindings';
import {
  acceleration,
  authorize,
  definitions,
  exerciseTrigger,
  option,
  optionCancellation,
  optionExercise,
  poolReturn,
  ratioRight,
  stock,
  stockCancellation,
  stockClass,
  stockPlan,
  stockSplit,
  stockTransfer,
  tx,
  usd,
  warrant,
  type OcfJson,
} from './bookFixtures';

/** Numbers that only a truthful history can explain are warnings. Beside each stands a plain mistake, which is an error. */

const D = '2021-01-01';
const LATER = '2022-01-01';

const split = (ratio: number, date = D, id = `split-${date}`): OcfJson[] => [
  stockSplit(id, `${ratio}`, '1', { date }),
  authorize(`auth-${id}`, '900000000', { date }),
];
const unit: OcfJson = { compensation_type: 'RSU', exercise_price: undefined };
const release = (id: string, from: string, quantity: string, to: string, date = D): OcfJson =>
  tx('TX_EQUITY_COMPENSATION_RELEASE', id, {
    security_id: from,
    quantity,
    release_price: usd('1'),
    settlement_date: date,
    resulting_security_ids: [to],
    date,
  });
const repurchase = (id: string, from: string, quantity: string, fields: OcfJson = {}): OcfJson =>
  tx('TX_STOCK_REPURCHASE', id, { security_id: from, quantity, price: usd('1'), ...fields });
const consolidation = (from: string[], to: string, date: string): OcfJson =>
  tx('TX_STOCK_CONSOLIDATION', 'merge', { security_ids: from, resulting_security_id: to, date });

describe('an exercise of a grant that a split did not adjust', () => {
  const exercise = (quantity: string, delivered: string, more: OcfJson[] = []) =>
    findings([
      option('o'),
      ...split(10, '2020-06-01'),
      optionExercise('x', 'o', quantity, ['s']),
      stock('s', { date: D, quantity: delivered }),
      ...more,
    ]);

  it('may deliver the shares after the split', () => {
    expect(exercise('100', '1000')).toEqual(['split_units_ambiguous?']);
    expect(exercise('100', '100')).toEqual([]);
    expect(exercise('1000', '1000')).toEqual([]);
  });

  it('delivers no more than that, and nothing more without a split', () => {
    expect(exercise('100', '1001')).toEqual(['exercise_output_exceeds']);
    expect(
      findings([
        option('o'),
        optionExercise('x', 'o', '10', ['s']),
        ...split(10, LATER),
        stock('s', { date: D, quantity: '100' }),
      ])
    ).toEqual(['exercise_output_exceeds']);
  });

  it('may deliver fewer shares after a reverse split', () => {
    const history = (delivered: string) =>
      findings([
        option('o'),
        stockSplit('r', '1', '10', { date: '2020-06-01' }),
        optionExercise('x', 'o', '100', ['s']),
        stock('s', { date: D, quantity: delivered }),
      ]);
    expect(history('10')).toEqual(['split_units_ambiguous?', 'split_units_ambiguous?']);
    expect(history('5')).toEqual(['split_units_ambiguous?', 'exercise_output_less?']);
  });

  it('may be partial, with the rest cancelled in the same units', () => {
    expect(exercise('50', '500', [optionCancellation('y', 'o', '50', { date: LATER })])).toEqual([
      'split_units_ambiguous?',
      'split_units_ambiguous?',
    ]);
  });

  it('may be of a balance or transferred grant that kept its original terms', () => {
    const history = (delivered: string) =>
      findings([
        option('o'),
        ...split(10, '2020-06-01'),
        optionCancellation('y', 'o', '40', { date: '2020-07-01', balance_security_id: 'b' }),
        option('b', { date: '2020-07-01', quantity: '60' }),
        optionExercise('x', 'b', '60', ['s']),
        stock('s', { date: D, quantity: delivered }),
      ]);
    expect(history('600')).toEqual(['split_units_ambiguous?', 'split_units_ambiguous?']);
    expect(history('601')).toEqual(['exercise_output_exceeds', 'split_units_ambiguous?']);
  });
});

describe('certificates from both sides of a split', () => {
  const LATE = 'output_after_event?';
  const exercised = (
    certificates: Array<[quantity: string, date: string]>,
    splits = split(10, '2021-01-10'),
    grant: OcfJson = {},
    options?: ValidateOcfBookOptions
  ) =>
    findings(
      [
        option('o', grant),
        optionExercise(
          'x',
          'o',
          '100',
          certificates.map((_, index) => `s${index}`)
        ),
        ...splits,
        ...certificates.map(([quantity, date], index) => stock(`s${index}`, { quantity, date })),
      ],
      options
    );

  it('are counted in the same shares', () => {
    const both = (before: string, after: string, options?: ValidateOcfBookOptions) =>
      exercised(
        [
          [before, D],
          [after, '2021-01-20'],
        ],
        undefined,
        undefined,
        options
      );
    // The second may repeat the number from before the split.
    for (const right of ['600', '60']) expect(both('40', right)).toEqual([LATE]);
    for (const wrong of ['601', '700']) expect(both('40', wrong)).toEqual(['exercise_output_exceeds', LATE]);
    expect(both('40', '700', { scope: 'partial' })).toEqual([LATE, 'quantity_mismatch_uncertain?']);
    expect(both('0', '1000')).not.toContain('exercise_output_exceeds');
    expect(both('0', '1001')).toContain('exercise_output_exceeds');
    expect(both('40', '59')).toEqual([LATE, 'exercise_output_less?']);
  });

  it('are counted so after a reverse split', () => {
    const both = (before: string, after: string) =>
      exercised(
        [
          [before, D],
          [after, '2021-01-20'],
        ],
        [stockSplit('r', '1', '10', { date: '2021-01-10' })]
      );
    for (const right of ['6', '60']) expect(both('40', right)).toEqual([LATE]);
    expect(both('40', '61')).toEqual(['exercise_output_exceeds', LATE]);
    expect(both('40', '3')).toEqual([LATE, 'exercise_output_less?']);
  });

  it('may each have the units of either side on the day of the split', () => {
    const day = '2021-01-10';
    const both = (first: string, second: string) =>
      exercised([
        [first, day],
        [second, day],
      ]);
    expect(both('40', '600')).toEqual([LATE]);
    expect(both('400', '601')).toEqual(['exercise_output_exceeds', LATE]);
  });

  it('may be rounded each', () => {
    const both = (after: string) =>
      exercised(
        [
          ['33', D],
          [after, '2021-01-20'],
        ],
        [stockSplit('split', '3', '2', { date: '2021-01-10' }), authorize('auth', '20000000', { date: '2021-01-10' })]
      );
    expect(both('101')).toEqual([LATE]);
    expect(both('103')).toEqual(['exercise_output_exceeds', LATE]);
  });

  it('may be of a grant that an earlier split did not adjust', () => {
    const splits = [...split(10, '2020-06-01'), ...split(10, '2021-01-10')];
    const both = (after: string) =>
      exercised(
        [
          ['400', D],
          [after, '2021-01-20'],
        ],
        splits
      );
    expect(both('6000')).toEqual([LATE, 'split_units_ambiguous?']);
    expect(both('6001')).toEqual(['exercise_output_exceeds', LATE]);
  });

  it('are counted in the same shares when several transfers deliver them', () => {
    const sold = (first: string, second: string, splits: OcfJson[], date = D) =>
      findings([
        stock('a'),
        stock('b'),
        stockTransfer('x', 'a', '100', ['m', 'n']),
        stockTransfer('y', 'b', '100', ['m', 'n']),
        ...splits,
        stock('m', { date, quantity: first, stakeholder_id: 'bob' }),
        stock('n', { date: '2021-01-20', quantity: second, stakeholder_id: 'bob' }),
      ]).filter((rule) => rule !== LATE && rule !== 'successor_shared?');
    const forward = split(10, '2021-01-10');
    for (const right of ['1200', '120']) expect(sold('80', right, forward)).toEqual([]);
    for (const wrong of ['1201', '1700']) expect(sold('80', wrong, forward)).toEqual(['transfer_results']);
    const reverse = [stockSplit('r', '1', '10', { date: '2021-01-10' })];
    for (const right of ['12', '120']) expect(sold('80', right, reverse)).toEqual([]);
    expect(sold('80', '5', reverse)).toEqual(['transfer_results']);
    // Of 200 shares, 67 and 133 become 100.5 and 199.5.
    const uneven = [stockSplit('u', '3', '2', { date: '2021-01-10' }), authorize('auth', '20000000')];
    expect(sold('101', '200', uneven, '2021-01-20')).toEqual([]);
    expect(sold('101', '204', uneven, '2021-01-20')).toEqual(['transfer_results']);
  });

  it('may be cut to ten decimals when several transfers deliver them', () => {
    const sold = (each: string) =>
      findings([
        stock('a'),
        stock('b'),
        stockTransfer('x', 'a', '100', ['m', 'n', 'o']),
        stockTransfer('y', 'b', '100', ['m', 'n', 'o']),
        ...['m', 'n', 'o'].map((id) => stock(id, { date: D, quantity: each, stakeholder_id: 'bob' })),
      ]).filter((rule) => rule !== 'successor_shared?');
    for (const right of ['66.6666666666', '66.6666666667']) expect(sold(right)).toEqual([]);
    for (const wrong of ['66.6666666665', '66.6666666668']) expect(sold(wrong)).toEqual(['transfer_results']);
  });
});

describe('one certificate for an exercise and something else', () => {
  it('cannot be compared with the exercise alone', () => {
    const history = (other: OcfJson[]) =>
      findings([
        option('o'),
        optionExercise('x', 'o', '100', ['s']),
        ...other,
        stock('s', { date: D, quantity: '200' }),
      ]);
    expect(
      history([
        warrant('w', { exercise_triggers: [exerciseTrigger('t1')] }),
        tx('TX_WARRANT_EXERCISE', 'y', { security_id: 'w', trigger_id: 't1', resulting_security_ids: ['s'] }),
      ])
    ).toEqual(['successor_shared?']);
    expect(history([])).toEqual(['exercise_output_exceeds']);
  });
});

describe('performance units', () => {
  const paid = (fields: OcfJson, released: string, more: OcfJson[]) =>
    findings([
      option('o', fields),
      release('r', 'o', released, 's'),
      stock('s', { date: D, quantity: released }),
      ...more,
    ]);
  const cancelled = (quantity: string, fields: OcfJson = {}) =>
    optionCancellation('x', 'o', quantity, { date: '2021-06-01', ...fields });

  it('may pay out more or less than their target, whatever is left', () => {
    expect(paid(unit, '80', [cancelled('50')])).toEqual(['quantity_mismatch_uncertain?']);
    expect(paid(unit, '30', [cancelled('50')])).toEqual(['quantity_mismatch_uncertain?']);
    expect(paid(unit, '150', [cancelled('50')])).toEqual([
      'quantity_mismatch_uncertain?',
      'quantity_mismatch_uncertain?',
    ]);
    const balance = option('b', { ...unit, date: '2021-06-01', quantity: '30' });
    expect(paid(unit, '80', [cancelled('20', { balance_security_id: 'b' }), balance])).toEqual([
      'quantity_mismatch_uncertain?',
    ]);
  });

  it('are certain until the first release, and options always', () => {
    expect(findings([option('o', unit), cancelled('101')])).toEqual(['overdraw']);
    expect(findings([option('o', unit), cancelled('99')])).toEqual(['partial_without_balance?']);
    expect(
      findings([
        option('o'),
        optionExercise('r', 'o', '80', ['s']),
        stock('s', { date: D, quantity: '80' }),
        cancelled('50'),
      ])
    ).toEqual(['overdraw']);
  });

  it('alone may be released for more than they were granted as', () => {
    expect(paid(unit, '200', [])).toEqual(['quantity_mismatch_uncertain?']);
    for (const type of ['OPTION_NSO', 'OPTION_ISO', 'OPTION']) {
      expect(paid({ compensation_type: type }, '100', [])).toEqual([]);
      expect(paid({ compensation_type: type }, '200', [])).toEqual(['overdraw']);
    }
  });
});

it('lets only performance units return more than their grant to the pool', () => {
  const returned = (fields: OcfJson, quantity: string) =>
    findings([
      option('o', fields),
      release('r', 'o', '60', 's'),
      stock('s', { date: D, quantity: '60' }),
      optionCancellation('c', 'o', '40', { date: LATER }),
      poolReturn('p', 'o', quantity, { date: LATER }),
    ]);
  expect(returned(unit, '101')).toEqual(['return_quantity_uncertain?']);
  expect(returned({}, '100')).toEqual(['return_quantity_uncertain?']);
  expect(returned({}, '101')).toEqual(['return_exceeds_released']);
});

describe('a consolidation of lots from both sides of a split day', () => {
  const merged = (quantity: string, lots: OcfJson[], splits = split(3)) =>
    findings([
      ...lots,
      ...splits,
      consolidation(
        lots.map(({ security_id: id }) => String(id)),
        'm',
        LATER
      ),
      stock('m', { date: LATER, quantity }),
    ]);
  const lot = (id: string, quantity: string, date = D) => stock(id, { date, quantity });

  it('may add up in any mix of units', () => {
    const lots = [lot('a', '14'), lot('b', '13')];
    expect(merged('27', lots)).toEqual([]);
    for (const sum of ['55', '53', '81']) expect(merged(sum, lots)).toEqual(['split_units_ambiguous?']);
    for (const sum of ['26', '54', '82']) expect(merged(sum, lots)).toEqual(['consolidation_sum']);
  });

  it('may mix the days of two splits', () => {
    const lots = [lot('a', '10'), lot('b', '10', '2021-02-01')];
    const splits = [...split(2), ...split(5, '2021-02-01')];
    // 10 or 20 shares of a become five times as many, and b has 10 or 50.
    for (const sum of ['100', '110', '150']) {
      expect(merged(sum, lots, splits)).toEqual(['split_units_ambiguous?']);
    }
    expect(merged('60', lots, splits)).toEqual([]);
    expect(merged('120', lots, splits)).toEqual(['consolidation_sum']);
  });

  it('leaves no doubt about lots of other days', () => {
    const lots = [lot('a', '14', '2020-01-01'), lot('b', '13', '2020-01-01')];
    expect(merged('81', lots)).toEqual([]);
    expect(merged('55', lots)).toEqual(['consolidation_sum']);
  });

  it('is only certain to lie within a range when there are too many mixes to tell', () => {
    // Every mix has a sum of its own.
    const lots = Array.from({ length: 80 }, (_, index) => lot(`l${index}`, `${2n ** BigInt(index)}`));
    const all = 2n ** 80n - 1n;
    const start = performance.now();
    const merge = (quantity: bigint) =>
      merged(`${quantity}`, lots, [...split(3).slice(0, 1), authorize('enough', `${all * 4n}`, { date: D })]);
    expect(merge(all)).toEqual([]);
    expect(merge(all * 2n)).toEqual(['quantity_mismatch_uncertain?']);
    expect(merge(all * 3n + 1n)).toEqual(['consolidation_sum']);
    expect(merge(all - 1n)).toEqual(['consolidation_sum']);
    expect(performance.now() - start).toBeLessThan(20_000);
  });
});

describe('part of a book', () => {
  const partial = (history: OcfJson[]) => findings(history, { scope: 'partial' });
  const lot = [stock('s')];
  const sale = (date = D) => [
    stockTransfer('x', 's', '400', ['t'], { date, balance_security_id: 'b' }),
    stock('t', { date, quantity: '400', stakeholder_id: 'bob' }),
    stock('b', { date, quantity: '600' }),
  ];

  it('may lack the split that explains a quantity', () => {
    const cases: Array<[OcfJson[], string]> = [
      [[...lot, ...sale()], 'overdraw'],
      [[option('o'), optionCancellation('x', 'o', '1000')], 'overdraw'],
      [[...lot, stockCancellation('x', 's', '10')], 'stock_partial_without_balance'],
      [
        [...lot, stockCancellation('x', 's', '10', { balance_security_id: 'b' }), stock('b', { date: D })],
        'balance_quantity',
      ],
      [
        [...lot, stock('t'), consolidation(['s', 't'], 'm', D), stock('m', { date: D, quantity: '2000' })],
        'consolidation_sum',
      ],
      [
        [
          ...lot,
          tx('TX_STOCK_REISSUANCE', 'x', { security_id: 's', resulting_security_ids: ['t'] }),
          stock('t', { date: D, quantity: '1000' }),
        ],
        'reissuance_sum',
      ],
    ];
    for (const [history, rule] of cases) {
      expect(partial(history)).toEqual(['quantity_mismatch_uncertain?']);
      expect(findings(history)).toContain(rule);
    }
    const exercised = [option('o'), optionExercise('x', 'o', '100', ['s']), stock('s', { date: D, quantity: '1000' })];
    expect(partial(exercised)).toEqual(['quantity_mismatch_uncertain?']);
    const accelerated = [
      option('o', { vestings: [{ date: '2025-01-01', amount: '100' }] }),
      acceleration('a', 'o', '500'),
    ];
    expect(partial(accelerated)).toEqual(['acceleration_exceeds_unvested?']);
    expect(findings(accelerated)).toEqual(['acceleration_exceeds_quantity']);
  });

  it('may lack the split between a transfer and its later results', () => {
    const history = (date: string) => [
      stock('s', { quantity: '100' }),
      stockTransfer('x', 's', '100', ['t']),
      stock('t', { date, quantity: '1000', stakeholder_id: 'bob' }),
    ];
    expect(partial(history('2021-01-20'))).toEqual(['quantity_mismatch_uncertain?', 'output_after_event?']);
    expect(partial(history(D))).toEqual(['transfer_results']);
  });

  it('has no such doubt within one day, or about money', () => {
    expect(partial([...lot, ...sale('2020-01-01')])).toEqual(['overdraw']);
    expect(
      partial([
        tx('TX_CONVERTIBLE_ISSUANCE', 'iss-c', {
          date: '2020-01-01',
          security_id: 'c',
          custom_id: 'c',
          stakeholder_id: 'alice',
          security_law_exemptions: [],
          investment_amount: usd('100'),
          convertible_type: 'SAFE',
          conversion_triggers: [
            {
              type: 'ELECTIVE_AT_WILL',
              trigger_id: 't',
              conversion_right: {
                type: 'CONVERTIBLE_CONVERSION_RIGHT',
                conversion_mechanism: { type: 'SAFE_CONVERSION', conversion_mfn: false },
              },
            },
          ],
          seniority: 1,
        }),
        tx('TX_CONVERTIBLE_CANCELLATION', 'x', { security_id: 'c', amount: usd('400'), reason_text: 'Repaid' }),
      ])
    ).toEqual(['overdraw']);
  });

  it('is an error in a full book, where no split explains it', () => {
    expect(findings([...lot, ...sale()])).toEqual(['overdraw']);
    expect(findings([...lot, ...split(10, '2020-06-01'), ...sale()])).toEqual([]);
  });
});

describe('a record that is dated after its event', () => {
  const left = (quantity: string, date = '2021-01-20') =>
    findings([
      stock('s'),
      repurchase('x', 's', '40', { balance_security_id: 'b' }),
      ...split(10, '2021-01-10'),
      stock('b', { date, quantity }),
    ]);

  it('is in the units of its own date', () => {
    expect(left('600')).toEqual(['output_after_event?']);
    // It may repeat the number of the event, which is suspicious.
    expect(left('60')).toEqual(['split_units_ambiguous?', 'output_after_event?']);
    expect(left('61')).toEqual(['balance_quantity', 'output_after_event?']);
    expect(left('6000')).toEqual(['balance_quantity', 'output_after_event?']);
  });

  it('may be on either side of a split of its day', () => {
    expect(left('600', '2021-01-10')).toEqual(['output_after_event?']);
    expect(left('60', '2021-01-10')).toEqual(['split_units_ambiguous?', 'output_after_event?']);
    const sold = (quantity: string) =>
      findings([
        stock('s'),
        stockTransfer('x', 's', '100', ['t']),
        ...split(10, '2021-01-10'),
        stock('t', { date: '2021-01-10', quantity, stakeholder_id: 'bob' }),
      ]);
    expect(sold('1000')).toEqual(['output_after_event?']);
    expect(sold('100')).toEqual(['split_units_ambiguous?', 'output_after_event?']);
    expect(sold('200')).toEqual(['transfer_results', 'output_after_event?']);
  });
});

describe('several events on the days of splits', () => {
  /** Two exercises before the first split on its day, and a cancellation before the second split on its day. */
  const history = (cancelled: string) =>
    findings([
      option('o', { date: D, quantity: '24' }),
      optionExercise('x', 'o', '13', ['s']),
      stock('s', { date: D, quantity: '13' }),
      optionExercise('y', 'o', '1', ['t']),
      stock('t', { date: D, quantity: '1' }),
      ...split(2),
      optionCancellation('z', 'o', cancelled, { date: '2021-02-01' }),
      ...split(4, '2021-02-01'),
    ]);

  it('leave every reading open', () => {
    expect(history('20')).toEqual(['split_units_ambiguous?']);
    // 24 less 13 before the split and 1 after it.
    expect(history('21')).toEqual(['split_units_ambiguous?']);
    expect(history('22')).toEqual(['partial_without_balance?']);
  });

  it('make a mismatch uncertain when there are too many readings to follow', () => {
    const days = Array.from({ length: 8 }, (_, index) => `2021-0${index + 1}-01`);
    const book = [
      option('o', { date: '2020-01-01', quantity: '1000000' }),
      ...days.flatMap((date, index) => [
        optionExercise(`x${index}`, 'o', `${1000 + index}`, [`s${index}`], { date }),
        stock(`s${index}`, { date, quantity: `${1000 + index}` }),
        ...split(3, date),
      ]),
      optionCancellation('z', 'o', '7', { date: LATER }),
    ];
    const { violations } = validateOcfBook(book, { scope: 'partial' });
    expect(violations.filter(({ severity }) => severity === 'error')).toEqual([]);
    expect(violations.map(({ rule }) => rule)).toContain('quantity_mismatch_uncertain');
  });
});

describe('a quantity that a split rounded', () => {
  const ratio = (numerator: string, denominator: string, date: string): OcfJson[] => [
    stockSplit(`split-${date}`, numerator, denominator, { date }),
    authorize(`auth-${date}`, '900000000', { date }),
  ];

  it('may stay off by that when later splits make it whole again', () => {
    // 39 halved is 19 or 20, doubled 38 or 40, and a third of that 12 to 14, while 39 / 3 is exactly 13.
    const history = (taken: string) =>
      findings([
        option('o', { quantity: '39' }),
        ...ratio('1', '2', '2020-03-01'),
        ...ratio('2', '1', '2020-04-01'),
        ...ratio('1', '3', '2020-05-01'),
        optionCancellation('x', 'o', taken),
      ]);
    expect(history('13')).toEqual([]);
    expect(history('12')).toEqual(['split_rounding?']);
    expect(history('9')).toEqual(['partial_without_balance?']);
    expect(history('40')).toEqual(['overdraw']);
  });

  it('may leave a share that grows before its certificate is made', () => {
    // 3 halved is 1.5 or, rounded, 2. One is sold, and the other is 4 when the balance is issued.
    const history = (balance: string) =>
      findings([
        stock('s', { quantity: '3' }),
        ...ratio('1', '2', '2020-06-01'),
        stockTransfer('x', 's', '1', ['t'], { balance_security_id: 'b' }),
        stock('t', { date: D, quantity: '1', stakeholder_id: 'bob' }),
        ...ratio('4', '1', LATER),
        stock('b', { date: LATER, quantity: balance }),
      ]);
    expect(history('4')).toEqual(['split_rounding?', 'output_after_event?']);
    expect(history('20')).toEqual(['balance_quantity', 'output_after_event?']);
  });
});

describe('performance units after a release', () => {
  const after = (cancelled: string, balance?: string, splits: OcfJson[] = []) =>
    findings([
      option('o', unit),
      release('r', 'o', '1', 's'),
      stock('s', { date: D, quantity: '1' }),
      ...splits,
      optionCancellation('x', 'o', cancelled, { date: LATER, balance_security_id: balance && 'b' }),
      ...(balance === undefined ? [] : [option('b', { ...unit, date: LATER, quantity: balance })]),
    ]);

  it('are never more than were granted', () => {
    expect(after('100')).toEqual(['quantity_mismatch_uncertain?']);
    expect(after('10', '90')).toEqual(['quantity_mismatch_uncertain?']);
    expect(after('101')).toEqual(['overdraw']);
    expect(after('10000')).toEqual(['overdraw']);
    expect(after('10', '91')).toEqual(['balance_quantity']);
    expect(after('10', '5000')).toEqual(['balance_quantity']);
  });

  it('are as many more as a split makes them', () => {
    const splits = split(2, '2021-06-01');
    expect(after('200', undefined, splits)).toEqual(['quantity_mismatch_uncertain?']);
    expect(after('10', '190', splits)).toEqual(['quantity_mismatch_uncertain?']);
    expect(after('201', undefined, splits)).toEqual(['overdraw']);
    expect(after('10', '191', splits)).toEqual(['balance_quantity']);
  });
});

describe('a certificate that is dated before its event', () => {
  const EARLY = 'output_before_event?';
  const sold = (quantity: string, ratio: number, taken: string, results: string[] = [quantity]) =>
    findings([
      stock('s', { quantity: '105' }),
      ...split(ratio, '2020-12-31'),
      stockTransfer(
        'x',
        's',
        taken,
        results.map((_, index) => `t${index}`)
      ),
      ...results.map((held, index) =>
        stock(`t${index}`, { date: '2020-12-30', quantity: held, stakeholder_id: 'bob' })
      ),
    ]);

  it('is suspicious, but not an error', () => {
    expect(
      findings([
        stock('s'),
        stockTransfer('x', 's', '100', ['t']),
        stock('t', { date: '2020-12-30', stakeholder_id: 'bob' }),
      ])
    ).toEqual([EARLY]);
  });

  it('may keep the date of the first of its sources, but be no older', () => {
    const joined = (date: string) =>
      findings([
        stock('a'),
        stock('b', { date: '2020-06-01' }),
        consolidation(['a', 'b'], 'm', D),
        stock('m', { date, quantity: '200' }),
      ]);
    expect(joined('2020-01-01')).toEqual([EARLY]);
    expect(joined('2019-12-31')).toEqual(['output_before_source?']);
  });

  it('may do so when its sources come from several events', () => {
    const exercised = (date: string) =>
      findings([
        option('a'),
        option('b', { date: '2020-06-01' }),
        optionExercise('x', 'a', '100', ['m'], { date: '2020-01-15' }),
        optionExercise('y', 'b', '100', ['m'], { date: '2020-06-15' }),
        stock('m', { date, quantity: '200' }),
      ]);
    expect(exercised('2020-01-01')).toEqual([EARLY, EARLY]);
    expect(exercised('2020-01-15')).toEqual([EARLY]);
    expect(exercised('2019-12-31')).toEqual(['output_before_source?', 'output_before_source?']);
    const transferred = (date: string) =>
      findings([
        stock('a'),
        stock('b', { date: '2020-06-01' }),
        stockTransfer('x', 'a', '100', ['m'], { date: '2020-01-15' }),
        stockTransfer('y', 'b', '100', ['m'], { date: '2020-06-15' }),
        stock('m', { date, quantity: '200', stakeholder_id: 'bob' }),
      ]);
    expect(transferred('2020-01-15')).toEqual([EARLY, 'successor_shared?']);
    expect(transferred('2019-12-31')).toEqual(['output_before_source?', 'output_before_source?', 'successor_shared?']);
  });

  it('does not stop an exercise, even when its shares are older than the grant', () => {
    const result = validateOcfBook([
      ...definitions(),
      option('o'),
      optionExercise('x', 'o', '100', ['s']),
      stock('s', { date: '2019-12-31' }),
    ]);
    expect(result.violations.map(({ rule, severity }) => [rule, severity])).toEqual([
      ['output_before_source', 'warning'],
    ]);
    expect(result.ok).toBe(true);
  });

  it('may be in the units from before a split in between', () => {
    expect(sold('1050', 10, '1050')).toEqual([EARLY]);
    expect(sold('105', 10, '1050')).toEqual(['split_units_ambiguous?', EARLY]);
    expect(sold('', 10, '1050', ['100', '5'])).toEqual(['split_units_ambiguous?', EARLY]);
    for (const wrong of ['104', '106', '10500']) expect(sold(wrong, 10, '1050')).toEqual(['transfer_results', EARLY]);
  });

  it('may have had a fraction that the split dropped', () => {
    expect(sold('105', 0.1, '10')).toEqual(['split_rounding?', 'split_units_ambiguous?', EARLY]);
    expect(sold('111', 0.1, '10')).toEqual(['transfer_results', 'split_rounding?', EARLY]);
  });
});

describe('results that are dated after their event', () => {
  const sp = split(10, '2021-01-10');
  const reissued = (results: Array<[quantity: string, date: string]>) =>
    findings([
      stock('s'),
      tx('TX_STOCK_REISSUANCE', 'x', { security_id: 's', resulting_security_ids: results.map((_, i) => `t${i}`) }),
      ...sp,
      ...results.map(([quantity, date], i) => stock(`t${i}`, { date, quantity })),
    ]);
  const LATE = 'output_after_event?';

  it('are in the units of their own date for a reissuance', () => {
    for (const date of ['2021-01-10', '2021-01-20']) {
      expect(reissued([['1000', date]])).toEqual([LATE]);
      expect(reissued([['100', date]])).toEqual(['split_units_ambiguous?', LATE]);
      for (const wrong of ['101', '999', '1001', '10000']) {
        expect(reissued([[wrong, date]])).toEqual(['reissuance_sum', LATE]);
      }
    }
    expect(reissued([['1000', D]])).toEqual(['reissuance_sum']);
  });

  it('may be from both sides of a split', () => {
    const history = (first: string, second: string) =>
      reissued([
        [first, D],
        [second, '2021-01-20'],
      ]);
    expect(history('40', '600')).toEqual([LATE]);
    expect(history('40', '60')).toEqual(['split_units_ambiguous?', LATE]);
    for (const wrong of ['601', '61', '65']) expect(history('40', wrong)).toEqual(['reissuance_sum', LATE]);
    expect(history('40', '5')).toEqual(['reissuance_sum', LATE]);
    expect(history('40', '6000')).toEqual(['reissuance_sum', LATE]);
    const sold = (first: string, second: string) =>
      findings([
        stock('s'),
        stockTransfer('x', 's', '100', ['t', 'u']),
        ...sp,
        stock('t', { date: D, quantity: first, stakeholder_id: 'bob' }),
        stock('u', { date: '2021-01-20', quantity: second, stakeholder_id: 'bob' }),
      ]);
    expect(sold('40', '600')).toEqual([LATE]);
    expect(sold('40', '60')).toEqual(['split_units_ambiguous?', LATE]);
    expect(sold('40', '6000')).toEqual(['transfer_results', LATE]);
  });

  it('may be from both sides of a split of their own day', () => {
    // Of 1,000: 40 from before the split, and 600 from after it.
    const history = (second: string) =>
      reissued([
        ['40', '2021-01-10'],
        [second, '2021-01-10'],
      ]);
    expect(history('960')).toEqual([LATE]);
    expect(history('600')).toEqual(['split_units_ambiguous?', LATE]);
    expect(history('601')).toEqual(['reissuance_sum', LATE]);
    // With too many mixes to try, only the least and the most are certain.
    const many = (least: number) =>
      reissued(Array.from({ length: 12 }, (_, index) => [`${least * 2 ** index}`, '2021-01-10']));
    expect(many(1 / 16)).toEqual(['split_units_ambiguous?', LATE]);
    expect(many(1 / 64)).toEqual(['reissuance_sum', LATE]);
    expect(many(1)).toEqual(['reissuance_sum', LATE]);
  });

  it('may repeat the number for a consolidation', () => {
    const joined = (quantity: string) =>
      findings([
        stock('a'),
        stock('b'),
        consolidation(['a', 'b'], 'm', D),
        ...sp,
        stock('m', { date: LATER, quantity }),
      ]);
    expect(joined('2000')).toEqual([LATE]);
    expect(joined('200')).toEqual(['split_units_ambiguous?', LATE]);
    expect(joined('300')).toEqual(['consolidation_sum', LATE]);
  });

  it('may do so for several transfers into one certificate', () => {
    const shared = (quantity: string, date: string) =>
      findings([
        stock('a'),
        stock('b'),
        stockTransfer('x', 'a', '100', ['m']),
        stockTransfer('y', 'b', '100', ['m']),
        ...sp,
        stock('m', { date, quantity, stakeholder_id: 'bob' }),
      ]);
    for (const date of ['2021-01-10', '2021-01-20']) {
      for (const right of ['200', '2000']) expect(shared(right, date)).toEqual([LATE, LATE, 'successor_shared?']);
      for (const wrong of ['199', '2001']) {
        expect(shared(wrong, date)).toEqual(['successor_claimed_twice', LATE, LATE]);
      }
    }
    expect(shared('2000', D)).toEqual(['successor_claimed_twice']);
  });

  it('hold no more than transfers with several results can bring', () => {
    const history = (quantity: string) =>
      findings([
        stock('a'),
        stock('b'),
        stockTransfer('x', 'a', '100', ['m', 'n']),
        stockTransfer('y', 'b', '100', ['m']),
        stock('m', { date: D, quantity, stakeholder_id: 'bob' }),
        stock('n', { date: D, quantity: '50', stakeholder_id: 'bob' }),
      ]);
    expect(history('150')).toEqual(['successor_shared?']);
    expect(history('99')).toEqual(['successor_claimed_twice']);
    expect(history('201')).toEqual(['successor_claimed_twice']);
  });

  it('are in the units of their own date for a stock conversion', () => {
    const converted = (quantity: string) =>
      findings([
        stockClass('preferred', { class_type: 'PREFERRED', conversion_rights: [ratioRight('common')] }),
        stock('p', { stock_class_id: 'preferred' }),
        tx('TX_STOCK_CONVERSION', 'x', {
          security_id: 'p',
          quantity_converted: '100',
          resulting_security_ids: ['s'],
        }),
        ...sp,
        stock('s', { date: '2021-01-20', quantity }),
      ]);
    expect(converted('1000')).toEqual([LATE]);
    expect(converted('100')).toEqual([LATE]);
    expect(converted('500')).toEqual([LATE, 'stock_conversion_ratio?']);
  });

  it('are in the units of their own date for a warrant', () => {
    const exercised = (quantity: string) =>
      findings([
        warrant('w'),
        tx('TX_WARRANT_EXERCISE', 'x', { security_id: 'w', trigger_id: 't1', resulting_security_ids: ['s'] }),
        ...sp,
        stock('s', { date: '2021-01-20', quantity }),
      ]);
    expect(exercised('1000')).toEqual([LATE]);
    expect(exercised('1001')).toEqual(['warrant_results_exceed', LATE]);
  });

  it('hold what had vested, in the units of their own date', () => {
    const reduced = (quantity: string) =>
      findings([
        stock('s', {
          vestings: [
            { date: '2020-06-01', amount: '50' },
            { date: '2030-01-01', amount: '50' },
          ],
        }),
        repurchase('x', 's', '50', { balance_security_id: 'b' }),
        ...sp,
        stock('b', { date: '2021-01-20', quantity }),
      ]);
    expect(reduced('500')).toEqual([LATE]);
    expect(reduced('510')).toEqual(['balance_quantity', LATE, 'successor_vesting_lost?']);
  });
});

describe('exercises on the day of a split', () => {
  const history = (quantities: string[], cancelled: string, more: OcfJson[] = split(2)) =>
    findings([
      option('o'),
      ...more,
      ...quantities.flatMap((quantity, index) => [
        optionExercise(`x${index}`, 'o', quantity, [`s${index}`]),
        stock(`s${index}`, { date: D, quantity }),
      ]),
      optionCancellation('y', 'o', cancelled, { date: LATER }),
    ]);

  it('may be on either side of it in any order', () => {
    for (const quantities of [
      ['50', '40'],
      ['40', '50'],
    ]) {
      // Of 200: both after the split, either one before it, or both.
      expect(history(quantities, '110')).toEqual([]);
      for (const left of ['60', '70', '20']) expect(history(quantities, left)).toEqual(['split_units_ambiguous?']);
      for (const left of ['61', '19', '100']) expect(history(quantities, left)).toEqual(['partial_without_balance?']);
      expect(history(quantities, '111')).toEqual(['overdraw']);
    }
  });

  it('may be between a reverse split and the split that follows on the same day', () => {
    const exercised = (date: string) =>
      findings([
        option('o'),
        stockSplit('down', '1', '2', { date }),
        stockSplit('up', '2', '1', { date }),
        optionExercise('x', 'o', '50', ['s']),
        stock('s', { date: '2021-01-02', quantity: '100' }),
      ]);
    expect(exercised(D)).toContain('quantity_mismatch_uncertain?');
    expect(exercised(D)).not.toContain('exercise_output_exceeds');
    expect(exercised('2021-01-05')).toContain('exercise_output_exceeds');
  });

  it('may be on either side of a reverse split', () => {
    const reverse = [stockSplit('sp', '1', '2', { date: D })];
    // Of 50: 10 in new units and 20 in old ones are 20.
    expect(history(['10', '20'], '30', reverse)).toEqual(['split_units_ambiguous?']);
    expect(history(['20', '10'], '30', reverse)).toEqual(['split_units_ambiguous?']);
    expect(history(['20', '10'], '71', reverse)).toEqual(['overdraw']);
  });

  it('may be so many that only their range is certain', () => {
    const quantities = Array.from({ length: 40 }, (_, index) => `${1000 + 2 ** (index % 10)}`);
    const taken = quantities.reduce((sum, quantity) => sum + Number(quantity), 0);
    const most = 2_000_000 - taken;
    const least = 2_000_000 - 2 * taken;
    const outcome = (cancelled: number) =>
      findings([
        option('o', { quantity: '1000000' }),
        ...split(2),
        ...quantities.flatMap((quantity, index) => [
          optionExercise(`x${index}`, 'o', quantity, [`s${index}`]),
          stock(`s${index}`, { date: D, quantity }),
        ]),
        optionCancellation('y', 'o', `${cancelled}`, { date: LATER }),
      ]);
    expect(outcome(most)).toEqual([]);
    expect(outcome(least)).toEqual(['split_units_ambiguous?']);
    expect(outcome(most - 5)).toEqual(['quantity_mismatch_uncertain?']);
    expect(outcome(most + 1)).toEqual(['overdraw']);
    expect(outcome(least - 1)).toEqual(['partial_without_balance?']);
  });
});

describe('transfers in units that are not known', () => {
  const wide = [stockClass('b'), stockPlan('wide', { stock_class_ids: ['common', 'b'] })];
  const grant = (id: string, fields: OcfJson = {}) =>
    option(id, { stock_plan_id: 'wide', stock_class_id: undefined, ...fields });
  const sale = (id: string, from: string) =>
    tx('TX_EQUITY_COMPENSATION_TRANSFER', id, { security_id: from, quantity: '100', resulting_security_ids: ['t'] });
  const sold = (sources: string[], quantity: string, date: string, more: OcfJson[]) =>
    findings([
      ...wide,
      ...sources.flatMap((id) => [grant(id), sale(`sale-${id}`, id)]),
      grant('t', { quantity, date, stakeholder_id: 'bob' }),
      ...more,
    ]).filter((rule) => !['output_after_event?', 'plan_split_ambiguous?', 'grant_class_unclear?'].includes(rule));

  it('may be scaled by a split of any class of the plan', () => {
    const between = split(2, '2021-01-05');
    expect(sold(['o'], '200', '2021-01-10', between)).toEqual(['quantity_mismatch_uncertain?']);
    expect(sold(['o', 'p'], '400', '2021-01-10', between)).toEqual(['successor_shared?']);
    expect(sold(['o'], '200', '2021-01-05', between)).toEqual(['quantity_mismatch_uncertain?']);
    expect(sold(['o'], '200', D, split(2))).toEqual(['quantity_mismatch_uncertain?']);
  });

  it('are certain within one day without a split', () => {
    const later = split(2, '2021-01-05');
    expect(sold(['o'], '200', D, later)).toEqual(['transfer_results']);
    expect(sold(['o', 'p'], '400', D, later)).toEqual(['successor_claimed_twice']);
    expect(sold(['o'], '200', '2021-01-10', [])).toEqual(['transfer_results']);
  });

  it('may be into one certificate of another class', () => {
    expect(
      findings([
        stockClass('b'),
        ...['s', 't'].flatMap((id) => [stock(id), stockTransfer(`x-${id}`, id, '100', ['u'])]),
        stock('u', { stock_class_id: 'b', date: D, quantity: '300', stakeholder_id: 'bob' }),
      ])
    ).toEqual(['successor_shared?', 'transfer_other_class?', 'transfer_other_class?']);
  });
});

describe('a certificate that was reissued ahead of its split', () => {
  const EARLY = '2021-01-05';
  const reissuance = (id: string, from: string, to: string, fields: OcfJson = {}) =>
    tx('TX_STOCK_REISSUANCE', id, { security_id: from, resulting_security_ids: [to], ...fields });
  const history = (more: OcfJson[]) =>
    findings([
      stock('a'),
      reissuance('x', 'a', 'm', { date: EARLY, split_transaction_id: 'split-2021-01-10' }),
      stock('m', { date: EARLY, quantity: '200' }),
      ...split(2, '2021-01-10'),
      ...more,
    ]).filter((rule) => rule !== 'reissuance_split_mismatch');
  const NEXT = '2021-01-07';
  const cancelled = (from: string, quantity: string) => stockCancellation('z', from, quantity, { date: LATER });

  it('leaves balances and further certificates in the units after it', () => {
    const balance = (quantity: string) =>
      history([
        stockCancellation('y', 'm', '50', { date: NEXT, balance_security_id: 'b' }),
        stock('b', { date: NEXT, quantity: '150' }),
        cancelled('b', quantity),
      ]);
    expect(balance('150')).toEqual([]);
    expect(balance('300')).toEqual(['overdraw']);
    const again = (quantity: string) =>
      history([
        reissuance('y', 'm', 'n', { date: NEXT }),
        stock('n', { date: NEXT, quantity: '200' }),
        cancelled('n', quantity),
      ]);
    expect(again('200')).toEqual([]);
    expect(again('400')).toEqual(['overdraw']);
  });

  it('goes on so through transfers, also into certificates of a later day', () => {
    const sold = (date: string, quantity: string) =>
      history([
        stockTransfer('y', 'm', '200', ['n'], { date: NEXT }),
        stock('n', { date, quantity, stakeholder_id: 'bob' }),
        cancelled('n', quantity),
      ]);
    expect(sold(NEXT, '200')).toEqual([]);
    expect(sold('2021-01-20', '200')).toEqual(['output_after_event?']);
    expect(sold('2021-01-20', '400')).toEqual(['transfer_results', 'output_after_event?']);
  });

  it('may be reissued again ahead of another split, after which its quantity is not certain', () => {
    const again = (more: OcfJson[]) =>
      history([
        reissuance('y', 'm', 'n', { date: NEXT, split_transaction_id: 'split-2021-02-01' }),
        stock('n', { date: NEXT, quantity: '600' }),
        ...split(3, '2021-02-01'),
        ...more,
      ]);
    expect(again([cancelled('n', '600')])).toEqual(['quantity_mismatch_uncertain?']);
    const sold = (date: string, quantity: string) =>
      again([
        stockTransfer('t', 'n', '600', ['o'], { date }),
        stock('o', { date, quantity: '600', stakeholder_id: 'bob' }),
        cancelled('o', quantity),
      ]);
    expect(sold('2021-01-08', '600')).toEqual(['quantity_mismatch_uncertain?']);
    // After the first split only the second is still to come.
    expect(sold('2021-01-20', '600')).toEqual(['quantity_mismatch_uncertain?']);
    expect(sold('2021-02-02', '500')).toEqual(['stock_partial_without_balance', 'quantity_mismatch_uncertain?']);
  });

  it('may be reissued again ahead of an earlier split, and sold between the two', () => {
    const sold = (date: string, cancelledQuantity: string) =>
      history([
        reissuance('w', 'm', 'n', { date: NEXT, split_transaction_id: 'split-2021-01-08' }),
        stock('n', { date: NEXT, quantity: '600' }),
        ...split(3, '2021-01-08'),
        stockTransfer('t', 'n', '600', ['o'], { date }),
        stock('o', { date, quantity: '600', stakeholder_id: 'bob' }),
        stockTransfer('u', 'o', '600', ['p'], { date }),
        stock('p', { date, quantity: '600' }),
        cancelled('p', cancelledQuantity),
      ]);
    expect(sold('2021-01-09', '600')).toEqual(['quantity_mismatch_uncertain?']);
    expect(sold('2021-01-11', '600')).not.toContain('stock_partial_without_balance');
    expect(sold('2021-01-11', '500')).toContain('stock_partial_without_balance');
  });

  it('may come from one that was issued on the day of an earlier split, in the units before that', () => {
    const early = (quantity: string) =>
      findings([
        stock('a', { date: '2020-06-01' }),
        ...split(2, '2020-06-01'),
        reissuance('x', 'a', 'm', { date: EARLY, split_transaction_id: 'split-2021-01-10' }),
        stock('m', { date: EARLY, quantity }),
        ...split(3, '2021-01-10'),
        cancelled('m', quantity),
      ]).filter((rule) => rule !== 'reissuance_split_mismatch');
    expect(early('300')).toEqual([]);
    expect(early('600')).toEqual(['split_units_ambiguous?']);
    expect(early('900')).toContain('reissuance_sum');
  });

  it('is scaled by the split when it states the shares from before it', () => {
    const naive = (more: OcfJson[]) =>
      findings([
        stock('a'),
        reissuance('x', 'a', 'm', { date: EARLY, split_transaction_id: 'split-2021-01-10' }),
        stock('m', { date: EARLY, quantity: '100' }),
        ...split(2, '2021-01-10'),
        ...more,
      ]).filter((rule) => rule !== 'reissuance_split_mismatch');
    expect(naive([cancelled('m', '200')])).toEqual(['split_units_ambiguous?']);
    expect(naive([cancelled('m', '300')])).toEqual(['overdraw', 'split_units_ambiguous?']);
  });

  it('makes a certificate with other lots, whose number tells its units', () => {
    const joined = (quantity: string, more: OcfJson[]) =>
      history([stock('b'), consolidation(['m', 'b'], 'n', NEXT), stock('n', { date: NEXT, quantity }), ...more]);
    const known = 'quantity_mismatch_uncertain?';
    for (const quantity of ['200', '400']) {
      expect(joined(quantity, [cancelled('n', '400')])).toEqual([known]);
      expect(joined(quantity, [cancelled('n', '500')]).sort()).toEqual(['overdraw', known]);
      const again = [
        reissuance('y', 'n', 'o', { date: '2021-01-08' }),
        stock('o', { date: '2021-01-08', quantity }),
        cancelled('o', '400'),
      ];
      expect(joined(quantity, again)).toEqual([known]);
    }
  });

  it('may be sold with others into one certificate of either units', () => {
    const sold = (quantity: string, taken: string) =>
      history([
        stock('b'),
        stockTransfer('y', 'm', '200', ['n'], { date: NEXT }),
        stockTransfer('w', 'b', '100', ['n'], { date: NEXT }),
        stock('n', { date: NEXT, quantity, stakeholder_id: 'bob' }),
        cancelled('n', taken),
      ]).filter((rule) => !rule.endsWith('?'));
    expect(sold('200', '400')).toEqual([]);
    expect(sold('400', '400')).toEqual([]);
    expect(sold('400', '800')).toEqual(['overdraw']);
  });

  it('cannot be compared with lots in the units before it', () => {
    const joined = (quantity: string) =>
      history([stock('b'), consolidation(['m', 'b'], 'n', NEXT), stock('n', { date: '2021-01-20', quantity })]);
    expect(joined('400')).toEqual(['quantity_mismatch_uncertain?', 'output_after_event?']);
  });
});
