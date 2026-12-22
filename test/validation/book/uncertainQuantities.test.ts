import { validateOcfBook } from '../../../src';
import { findings } from './bookFindings';
import {
  acceleration,
  authorize,
  exerciseTrigger,
  option,
  optionCancellation,
  optionExercise,
  stock,
  stockCancellation,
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
    expect(findings([option('o', unit), cancelled('99')])).toEqual(['partial_without_balance']);
    expect(
      findings([
        option('o'),
        optionExercise('r', 'o', '80', ['s']),
        stock('s', { date: D, quantity: '80' }),
        cancelled('50'),
      ])
    ).toEqual(['overdraw']);
  });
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
    const lots = Array.from({ length: 200 }, (_, index) => lot(`l${index}`, `${2n ** BigInt(index)}`));
    const all = 2n ** 200n - 1n;
    const start = performance.now();
    const merge = (quantity: bigint) =>
      merged(`${quantity}`, lots, [...split(3), authorize('enough', `${all * 4n}`, { date: D })]);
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
      [[...lot, stockCancellation('x', 's', '10')], 'partial_without_balance'],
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
    expect(history('22')).toEqual(['partial_without_balance']);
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
    expect(history('9')).toEqual(['partial_without_balance']);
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
