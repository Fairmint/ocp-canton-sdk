import { validateOcfBook } from '../../../src';
import { findings } from './bookFindings';
import {
  authorize,
  exerciseTrigger,
  option,
  optionExercise,
  ratioMechanism,
  ratioRight,
  stock,
  stockClass,
  stockPlan,
  tx,
  warrant,
  type OcfJson,
} from './bookFixtures';
import { day, largeBook } from './largeBook';

describe('a large legal book', () => {
  // About twenty seconds on a busy four-core machine. The bound only has to catch work that grows with the square.
  const LIMIT_MS = 120_000;

  it(
    'of 200,000 objects gives no finding, in time that grows with its size',
    () => {
      const book = largeBook(8_000);
      const start = performance.now();
      const report = validateOcfBook(book, { asOf: '2024-01-01' });
      const elapsed = performance.now() - start;

      expect(report.violations.slice(0, 5)).toEqual([]);
      expect(report.ok).toBe(true);
      expect(report.counts.objects).toBeGreaterThan(200_000);
      expect(elapsed).toBeLessThan(LIMIT_MS);
    },
    LIMIT_MS * 2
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

/**
 * Lists that many events have in common. Reading one of them again for every event takes from forty seconds to several
 * minutes at this size. Once is enough, and takes a few seconds, or up to twenty for the largest of these books on a busy
 * machine.
 */
describe('one list for thousands of events', () => {
  const COUNT = 20_000;
  const LIMIT_MS = 20_000;
  /** For the largest books, where the repeated reading takes nearly two minutes or more. */
  const LARGE_LIMIT_MS = 60_000;
  const each = (make: (index: number) => OcfJson[]): OcfJson[] =>
    Array.from({ length: COUNT }, (_, index) => make(index)).flat();
  const authorized = { initial_shares_authorized: '100000000' };
  const exercised = (quantity: string) => [
    ...each((index) => [
      option(`o${index}`, { stock_plan_id: 'wide', stock_class_id: 'b' }),
      optionExercise(`x${index}`, `o${index}`, '100', ['s']),
    ]),
    stock('s', { stock_class_id: 'b', date: '2021-01-01', quantity }),
  ];
  const wide = [
    stockClass('b', authorized),
    stockPlan('wide', { stock_class_ids: ['b'], initial_shares_reserved: '2000000' }),
  ];

  it.each<[string, OcfJson[], string[], number?]>([
    ['the claims on a shared certificate', [...wide, ...exercised('2000000')], ['successor_shared?']],
    [
      'the claims on a certificate of one share too many',
      [...wide, ...exercised('2000001')],
      ['exercise_output_exceeds', 'successor_shared?'],
    ],
    [
      'the conversion ratios of a class',
      [
        stockClass('b', authorized),
        stockClass('preferred', { ...authorized, class_type: 'PREFERRED', conversion_rights: [ratioRight('b')] }),
        ...each((index) => [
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
      LARGE_LIMIT_MS,
    ],
    [
      'the triggers of a warrant',
      [
        stockClass('b', authorized),
        warrant('w', {
          quantity: `${COUNT}`,
          exercise_triggers: Array.from({ length: COUNT }, (_, index) => exerciseTrigger(`t${index}`, 'b')),
        }),
        ...each((index) => [
          tx('TX_WARRANT_EXERCISE', `x${index}`, {
            security_id: 'w',
            trigger_id: `t${index}`,
            resulting_security_ids: [`s${index}`],
          }),
          stock(`s${index}`, { stock_class_id: 'b', date: '2021-01-01', quantity: '1' }),
        ]),
      ],
      ['warrant_second_exercise?'],
      LARGE_LIMIT_MS,
    ],
    [
      'the classes of a plan',
      [
        stockPlan('wide', {
          stock_class_ids: Array.from({ length: COUNT }, (_, index) => `c${index}`),
          initial_shares_reserved: '2000000',
        }),
        ...each((index) => [
          stockClass(`c${index}`),
          option(`o${index}`, { stock_plan_id: 'wide', stock_class_id: undefined }),
        ]),
      ],
      [],
    ],
  ])(
    'is read once: %s',
    (_name, history, expected, limit = LIMIT_MS) => {
      const start = performance.now();
      expect(findings(history)).toEqual(expected);
      expect(performance.now() - start).toBeLessThan(limit);
    },
    LARGE_LIMIT_MS * 2
  );

  it(
    'takes more changes of one authorization than a function takes arguments',
    () => {
      const changes = Array.from({ length: 150_000 }, (_, index) =>
        authorize(`a${index}`, `${index}`, { date: day(index % 700) })
      );
      expect(findings(changes)).toEqual([]);
    },
    LARGE_LIMIT_MS * 2
  );
});
