import { OCF_BOOK_RULES, validateOcfBook, type OcfBookRuleId } from '../../../src';
import {
  authorize,
  definitions,
  issuer,
  option,
  optionCancellation,
  optionExercise,
  ratioMechanism,
  ratioRight,
  safe,
  safeTrigger,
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
  warrant,
} from './bookFixtures';

interface RuleCase {
  /** A book as close to the failing one as possible that breaks no rule at all. */
  readonly passes: unknown[];
  readonly fails: unknown[];
  /** Other rules that the failing book cannot help breaking. */
  readonly also?: readonly OcfBookRuleId[];
}

/** A case on top of the standard definitions. */
const book = (passes: unknown[], fails: unknown[], also: OcfBookRuleId[] = []): RuleCase => ({
  passes: [...definitions(), ...passes],
  fails: [...definitions(), ...fails],
  also,
});

const convert = (id: string, from: string, to: string[], fields: Record<string, unknown> = {}) =>
  tx('TX_CONVERTIBLE_CONVERSION', id, {
    security_id: from,
    resulting_security_ids: to,
    reason_text: 'Round',
    trigger_id: 'c1',
    ...fields,
  });
const reissue = (id: string, from: string, to: string[], fields: Record<string, unknown> = {}) =>
  tx('TX_STOCK_REISSUANCE', id, { security_id: from, resulting_security_ids: to, ...fields });
const consolidate = (id: string, from: string[], to: string) =>
  tx('TX_STOCK_CONSOLIDATION', id, { security_ids: from, resulting_security_id: to });
const accept = (id: string, from: string, fields: Record<string, unknown> = {}) =>
  tx('TX_STOCK_ACCEPTANCE', id, { security_id: from, ...fields });
const release = (id: string, from: string, to: string[], fields: Record<string, unknown> = {}) =>
  tx('TX_EQUITY_COMPENSATION_RELEASE', id, {
    security_id: from,
    quantity: '100',
    release_price: usd('1'),
    settlement_date: '2021-01-03',
    resulting_security_ids: to,
    ...fields,
  });
const financing = (id: string, issuanceIds: string[]) => ({
  object_type: 'FINANCING',
  id,
  name: 'Seed',
  date: '2020-01-01',
  issuance_ids: issuanceIds,
});
const document = (objectType: string, objectId: string) => ({
  object_type: 'DOCUMENT',
  id: 'doc',
  uri: 'https://example.com/doc',
  md5: 'd41d8cd98f00b204e9800998ecf8427e',
  related_objects: [{ object_type: objectType, object_id: objectId }],
});
const capitalization = (fields: Record<string, unknown>) => ({
  include_stock_class_ids: ['common'],
  include_stock_plans_ids: ['plan'],
  include_security_ids: [],
  exclude_security_ids: [],
  ...fields,
});

const on = (date: string) => ({ date });
const D = '2021-01-01';

const CASES: Record<OcfBookRuleId, RuleCase> = {
  unreadable_object: book([], [42]),
  schema_violation: book([stock('s')], [stock('s', { share_price: undefined })]),

  duplicate_object_id: book([stakeholder('carol')], [stakeholder('alice')]),
  object_id_reused_across_types: book([stakeholder('carol')], [stakeholder('common')]),
  duplicate_security_id: book([stock('s'), warrant('w')], [stock('s'), warrant('s', { id: 'other' })]),
  security_id_equals_issuance_id: book([stock('s')], [stock('s', { id: 's' })]),
  issuer_count: { passes: definitions(), fails: [...definitions(), issuer({ id: 'second' })] },
  empty_identifier: book([stakeholder('carol')], [stakeholder('')]),
  probable_duplicate_record: book(
    [stock('s'), stock('t', { custom_id: 'CS-2' })],
    [stock('s'), stock('t', { custom_id: 'CS-s' })],
    ['duplicate_custom_id']
  ),
  duplicate_custom_id: book(
    // The new certificate keeps the number of the one it replaces.
    [stock('s'), reissue('r', 's', ['t']), stock('t', { custom_id: 'CS-s', date: D })],
    [stock('s'), stock('t', { custom_id: 'CS-s', date: D })]
  ),

  missing_stakeholder: book([stock('s')], [stock('s', { stakeholder_id: 'ghost' })]),
  missing_stock_class: book([stock('s')], [stock('s', { stock_class_id: 'ghost' })]),
  missing_stock_plan: book([option('o')], [option('o', { stock_plan_id: 'ghost' })]),
  missing_vesting_terms: book(
    [option('o', { vesting_terms_id: 'terms' })],
    [option('o', { vesting_terms_id: 'ghost' })]
  ),
  ignored_vesting_terms_missing: book(
    [option('o', { vesting_terms_id: 'terms', vestings: [{ date: D, amount: '100' }] })],
    [option('o', { vesting_terms_id: 'ghost', vestings: [{ date: D, amount: '100' }] })]
  ),
  missing_stock_legend: book(
    [stock('s', { stock_legend_ids: ['legend'] })],
    [stock('s', { stock_legend_ids: ['ghost'] })]
  ),
  missing_conversion_target: book(
    [stockClass('preferred', { conversion_rights: [ratioRight('common')] })],
    [safe('c', { conversion_triggers: [safeTrigger('c1', 'ghost')] })]
  ),
  issuer_mismatch: book(
    [tx('TX_ISSUER_AUTHORIZED_SHARES_ADJUSTMENT', 'a', { issuer_id: 'issuer', new_shares_authorized: '5' })],
    [tx('TX_ISSUER_AUTHORIZED_SHARES_ADJUSTMENT', 'a', { issuer_id: 'other', new_shares_authorized: '5' })]
  ),
  plan_excludes_class: book(
    [
      stockClass('b'),
      stockPlan('both', { stock_class_ids: ['common', 'b'] }),
      option('o', { stock_plan_id: 'both', stock_class_id: 'b' }),
    ],
    [stockClass('b'), option('o', { stock_class_id: 'b' })]
  ),
  ratio_adjustment_without_right: book(
    [
      stockClass('preferred', { conversion_rights: [ratioRight('common')] }),
      tx('TX_STOCK_CLASS_CONVERSION_RATIO_ADJUSTMENT', 'a', {
        stock_class_id: 'preferred',
        new_ratio_conversion_mechanism: ratioMechanism(),
      }),
    ],
    [
      tx('TX_STOCK_CLASS_CONVERSION_RATIO_ADJUSTMENT', 'a', {
        stock_class_id: 'common',
        new_ratio_conversion_mechanism: ratioMechanism(),
      }),
    ]
  ),
  ratio_adjustment_without_ratio: book(
    [stockClass('preferred', { conversion_rights: [ratioRight('common')] })],
    [
      // The schema allows a class only ratio rights, so a book can break this rule only together with the schema.
      stockClass('preferred', {
        conversion_rights: [
          {
            type: 'STOCK_CLASS_CONVERSION_RIGHT',
            conversion_mechanism: { type: 'CUSTOM_CONVERSION', custom_conversion_description: 'By formula' },
          },
        ],
      }),
      tx('TX_STOCK_CLASS_CONVERSION_RATIO_ADJUSTMENT', 'a', {
        stock_class_id: 'preferred',
        new_ratio_conversion_mechanism: ratioMechanism(),
      }),
    ],
    ['schema_violation']
  ),

  missing_security: book([stock('s'), stockCancellation('x', 's', '100')], [stockCancellation('x', 'ghost', '100')]),
  wrong_security_family: book(
    [stock('s'), stockCancellation('x', 's', '100')],
    [option('o'), stockCancellation('x', 'o', '100')]
  ),
  result_not_stock: book(
    [safe('c'), convert('x', 'c', ['s']), stock('s', on(D))],
    [safe('c'), convert('x', 'c', ['w']), warrant('w', on(D))]
  ),
  no_resulting_securities: book(
    // A cash-settled right pays money.
    [
      option('o', { compensation_type: 'CSAR', exercise_price: undefined, base_price: usd('1') }),
      optionExercise('x', 'o', '100', []),
    ],
    [option('o'), optionExercise('x', 'o', '100', [])]
  ),
  repeated_result: book(
    [option('o'), optionExercise('x', 'o', '100', ['s']), stock('s', on(D))],
    [option('o'), optionExercise('x', 'o', '100', ['s', 's']), stock('s', on(D))]
  ),
  missing_split: book(
    [stock('s'), reissue('r', 's', ['t']), stock('t', on(D))],
    [stock('s'), reissue('r', 's', ['t'], { split_transaction_id: 'ghost' }), stock('t', on(D))]
  ),
  reissuance_split_mismatch: book(
    [
      stockSplit('split', '2', '1'),
      authorize('auth', '20000000'),
      stock('s'),
      reissue('r', 's', ['t'], { split_transaction_id: 'split' }),
      stock('t', { date: D, quantity: '200' }),
    ],
    [
      stockClass('b'),
      stockSplit('split', '1', '2', { stock_class_id: 'b' }),
      stock('s'),
      reissue('r', 's', ['t'], { split_transaction_id: 'split' }),
      stock('t', on(D)),
    ]
  ),
  unknown_trigger: book(
    [safe('c'), convert('x', 'c', ['s']), stock('s', on(D))],
    [safe('c'), convert('x', 'c', ['s'], { trigger_id: 'ghost' }), stock('s', on(D))]
  ),

  missing_document_object: book(
    [option('o'), document('TX_PLAN_SECURITY_ISSUANCE', 'iss-o')],
    [document('STAKEHOLDER', 'ghost')]
  ),
  missing_financing_issuance: book([stock('s'), financing('f', ['iss-s'])], [stock('s'), financing('f', ['s'])]),
  financing_shared_issuance: book(
    [stock('s'), stock('t', { stakeholder_id: 'bob' }), financing('f', ['iss-s']), financing('g', ['iss-t'])],
    [stock('s'), financing('f', ['iss-s']), financing('g', ['iss-s'])]
  ),
  missing_capitalization_target: book(
    [
      safe('c'),
      convert('x', 'c', ['s'], { capitalization_definition: capitalization({ include_security_ids: ['s'] }) }),
      stock('s', on(D)),
    ],
    [
      safe('c'),
      convert('x', 'c', ['s'], { capitalization_definition: capitalization({ include_security_ids: ['ghost'] }) }),
      stock('s', on(D)),
    ]
  ),
  capitalization_included_and_excluded: book(
    [
      safe('c'),
      convert('x', 'c', ['s'], { capitalization_definition: capitalization({ exclude_security_ids: ['c'] }) }),
      stock('s', on(D)),
    ],
    [
      safe('c'),
      convert('x', 'c', ['s'], {
        capitalization_definition: capitalization({ include_security_ids: ['c'], exclude_security_ids: ['c'] }),
      }),
      stock('s', on(D)),
    ]
  ),

  event_before_issuance: book(
    [stock('s'), stockCancellation('x', 's', '100', on('2020-01-01'))],
    [stock('s'), stockCancellation('x', 's', '100', on('2019-12-31'))]
  ),
  acceptance_before_issuance: book(
    [stock('s'), accept('a', 's', on('2020-01-01'))],
    [stock('s'), accept('a', 's', on('2019-12-31'))]
  ),
  vesting_event_before_issuance: book(
    [
      option('o', { vesting_terms_id: 'terms' }),
      tx('TX_VESTING_START', 'v', { security_id: 'o', vesting_condition_id: 'start', date: '2019-06-01' }),
    ],
    [
      option('o', { vesting_terms_id: 'terms' }),
      tx('TX_VESTING_EVENT', 'v', { security_id: 'o', vesting_condition_id: 'start', date: '2019-06-01' }),
    ]
  ),
  output_before_event: book(
    [stock('s'), stockTransfer('x', 's', '100', ['t']), stock('t', on(D))],
    [stock('s'), stockTransfer('x', 's', '100', ['t']), stock('t', on('2020-12-31'))]
  ),
  output_after_event: book(
    // Released shares may arrive up to the settlement date.
    [
      option('o', { compensation_type: 'RSU', exercise_price: undefined }),
      release('x', 'o', ['t']),
      stock('t', on('2021-01-03')),
    ],
    [
      option('o', { compensation_type: 'RSU', exercise_price: undefined }),
      release('x', 'o', ['t']),
      stock('t', on('2021-01-04')),
    ]
  ),
  release_settlement_before_release: book(
    [
      option('o', { compensation_type: 'RSU', exercise_price: undefined }),
      release('x', 'o', ['t'], { settlement_date: D }),
      stock('t', on(D)),
    ],
    [
      option('o', { compensation_type: 'RSU', exercise_price: undefined }),
      release('x', 'o', ['t'], { settlement_date: '2020-12-31' }),
      stock('t', on(D)),
    ]
  ),
  adjustment_before_definition: book(
    [stockClass('b', { board_approval_date: D }), authorize('a', '5', { stock_class_id: 'b' })],
    [stockClass('b', { board_approval_date: '2021-01-02' }), authorize('a', '5', { stock_class_id: 'b' })]
  ),

  two_terminal_events: book(
    [stock('s'), stockCancellation('x', 's', '100')],
    [stock('s'), stockCancellation('x', 's', '100'), stockRetraction('y', 's')]
  ),
  event_after_end: book(
    [
      option('o'),
      optionExercise('x', 'o', '40', ['s']),
      stock('s', { date: D, quantity: '40' }),
      optionCancellation('y', 'o', '60'),
    ],
    [
      option('o'),
      optionCancellation('y', 'o', '100'),
      optionExercise('x', 'o', '40', ['s'], on('2021-01-02')),
      stock('s', { date: '2021-01-02', quantity: '40' }),
    ]
  ),
  record_after_end: book(
    [stock('s'), stockCancellation('x', 's', '100'), accept('a', 's')],
    [stock('s'), stockCancellation('x', 's', '100'), accept('a', 's', on('2021-01-02'))]
  ),
  used_after_partial: book(
    [
      option('o'),
      optionCancellation('x', 'o', '40', { balance_security_id: 'b' }),
      option('b', { date: D, quantity: '60' }),
      optionCancellation('y', 'b', '60', on('2022-01-01')),
    ],
    [option('o'), optionCancellation('x', 'o', '40'), optionCancellation('y', 'o', '60', on('2022-01-01'))],
    ['partial_without_balance']
  ),
  multiple_acceptances: book([stock('s'), accept('a', 's')], [stock('s'), accept('a', 's'), accept('b', 's')]),
  retraction_after_activity: book(
    [stock('s'), stockRetraction('x', 's')],
    [stock('s'), accept('a', 's'), stockRetraction('x', 's')]
  ),
  retraction_with_live_outputs: book(
    [stock('s'), stockRetraction('x', 's')],
    [stock('s'), stockTransfer('x', 's', '100', ['t']), stock('t', on(D)), stockRetraction('y', 't')]
  ),

  negative_quantity: book([stock('s', { quantity: '+1' })], [stock('s', { quantity: '-1' })]),
  zero_quantity: book([stock('s', { quantity: '0.0000000001' })], [stock('s', { quantity: '0.00' })]),
  overdraw: book(
    [option('o'), optionExercise('x', 'o', '100', ['s']), stock('s', on(D))],
    [option('o'), optionExercise('x', 'o', '100.0000000001', ['s']), stock('s', on(D))]
  ),
  partial_without_balance: book(
    [
      option('o'),
      optionCancellation('x', 'o', '40', { balance_security_id: 'b' }),
      option('b', { date: D, quantity: '60' }),
    ],
    [option('o'), optionCancellation('x', 'o', '40')]
  ),
  balance_on_full_event: book(
    // A database writes the all-zero UUID where nothing is referenced.
    [stock('s'), stockCancellation('x', 's', '100', { balance_security_id: '00000000-0000-0000-0000-000000000000' })],
    [stock('s'), stockCancellation('x', 's', '100', { balance_security_id: 'never-issued' })]
  ),
  balance_quantity: book(
    [
      stock('s'),
      stockCancellation('x', 's', '40', { balance_security_id: 'b' }),
      stock('b', { date: D, quantity: '60' }),
    ],
    [
      stock('s'),
      stockCancellation('x', 's', '40', { balance_security_id: 'b' }),
      stock('b', { date: D, quantity: '9999' }),
    ]
  ),
  transfer_results: book(
    [
      stock('s'),
      stockTransfer('x', 's', '100', ['t', 'u']),
      stock('t', { date: D, quantity: '30' }),
      stock('u', { date: D, quantity: '70' }),
    ],
    [
      stock('s'),
      stockTransfer('x', 's', '100', ['t', 'u']),
      stock('t', { date: D, quantity: '30' }),
      stock('u', { date: D, quantity: '71' }),
    ]
  ),
  consolidation_sum: book(
    [stock('s'), stock('t'), consolidate('x', ['s', 't'], 'u'), stock('u', { date: D, quantity: '200' })],
    [stock('s'), stock('t'), consolidate('x', ['s', 't'], 'u'), stock('u', { date: D, quantity: '199' })]
  ),
  reissuance_sum: book(
    [stock('s'), reissue('x', 's', ['t']), stock('t', on(D))],
    [stock('s'), reissue('x', 's', ['t']), stock('t', { date: D, quantity: '101' })]
  ),
  reissuance_other_class: book(
    [stock('s'), reissue('x', 's', ['t']), stock('t', on(D))],
    [stockClass('b'), stock('s'), reissue('x', 's', ['t']), stock('t', { date: D, stock_class_id: 'b' })]
  ),
  quantity_mismatch_uncertain: book(
    [
      warrant('w', { quantity_source: 'HUMAN_ESTIMATED' }),
      tx('TX_WARRANT_CANCELLATION', 'x', { security_id: 'w', quantity: '100', reason_text: 'Lapsed' }),
    ],
    [
      warrant('w', { quantity_source: 'HUMAN_ESTIMATED' }),
      tx('TX_WARRANT_CANCELLATION', 'x', { security_id: 'w', quantity: '120', reason_text: 'Lapsed' }),
    ]
  ),

  successor_is_source: book(
    [stock('s'), stockTransfer('x', 's', '100', ['t']), stock('t', on(D))],
    [stock('s'), stockTransfer('x', 's', '100', ['s'])]
  ),
  balance_also_result: book(
    [
      stock('s'),
      stockTransfer('x', 's', '50', ['t'], { balance_security_id: 'b' }),
      stock('t', { date: D, quantity: '50' }),
      stock('b', { date: D, quantity: '50', custom_id: 'CS-b' }),
    ],
    [
      stock('s'),
      stockTransfer('x', 's', '50', ['t'], { balance_security_id: 't' }),
      stock('t', { date: D, quantity: '50' }),
    ]
  ),
  successor_claimed_twice: book(
    [
      stock('s'),
      stock('t'),
      stockTransfer('x', 's', '100', ['u']),
      stockTransfer('y', 't', '100', ['v']),
      stock('u', { ...on(D), stakeholder_id: 'bob' }),
      stock('v', { ...on(D), stakeholder_id: 'bob' }),
    ],
    [
      stock('s'),
      stock('t'),
      stockTransfer('x', 's', '100', ['u']),
      stockTransfer('y', 't', '100', ['u']),
      stock('u', { date: D, quantity: '200', stakeholder_id: 'bob' }),
    ]
  ),
  successor_shared: book(
    [option('o'), optionExercise('x', 'o', '100', ['s']), stock('s', on(D))],
    [
      option('o'),
      option('p', { quantity: '50' }),
      optionExercise('x', 'o', '100', ['s']),
      optionExercise('y', 'p', '50', ['s']),
      stock('s', { date: D, quantity: '150' }),
    ]
  ),
  successor_cycle: book(
    [stock('s'), reissue('x', 's', ['t']), stock('t', on(D)), reissue('y', 't', ['u']), stock('u', on(D))],
    [stock('s', on(D)), reissue('x', 's', ['t']), stock('t', on(D)), reissue('y', 't', ['s'])]
  ),
  unlinked_successor: book(
    [
      option('o'),
      optionCancellation('x', 'o', '40', { balance_security_id: 'b' }),
      option('b', { date: D, quantity: '60' }),
    ],
    [option('o'), optionCancellation('x', 'o', '40'), option('b', { date: D, quantity: '60' })],
    ['partial_without_balance']
  ),

  split_ratio_not_positive: book([stockSplit('x', '1', '2')], [stockSplit('x', '1', '0')]),
  duplicate_split: book(
    [stockSplit('x', '1', '2'), stockSplit('y', '1', '3')],
    [stockSplit('x', '1', '2'), stockSplit('y', '1.0', '2')]
  ),
  split_units_ambiguous: book(
    [stock('s'), stockSplit('x', '1', '2'), stockCancellation('y', 's', '50')],
    [stock('s'), stockSplit('x', '1', '2'), stockCancellation('y', 's', '100')]
  ),
  split_rounding: book(
    [stock('s'), stockSplit('x', '1', '2'), stockCancellation('y', 's', '50', on('2022-01-01'))],
    [stock('s', { quantity: '101' }), stockSplit('x', '1', '2'), stockCancellation('y', 's', '51', on('2022-01-01'))]
  ),
  split_below_one_share: book([stock('s'), stockSplit('x', '1', '100')], [stock('s'), stockSplit('x', '1', '101')]),
  split_without_authorized_adjustment: book(
    [stockSplit('x', '2', '1'), authorize('a', '20000000', on('2021-03-31'))],
    [stockSplit('x', '2', '1'), authorize('a', '20000000', on('2021-06-01'))]
  ),
};

const rulesFound = (input: unknown[]): string[] => [
  ...new Set(validateOcfBook(input).violations.map(({ rule }) => rule)),
];

describe('OCF_BOOK_RULES', () => {
  it.each(Object.entries(OCF_BOOK_RULES))('%s has a snake_case id and a description', (rule, { description }) => {
    expect(rule).toMatch(/^[a-z]+(_[a-z]+)*$/);
    expect(description).toMatch(/^[A-Z].*\.$/);
  });

  describe.each(Object.entries(CASES))('%s', (rule, { passes, fails, also = [] }) => {
    it('accepts a sound book', () => {
      expect(validateOcfBook(passes).violations).toEqual([]);
    });

    it('reports a broken one', () => {
      expect(rulesFound(fails).sort()).toEqual([rule, ...also].sort());
    });
  });

  it('gives a violation the severity and basis of its rule', () => {
    for (const { fails } of Object.values(CASES)) {
      const report = validateOcfBook(fails);
      for (const { rule, severity, basis } of report.violations) {
        expect({ severity, basis }).toEqual({
          severity: OCF_BOOK_RULES[rule].severity,
          basis: OCF_BOOK_RULES[rule].basis,
        });
      }
      expect(report.ok).toBe(report.violations.every(({ severity }) => severity === 'warning'));
    }
  });
});
