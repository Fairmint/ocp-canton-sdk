import { validateOcfBook } from '../../../src';
import { findings } from './bookFindings';
import {
  authorize,
  condition,
  exerciseTrigger,
  monthsAfter,
  ON_START,
  option,
  optionCancellation,
  optionExercise,
  poolReturn,
  ratioMechanism,
  ratioRight,
  stock,
  stockCancellation,
  stockClass,
  stockPlan,
  stockSplit,
  stockTransfer,
  tx,
  vestingTerms,
  warrant,
  type OcfJson,
} from './bookFixtures';
import { day, largeBook } from './largeBook';

/** Sixteen times the input takes up to sixteen times as long, or 256 times when the work grows with the square. */
const GROWTH = 16;
const GROWTH_LIMIT = 40;
const ATTEMPTS = 3;
const TIMEOUT_MS = 300_000;

/**
 * Expects the time of some work to grow with the size of its input. It compares two sizes instead of setting a limit, and
 * counts the processor time of this process, so that neither a slow nor a busy machine matters. What disturbs a run only
 * makes it longer, so the shortest of several counts.
 */
function expectLinearGrowth(size: number, prepare: (size: number) => () => void, growthLimit = GROWTH_LIMIT): void {
  const timeOf = (run: () => void): number => {
    const start = process.cpuUsage();
    run();
    const { user, system } = process.cpuUsage(start);
    return user + system;
  };
  const shortest = (run: () => void): number => Math.min(...Array.from({ length: ATTEMPTS }, () => timeOf(run)));

  const [small, large] = [prepare(size / GROWTH), prepare(size)];
  // The first runs also compile the code.
  shortest(small);
  const limit = shortest(small) * growthLimit;
  let time = timeOf(large);
  for (let attempt = 1; attempt < ATTEMPTS && time >= limit; attempt += 1) time = Math.min(time, timeOf(large));
  expect(time).toBeLessThan(limit);
}

describe('a large legal book', () => {
  /** Less, because a part of the book has the same size for any number of holders. */
  const BOOK_GROWTH_LIMIT = 20;

  it(
    'gives no finding, in time that grows with its size',
    () => {
      expectLinearGrowth(
        1_600,
        (holders) => {
          const book = largeBook(holders);
          return () => {
            const report = validateOcfBook(book, { asOf: '2024-01-01' });
            expect(report.violations.slice(0, 5)).toEqual([]);
            expect(report.ok).toBe(true);
            expect(report.counts.objects).toBeGreaterThan(25 * holders);
          };
        },
        BOOK_GROWTH_LIMIT
      );
    },
    TIMEOUT_MS
  );

  it('with one fault among many objects gives only the findings that follow from it', () => {
    const book = largeBook(200).map((object) =>
      object.id === 'forfeit-150' ? { ...object, quantity: '490' } : object
    );
    expect(validateOcfBook(book).violations).toMatchObject([
      {
        rule: 'partial_without_balance',
        subject: 'TX_EQUITY_COMPENSATION_CANCELLATION:forfeit-150',
        details: { expected: '500', actual: '490', remainder: '10' },
      },
      {
        rule: 'return_quantity_uncertain',
        subject: 'TX_STOCK_PLAN_RETURN_TO_POOL:returned-150',
        details: { returned: '500', released: '490' },
        causedBy: { rule: 'partial_without_balance' },
      },
    ]);
  });

  it('with a few shares too many exceeds every limit it counts against', () => {
    const book = largeBook(200).map((object) =>
      object.id === 'iss-called-7' ? { ...object, quantity: '110' } : object
    );
    expect(validateOcfBook(book).violations.map(({ rule }) => rule)).toEqual([
      'warrant_results_exceed',
      'class_over_authorized',
      'issuer_over_authorized',
    ]);
  });
});

/** Lists that many events have in common. Reading one of them again for every event takes time that grows with the square. */
describe('one list for thousands of events', () => {
  const COUNT = 8_000;
  const each = (count: number, make: (index: number) => OcfJson[]): OcfJson[] =>
    Array.from({ length: count }, (_, index) => make(index)).flat();
  const authorized = { initial_shares_authorized: '100000000' };
  /** Exercises of 100 shares each that all result in one certificate. */
  const exercised = (count: number, quantity: number) => [
    stockClass('b', authorized),
    stockPlan('wide', { stock_class_ids: ['b'], initial_shares_reserved: `${count * 100}` }),
    ...each(count, (index) => [
      option(`o${index}`, { stock_plan_id: 'wide', stock_class_id: 'b' }),
      optionExercise(`x${index}`, `o${index}`, '100', ['s']),
    ]),
    stock('s', { stock_class_id: 'b', date: '2021-01-01', quantity: `${quantity}` }),
  ];

  it.each<[string, (count: number) => OcfJson[], string[]]>([
    ['the claims on a shared certificate', (count) => exercised(count, count * 100), []],
    [
      'the claims on a certificate of one share too many',
      (count) => exercised(count, count * 100 + 1),
      ['exercise_output_exceeds', 'successor_shared?'],
    ],
    [
      'the share numbers of a certificate for many transfers',
      (count) => {
        const numbers = (index: number) => ({
          starting_share_number: `${2 * index + 1}`,
          ending_share_number: `${2 * index + 1}`,
        });
        const ofAll = Array.from({ length: count }, (_, index) => numbers(index));
        return [
          stockClass('b', authorized),
          ...each(count, (index) => [
            stock(`s${index}`, { stock_class_id: 'b', quantity: '1', share_numbers_issued: [numbers(index)] }),
            stockTransfer(`x${index}`, `s${index}`, '1', ['m']),
          ]),
          stock('m', {
            stock_class_id: 'b',
            stakeholder_id: 'bob',
            date: '2021-01-01',
            quantity: `${count}`,
            share_numbers_issued: ofAll,
          }),
        ];
      },
      ['successor_shared?'],
    ],
    [
      'the claims on a certificate for vested shares',
      (count) => [
        stockClass('b', authorized),
        ...each(count, (index) => [
          stock(`l${index}`, { stock_class_id: 'b', vestings: [{ date: '2020-06-01', amount: '100' }] }),
          stockTransfer(`x${index}`, `l${index}`, '100', ['s']),
        ]),
        stock('s', { stock_class_id: 'b', stakeholder_id: 'bob', date: '2021-01-01', quantity: `${count * 100}` }),
      ],
      ['successor_shared?'],
    ],
    [
      'the certificates that one reissuance for a split makes',
      (count) => {
        const ids = Array.from({ length: count }, (_, index) => `s${index}`);
        return [
          stockClass('b', { initial_shares_authorized: 'UNLIMITED' }),
          stock('l', { stock_class_id: 'b', quantity: `${count * 100}` }),
          stockSplit('sp', '2', '1', { stock_class_id: 'b' }),
          tx('TX_STOCK_REISSUANCE', 'x', {
            security_id: 'l',
            split_transaction_id: 'sp',
            resulting_security_ids: ids,
          }),
          ...ids.map((id) => stock(id, { stock_class_id: 'b', date: '2021-01-01', quantity: '200' })),
        ];
      },
      [],
    ],
    [
      'the conversion ratios of a class',
      (count) => [
        stockClass('b', authorized),
        stockClass('preferred', { ...authorized, class_type: 'PREFERRED', conversion_rights: [ratioRight('b')] }),
        ...each(count, (index) => [
          tx('TX_STOCK_CLASS_CONVERSION_RATIO_ADJUSTMENT', `r${index}`, {
            stock_class_id: 'preferred',
            new_ratio_conversion_mechanism: ratioMechanism(),
            date: day(index),
          }),
          stock(`p${index}`, { stock_class_id: 'preferred' }),
          tx('TX_STOCK_CONVERSION', `x${index}`, {
            security_id: `p${index}`,
            quantity_converted: '100',
            resulting_security_ids: [`s${index}`],
            date: day(index),
          }),
          stock(`s${index}`, { stock_class_id: 'b', date: day(index) }),
        ]),
      ],
      [],
    ],
    [
      'the triggers of a warrant',
      (count) => [
        stockClass('b', authorized),
        warrant('w', {
          quantity: `${count}`,
          exercise_triggers: Array.from({ length: count }, (_, index) => exerciseTrigger(`t${index}`, 'b')),
        }),
        ...each(count, (index) => [
          tx('TX_WARRANT_EXERCISE', `x${index}`, {
            security_id: 'w',
            trigger_id: `t${index}`,
            resulting_security_ids: [`s${index}`],
          }),
          stock(`s${index}`, { stock_class_id: 'b', date: '2021-01-01', quantity: '1' }),
        ]),
      ],
      ['warrant_second_exercise?'],
    ],
    [
      'the classes of a plan',
      (count) => [
        stockPlan('wide', {
          stock_class_ids: Array.from({ length: count }, (_, index) => `c${index}`),
          initial_shares_reserved: `${count * 100}`,
        }),
        ...each(count, (index) => [
          stockClass(`c${index}`),
          option(`o${index}`, { stock_plan_id: 'wide', stock_class_id: undefined }),
        ]),
      ],
      ['grant_class_unclear?'],
    ],
  ])(
    'is read once: %s',
    (_name, make, expected) => {
      expectLinearGrowth(COUNT, (count) => {
        const history = make(count);
        return () => expect(findings(history)).toEqual(expected);
      });
    },
    TIMEOUT_MS
  );

  it.each<[string, (count: number) => OcfJson[], string[]]>([
    [
      'the partial events that leave the rest in one security',
      (count) => [
        stockPlan('wide', { initial_shares_reserved: `${2 * count}` }),
        option('o', { stock_plan_id: 'wide', quantity: `${2 * count}` }),
        ...each(count, (index) => [optionCancellation(`x${index}`, 'o', '1', { date: day(index) })]),
        option('p', { stock_plan_id: 'wide', quantity: `${count}`, date: day(count) }),
        poolReturn('r', 'o', `${count}`, { stock_plan_id: 'wide', date: day(count) }),
      ],
      ['partial_without_balance?'],
    ],
    [
      'the issuances that look like the balances of one security',
      (count) => [
        stockClass('b', { initial_shares_authorized: `${2 * count}` }),
        stock('s', { stock_class_id: 'b', quantity: `${2 * count}` }),
        ...each(count, (index) => [
          stockCancellation(`x${index}`, 's', '1', { date: day(index) }),
          stock(`t${index}`, { stock_class_id: 'b', quantity: `${2 * count - index - 1}`, date: day(index) }),
        ]),
      ],
      ['class_over_authorized?', 'stock_partial_without_balance', 'unlinked_successor?'],
    ],
  ])(
    'is read once: %s',
    (_name, make, expected) => {
      expectLinearGrowth(COUNT, (count) => {
        const history = make(count);
        return () => expect([...new Set(findings(history))].sort()).toEqual(expected);
      });
    },
    TIMEOUT_MS
  );

  it(
    'follows transfers that each share a certificate with the next',
    () => {
      expectLinearGrowth(COUNT, (count) => {
        const history = [
          stockClass('b', authorized),
          ...each(count, (index) => [
            stock(`s${index}`, { stock_class_id: 'b' }),
            stockTransfer(`x${index}`, `s${index}`, '100', [`t${index}`, `t${index + 1}`], { date: day(index) }),
            stock(`t${index}`, { stock_class_id: 'b', stakeholder_id: 'bob', date: day(index) }),
          ]),
          stock(`t${count}`, { stock_class_id: 'b', stakeholder_id: 'bob', date: day(count) }),
        ];
        return () => expect(new Set(findings(history))).toEqual(new Set(['transfer_results', 'successor_shared?']));
      });
    },
    TIMEOUT_MS
  );

  it(
    'reads the certificates that two transfers share once',
    () => {
      expectLinearGrowth(COUNT, (count) => {
        const results = Array.from({ length: count }, (_, index) => `r${index}`);
        const history = [
          ...['s', 't'].flatMap((id) => [
            stock(id, { quantity: `${count}` }),
            stockTransfer(`x-${id}`, id, `${count}`, results),
          ]),
          ...results.map((id) => stock(id, { stakeholder_id: 'bob', date: '2021-01-01', quantity: '2' })),
        ];
        return () => expect(new Set(findings(history))).toEqual(new Set(['successor_shared?']));
      });
    },
    TIMEOUT_MS
  );

  it(
    'follows vesting conditions that all count from different ones only as far as it can',
    () => {
      // Searching to the end takes about 50 times as long.
      expectLinearGrowth(
        16_000,
        (count) => {
          const conditions = Array.from({ length: count }, (_, index) =>
            condition(
              `c${index}`,
              index === 0 ? ON_START : monthsAfter(`c${Math.floor(index / 2)}`),
              index + 1 < count ? [`c${index + 1}`] : [],
              { portion: { numerator: '1', denominator: `${count}` } }
            )
          );
          const history = [vestingTerms('v', conditions)];
          return () => expect(findings(history)).toEqual([]);
        },
        25
      );
    },
    TIMEOUT_MS
  );

  it(
    'takes more changes of one authorization than a function takes arguments',
    () => {
      const changes = Array.from({ length: 150_000 }, (_, index) =>
        authorize(`a${index}`, `${index}`, { date: day(index % 700) })
      );
      expect(new Set(findings(changes))).toEqual(new Set(['same_day_totals_differ?']));
    },
    TIMEOUT_MS
  );
});
