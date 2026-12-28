import { OCF_BOOK_RULES, validateOcfBook, type OcfBookRuleId, type ValidateOcfBookOptions } from '../../../src';
import { mapOcfObjectTypeToEntityType } from '../../../src/functions/OpenCapTable/capTable/entityTypes';
import { getOcfSchema } from '../../../src/utils/ocfZodSchemas';
import { tryWriteToLedgerData } from '../../utils/fixtureRecords';
import {
  acceleration,
  authorize,
  condition,
  definitions,
  exerciseTrigger,
  issuer,
  monthsAfter,
  ON_EVENT,
  ON_START,
  option,
  optionCancellation,
  optionExercise,
  poolReturn,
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
  vestingEvent,
  vestingStart,
  vestingTerms,
  warrant,
} from './bookFixtures';

interface RuleCase {
  /** A book as close to the failing one as possible that breaks no rule at all. */
  readonly passes: unknown[];
  readonly fails: unknown[];
  /** Other rules that the failing book cannot help breaking. */
  readonly also?: readonly OcfBookRuleId[];
  readonly options?: ValidateOcfBookOptions;
}

/** A case on top of the standard definitions. */
const book = (passes: unknown[], fails: unknown[], also: OcfBookRuleId[] = []): RuleCase => ({
  passes: [...definitions(), ...passes],
  fails: [...definitions(), ...fails],
  also,
});

const valuation = (fields: Record<string, unknown> = {}) => ({
  object_type: 'VALUATION',
  id: 'valuation',
  stock_class_id: 'common',
  effective_date: D,
  price_per_share: usd('1'),
  valuation_type: '409A',
  ...fields,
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
const bob = { stakeholder_id: 'bob' };
const D = '2021-01-01';

const half = { portion: { numerator: '1', denominator: '2' } };
const quarter = { portion: { numerator: '1', denominator: '4' } };
const nothing = { portion: { numerator: '0', denominator: '1' } };
const withCliff = (cliff: number, occurrences: number) => {
  const trigger = monthsAfter('a', 1, occurrences);
  return { ...trigger, period: { ...(trigger.period as Record<string, unknown>), cliff_installment: cliff } };
};
const half60 = { date: D, quantity: '60' };
const half50 = { date: D, quantity: '50' };
const inClassB = { date: D, stock_class_id: 'b' };
const inCurrency = (currency: string) => ({ amount: '1', currency });
const eur = (amount: string) => ({ amount, currency: 'EUR' });

/** Vestings of these amounts, the first on 1 January 2020 and one more every year. */
const vesting = (...amounts: string[]) => ({
  vestings: amounts.map((amount, index) => ({ date: `${2020 + index}-01-01`, amount })),
});
const unvested = { vestings: [{ date: '2025-01-01', amount: '100' }] };
const halfVested = {
  vestings: [
    { date: '2020-06-01', amount: '50' },
    { date: '2025-01-01', amount: '50' },
  ],
};
const unit = { compensation_type: 'RSU', exercise_price: undefined };
/** A grant that has started to vest and goes on when an event occurs. */
const milestoneGrant = () => [
  vestingTerms('milestone', [condition('start', ON_START, ['launch'], half), condition('launch', ON_EVENT, [], half)]),
  option('o', { vesting_terms_id: 'milestone' }),
  vestingStart('v', 'o'),
];
/** A grant whose terms fork after the start, on which these conditions are met one after the other. */
const forkedGrant = (...met: string[]) => [
  vestingTerms('forked', [
    condition('start', ON_START, ['left', 'right'], { portion: { numerator: '0', denominator: '1' } }),
    condition('left', ON_EVENT, ['leaf'], half),
    condition('right', ON_EVENT, []),
    condition('leaf', ON_EVENT, [], half),
  ]),
  option('o', { vesting_terms_id: 'forked' }),
  vestingStart('v', 'o'),
  ...met.map((id, index) => vestingEvent(id, 'o', id, on(`${2021 + index}-01-01`))),
];
/** A grant that can be exercised for three months after its holder leaves, and the day that happens. */
const leaver = (date: string) => [
  option('o', {
    termination_exercise_windows: [{ reason: 'VOLUNTARY_OTHER', period: 3, period_type: 'MONTHS' }],
  }),
  status('left', 'TERMINATION_VOLUNTARY_OTHER', date),
];
const relationship = (id: string, change: object, date: string) =>
  tx('CE_STAKEHOLDER_RELATIONSHIP', id, { stakeholder_id: 'alice', date, ...change });
const status = (id: string, newStatus: string, date: string) =>
  tx('CE_STAKEHOLDER_STATUS', id, { stakeholder_id: 'alice', new_status: newStatus, date });
const carolLeaves = { ...status('a', 'LEAVE_OF_ABSENCE', D), stakeholder_id: 'carol' };
const carolAdvises = tx('CE_STAKEHOLDER_RELATIONSHIP', 'a', {
  stakeholder_id: 'carol',
  relationship_started: 'ADVISOR',
  relationship_ended: 'EMPLOYEE',
});
const exercised40 = () => [optionExercise('y', 'o', '40', ['s']), stock('s', { date: D, quantity: '40' })];

const appreciation = { compensation_type: 'CSAR', exercise_price: undefined, base_price: usd('1') };
const ratioAdjustment = (mechanism: Record<string, unknown> = {}) =>
  tx('TX_STOCK_CLASS_CONVERSION_RATIO_ADJUSTMENT', 'a', {
    stock_class_id: 'preferred',
    new_ratio_conversion_mechanism: { ...ratioMechanism(), ...mechanism },
  });

const preferredAt = (price: string) =>
  stockClass('preferred', { conversion_rights: [ratioRight('common')], price_per_share: usd(price) });

const preferredLot = () => [
  stockClass('preferred', { class_type: 'PREFERRED', conversion_rights: [ratioRight('common')] }),
  stock('p', { stock_class_id: 'preferred' }),
];
const convertStock = (id: string, from: string, quantity: string, to: string[]) =>
  tx('TX_STOCK_CONVERSION', id, { security_id: from, quantity_converted: quantity, resulting_security_ids: to });
const exerciseWarrant = (id: string, from: string, to: string[]) =>
  tx('TX_WARRANT_EXERCISE', id, { security_id: from, trigger_id: 't1', resulting_security_ids: to });
const cancelWarrant = (id: string, from: string, quantity: string, fields: Record<string, unknown>) =>
  tx('TX_WARRANT_CANCELLATION', id, { security_id: from, quantity, reason_text: 'Lapsed', ...fields });
const inRange = (start: string, end: string) => ({
  ...exerciseTrigger('t1'),
  type: 'ELECTIVE_IN_RANGE',
  start_date: start,
  end_date: end,
});
const onDate = (date: string) => ({ ...safeTrigger('c1'), type: 'AUTOMATIC_ON_DATE', trigger_date: date });
/** A convertible note with these interest periods. */
const note = (...periods: Array<[start: string, end?: string]>) => {
  const mechanism = {
    type: 'CONVERTIBLE_NOTE_CONVERSION',
    interest_rates: periods.map(([start, end]) => ({
      rate: '0.05',
      accrual_start_date: start,
      ...(end === undefined ? {} : { accrual_end_date: end }),
    })),
    day_count_convention: 'ACTUAL_365',
    interest_payout: 'DEFERRED',
    interest_accrual_period: 'ANNUAL',
    compounding_type: 'SIMPLE',
  };
  const trigger = safeTrigger('c1');
  return safe('c', {
    convertible_type: 'NOTE',
    conversion_triggers: [
      { ...trigger, conversion_right: { type: 'CONVERTIBLE_CONVERSION_RIGHT', conversion_mechanism: mechanism } },
    ],
  });
};
const transferSafe = (id: string, from: string, amount: Record<string, unknown>, to: string[]) =>
  tx('TX_CONVERTIBLE_TRANSFER', id, { security_id: from, amount, resulting_security_ids: to });
const reprice = (id: string, from: string, price: Record<string, unknown>) =>
  tx('TX_EQUITY_COMPENSATION_REPRICING', id, { security_id: from, new_exercise_price: price });

/** The standard definitions with these authorizations of the issuer and the only stock class. */
const issuerOf = (shares: string, classShares: string) =>
  definitions().map((object) =>
    object.object_type === 'ISSUER'
      ? { ...object, initial_shares_authorized: shares }
      : object.object_type === 'STOCK_CLASS'
        ? { ...object, initial_shares_authorized: classShares }
        : object
  );
const numbers = (...ranges: Array<[start: number, end: number]>) => ({
  share_numbers_issued: ranges.map(([start, end]) => ({
    starting_share_number: `${start}`,
    ending_share_number: `${end}`,
  })),
});
/** Ten priced lots, of which the last is in the given currency. */
const pricedLots = (currency: string) =>
  Array.from({ length: 10 }, (_, index) =>
    stock(`s${index}`, { share_price: { amount: '1', currency: index === 9 ? currency : 'USD' } })
  );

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
    [option('o', { vesting_terms_id: 'terms' }), vestingStart('v', 'o')],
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
    [tx('TX_ISSUER_AUTHORIZED_SHARES_ADJUSTMENT', 'a', { issuer_id: 'issuer', new_shares_authorized: '10000000' })],
    [tx('TX_ISSUER_AUTHORIZED_SHARES_ADJUSTMENT', 'a', { issuer_id: 'other', new_shares_authorized: '10000000' })]
  ),
  grant_without_class_or_plan: book(
    [option('o', { stock_plan_id: undefined }), option('p', { stock_class_id: undefined })],
    [option('o', { stock_plan_id: undefined, stock_class_id: undefined })]
  ),
  grant_class_unclear: book(
    [stockClass('b'), option('o')],
    [
      stockClass('b'),
      stockPlan('both', { stock_class_ids: ['common', 'b'] }),
      option('o', { stock_plan_id: 'both', stock_class_id: undefined }),
      option('p', { stock_plan_id: 'both', stock_class_id: undefined }),
    ]
  ),
  plan_excludes_class: book(
    [
      stockClass('b'),
      stockPlan('both', { stock_class_ids: ['common', 'b'] }),
      option('o', { stock_plan_id: 'both', stock_class_id: 'b' }),
    ],
    [stockClass('b'), option('o', { stock_class_id: 'b' })]
  ),
  class_converts_to_itself: book(
    [stockClass('preferred', { conversion_rights: [ratioRight('common')] })],
    [stockClass('preferred', { conversion_rights: [ratioRight('preferred')] })]
  ),
  ratio_adjustment_without_ratio: book(
    [stockClass('preferred', { conversion_rights: [ratioRight('common')] }), ratioAdjustment()],
    [stockClass('preferred', { conversion_rights: [] }), ratioAdjustment()]
  ),
  ratio_adjustment_price_mismatch: book(
    [
      preferredAt('1.00'),
      ratioAdjustment({ conversion_price: usd('0.20'), ratio: { numerator: '1.00', denominator: '0.20' } }),
    ],
    [
      preferredAt('1.00'),
      ratioAdjustment({ conversion_price: usd('0.20'), ratio: { numerator: '1', denominator: '5' } }),
    ]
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

  document_location_invalid: book(
    [option('o'), document('TX_EQUITY_COMPENSATION_ISSUANCE', 'iss-o')],
    [option('o'), { ...document('TX_EQUITY_COMPENSATION_ISSUANCE', 'iss-o'), uri: 'example.com/doc' }],
    ['not_writable']
  ),
  document_path_outside_archive: book(
    [
      option('o'),
      { ...document('TX_EQUITY_COMPENSATION_ISSUANCE', 'iss-o'), uri: undefined, path: 'grants/../signed/..grant.pdf' },
    ],
    [option('o'), { ...document('TX_EQUITY_COMPENSATION_ISSUANCE', 'iss-o'), uri: undefined, path: 'a/../../b.pdf' }]
  ),
  missing_document_object: book(
    [option('o'), document('TX_PLAN_SECURITY_ISSUANCE', 'iss-o')],
    [document('STAKEHOLDER', 'ghost')]
  ),
  missing_financing_issuance: book([stock('s'), financing('f', ['iss-s'])], [stock('s'), financing('f', ['s'])]),
  financing_issuance_ambiguous: book(
    [stock('s'), warrant('w'), financing('f', ['iss-s'])],
    [stock('s'), warrant('w', { id: 'iss-s' }), financing('f', ['iss-s'])],
    ['object_id_reused_across_types']
  ),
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
    [option('o', { vesting_terms_id: 'terms' }), vestingStart('v', 'o', on('2019-06-01'))],
    [
      vestingTerms('milestone', [condition('launch', ON_EVENT, [])]),
      option('o', { vesting_terms_id: 'milestone' }),
      vestingEvent('v', 'o', 'launch', on('2019-06-01')),
    ]
  ),
  output_before_event: book(
    [stock('s'), stockTransfer('x', 's', '100', ['t']), stock('t', { ...bob, date: D })],
    [stock('s'), stockTransfer('x', 's', '100', ['t']), stock('t', { ...bob, date: '2020-12-31' })]
  ),
  output_before_source: book(
    [stock('s'), stockTransfer('x', 's', '100', ['t']), stock('t', { ...bob, date: D })],
    [stock('s'), stockTransfer('x', 's', '100', ['t']), stock('t', { ...bob, date: '2019-12-31' })]
  ),
  output_after_event: book(
    // Released shares arrive on the settlement date, and a certificate within a week.
    [
      option('o', { compensation_type: 'RSU', exercise_price: undefined }),
      release('x', 'o', ['t']),
      stock('t', on('2021-01-10')),
    ],
    [
      option('o', { compensation_type: 'RSU', exercise_price: undefined }),
      release('x', 'o', ['t']),
      stock('t', on('2021-01-11')),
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
  same_day_totals_differ: book(
    [
      tx('TX_ISSUER_AUTHORIZED_SHARES_ADJUSTMENT', 'a', { issuer_id: 'issuer', new_shares_authorized: '20000000' }),
      tx('TX_ISSUER_AUTHORIZED_SHARES_ADJUSTMENT', 'b', {
        issuer_id: 'issuer',
        new_shares_authorized: '30000000',
        date: '2021-01-02',
      }),
    ],
    [
      tx('TX_ISSUER_AUTHORIZED_SHARES_ADJUSTMENT', 'a', { issuer_id: 'issuer', new_shares_authorized: '20000000' }),
      tx('TX_ISSUER_AUTHORIZED_SHARES_ADJUSTMENT', 'b', { issuer_id: 'issuer', new_shares_authorized: '30000000' }),
    ]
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
  multiple_acceptances: book([stock('s'), accept('a', 's')], [stock('s'), accept('a', 's'), accept('b', 's')]),
  retraction_after_activity: book(
    [stock('s'), stockRetraction('x', 's')],
    [stock('s'), accept('a', 's'), stockRetraction('x', 's')]
  ),
  retraction_with_live_outputs: book(
    [stock('s'), stockRetraction('x', 's')],
    [stock('s'), stockTransfer('x', 's', '100', ['t']), stock('t', { ...bob, date: D }), stockRetraction('y', 't')]
  ),

  negative_quantity: book([option('o', { quantity: '+1' })], [option('o', { quantity: '-1' })]),
  negative_stock_quantity: book([stock('s', { quantity: '+1' })], [stock('s', { quantity: '-1' })], ['not_writable']),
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
  stock_partial_without_balance: book(
    [
      stock('s'),
      stockCancellation('x', 's', '40', { balance_security_id: 'b' }),
      stock('b', { date: D, quantity: '60' }),
    ],
    [stock('s'), stockCancellation('x', 's', '40')]
  ),
  balance_on_full_event: book(
    [stock('s'), stockCancellation('x', 's', '100')],
    [stock('s'), stockCancellation('x', 's', '100', { balance_security_id: 'never-issued' })],
    ['missing_security']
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
      stock('t', { ...bob, date: D, quantity: '30' }),
      stock('u', { ...bob, date: D, quantity: '70' }),
    ],
    [
      stock('s'),
      stockTransfer('x', 's', '100', ['t', 'u']),
      stock('t', { ...bob, date: D, quantity: '30' }),
      stock('u', { ...bob, date: D, quantity: '71' }),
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
    [stock('s'), stockTransfer('x', 's', '100', ['t']), stock('t', { ...bob, date: D })],
    [stock('s'), stockTransfer('x', 's', '100', ['s'])]
  ),
  balance_also_result: book(
    [
      stock('s'),
      stockTransfer('x', 's', '50', ['t'], { balance_security_id: 'b' }),
      stock('t', { ...bob, date: D, quantity: '50' }),
      stock('b', { date: D, quantity: '50', custom_id: 'CS-b' }),
    ],
    [
      stock('s'),
      stockTransfer('x', 's', '50', ['t'], { balance_security_id: 't' }),
      stock('t', { date: D, quantity: '50' }),
    ],
    ['transfer_results']
  ),
  successor_claimed_twice: book(
    [
      stock('s'),
      stock('t'),
      stockTransfer('x', 's', '100', ['u']),
      stockTransfer('y', 't', '100', ['v']),
      stock('u', { ...bob, date: D }),
      stock('v', { ...bob, date: D }),
    ],
    [
      stock('s'),
      stock('t'),
      stockTransfer('x', 's', '100', ['u']),
      stockTransfer('y', 't', '100', ['u']),
      stock('u', { ...bob, date: D, quantity: '100' }),
    ]
  ),
  successor_shared: book(
    [
      option('o'),
      option('p', { quantity: '50' }),
      optionExercise('x', 'o', '100', ['s']),
      optionExercise('y', 'p', '50', ['s']),
      stock('s', { date: D, quantity: '150' }),
    ],
    [
      option('o'),
      option('p', { ...bob, quantity: '50' }),
      optionExercise('x', 'o', '100', ['s']),
      optionExercise('y', 'p', '50', ['s']),
      stock('s', { date: D, quantity: '150' }),
    ],
    ['output_other_holder']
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

  balance_other_holder: book(
    [stock('s'), stockCancellation('x', 's', '40', { balance_security_id: 'b' }), stock('b', half60)],
    [stock('s'), stockCancellation('x', 's', '40', { balance_security_id: 'b' }), stock('b', { ...bob, ...half60 })]
  ),
  balance_other_class: book(
    [stock('s'), stockCancellation('x', 's', '40', { balance_security_id: 'b' }), stock('b', half60)],
    [
      stockClass('b'),
      stock('s'),
      stockCancellation('x', 's', '40', { balance_security_id: 'b' }),
      stock('b', { ...half60, stock_class_id: 'b' }),
    ]
  ),
  balance_terms_differ: book(
    [option('o'), optionCancellation('x', 'o', '40', { balance_security_id: 'b' }), option('b', half60)],
    [
      option('o'),
      optionCancellation('x', 'o', '40', { balance_security_id: 'b' }),
      option('b', { ...half60, compensation_type: 'OPTION_ISO' }),
    ]
  ),
  balance_without_plan: book(
    [option('o'), optionCancellation('x', 'o', '40', { balance_security_id: 'b' }), option('b', half60)],
    [
      option('o'),
      optionCancellation('x', 'o', '40', { balance_security_id: 'b' }),
      option('b', { ...half60, stock_plan_id: undefined }),
    ]
  ),
  transfer_other_class: book(
    [stock('s'), stockTransfer('x', 's', '100', ['t']), stock('t', { ...bob, date: D })],
    [stockClass('b'), stock('s'), stockTransfer('x', 's', '100', ['t']), stock('t', { ...bob, ...inClassB })]
  ),
  transfer_to_self: book(
    [stock('s'), stockTransfer('x', 's', '100', ['t']), stock('t', { ...bob, date: D })],
    [stock('s'), stockTransfer('x', 's', '100', ['t']), stock('t', on(D))]
  ),
  reissuance_other_holder: book(
    [stock('s'), reissue('x', 's', ['t']), stock('t', on(D))],
    [stock('s'), reissue('x', 's', ['t']), stock('t', { ...bob, date: D })]
  ),
  consolidation_mixed_holders: book(
    [stock('s'), stock('t'), consolidate('x', ['s', 't'], 'u'), stock('u', { date: D, quantity: '200' })],
    [stock('s'), stock('t', bob), consolidate('x', ['s', 't'], 'u'), stock('u', { date: D, quantity: '200' })]
  ),
  consolidation_mixed_classes: book(
    [stock('s'), stock('t'), consolidate('x', ['s', 't'], 'u'), stock('u', { date: D, quantity: '200' })],
    [
      stockClass('b'),
      stock('s'),
      stock('t', { stock_class_id: 'b' }),
      consolidate('x', ['s', 't'], 'u'),
      stock('u', { date: D, quantity: '200' }),
    ]
  ),
  successor_vesting_lost: book(
    [stock('s', unvested), stockTransfer('x', 's', '100', ['t']), stock('t', { ...bob, date: D, ...unvested })],
    [stock('s', unvested), stockTransfer('x', 's', '100', ['t']), stock('t', { ...bob, date: D })]
  ),

  exercise_output_exceeds: book(
    [option('o'), optionExercise('x', 'o', '100', ['s']), stock('s', on(D))],
    [option('o'), optionExercise('x', 'o', '100', ['s']), stock('s', { date: D, quantity: '101' })]
  ),
  exercise_output_less: book(
    [option('o'), optionExercise('x', 'o', '100', ['s']), stock('s', on(D))],
    [option('o'), optionExercise('x', 'o', '100', ['s']), stock('s', { date: D, quantity: '99' })]
  ),
  cash_settled_with_securities: book(
    [option('o', appreciation), optionExercise('x', 'o', '100', [])],
    [option('o', appreciation), optionExercise('x', 'o', '100', ['s']), stock('s', on(D))]
  ),
  output_other_holder: book(
    [option('o'), optionExercise('x', 'o', '100', ['s']), stock('s', on(D))],
    [option('o'), optionExercise('x', 'o', '100', ['s']), stock('s', { ...bob, date: D })]
  ),
  output_other_class: book(
    [option('o'), optionExercise('x', 'o', '100', ['s']), stock('s', on(D))],
    [stockClass('b'), option('o'), optionExercise('x', 'o', '100', ['s']), stock('s', inClassB)]
  ),
  stock_conversion_ratio: book(
    [...preferredLot(), convertStock('x', 'p', '100', ['s']), stock('s', on(D))],
    [...preferredLot(), convertStock('x', 'p', '100', ['s']), stock('s', { date: D, quantity: '200' })]
  ),
  stock_conversion_target: book(
    [...preferredLot(), convertStock('x', 'p', '100', ['s']), stock('s', on(D))],
    [stockClass('b'), ...preferredLot(), convertStock('x', 'p', '100', ['s']), stock('s', inClassB)]
  ),

  warrant_second_exercise: book(
    [warrant('w'), exerciseWarrant('x', 'w', ['s', 't']), stock('s', half50), stock('t', half50)],
    [
      warrant('w'),
      exerciseWarrant('x', 'w', ['s']),
      stock('s', half50),
      { ...exerciseWarrant('y', 'w', ['t']), date: '2021-01-02' },
      stock('t', { ...half50, date: '2021-01-02' }),
    ]
  ),
  warrant_results_exceed: book(
    [warrant('w'), exerciseWarrant('x', 'w', ['s']), stock('s', on(D))],
    [warrant('w'), exerciseWarrant('x', 'w', ['s']), stock('s', { date: D, quantity: '101' })]
  ),
  warrant_used_after_full_exercise: book(
    [
      warrant('w'),
      exerciseWarrant('x', 'w', ['s']),
      stock('s', half50),
      cancelWarrant('y', 'w', '50', on('2021-01-02')),
    ],
    [warrant('w'), exerciseWarrant('x', 'w', ['s']), stock('s', on(D)), cancelWarrant('y', 'w', '50', on('2021-01-02'))]
  ),

  duplicate_trigger_id: book(
    [warrant('w', { exercise_triggers: [exerciseTrigger('t1'), exerciseTrigger('t2')] })],
    [warrant('w', { exercise_triggers: [exerciseTrigger('t1'), exerciseTrigger('t1')] })]
  ),
  trigger_range_reversed: book(
    [warrant('w', { exercise_triggers: [inRange('2020-06-01', '2020-06-01')] })],
    [warrant('w', { exercise_triggers: [inRange('2020-06-02', '2020-06-01')] })]
  ),
  trigger_outside_range: book(
    [
      warrant('w', { exercise_triggers: [inRange('2020-06-01', D)] }),
      exerciseWarrant('x', 'w', ['s']),
      stock('s', on(D)),
    ],
    [
      warrant('w', { exercise_triggers: [inRange('2020-06-01', '2020-12-31')] }),
      exerciseWarrant('x', 'w', ['s']),
      stock('s', on(D)),
    ]
  ),
  trigger_date_mismatch: book(
    [safe('c', { conversion_triggers: [onDate(D)] }), convert('x', 'c', ['s']), stock('s', on(D))],
    [safe('c', { conversion_triggers: [onDate('2021-01-02')] }), convert('x', 'c', ['s']), stock('s', on(D))]
  ),
  interest_period_reversed: book([note(['2020-01-01', '2020-01-01'])], [note(['2020-01-02', '2020-01-01'])]),
  interest_periods_overlap: book(
    // The first period has no end, so it lasts until the next one begins.
    [note(['2020-01-01'], ['2021-01-01', '2021-12-31'], ['2022-01-01'])],
    [note(['2020-01-01', '2021-01-01'], ['2021-01-01', '2021-12-31'])]
  ),
  conversion_ratio_invalid: book(
    [stockClass('preferred', { conversion_rights: [ratioRight('common', { numerator: '0.5', denominator: '1' })] })],
    [stockClass('preferred', { conversion_rights: [ratioRight('common', { numerator: '1', denominator: '0' })] })]
  ),

  class_over_authorized: book(
    [stockClass('b', { initial_shares_authorized: '100' }), stock('s', { stock_class_id: 'b' })],
    [stockClass('b', { initial_shares_authorized: '99.5' }), stock('s', { stock_class_id: 'b' })]
  ),
  issuer_over_authorized: {
    passes: [...issuerOf('100', 'NOT APPLICABLE'), stock('s')],
    fails: [...issuerOf('99', 'NOT APPLICABLE'), stock('s')],
  },
  class_authorizations_exceed_issuer: {
    passes: issuerOf('1000', '1000'),
    fails: issuerOf('1000', '1001'),
  },
  unbounded_class_under_bounded_issuer: {
    passes: issuerOf('UNLIMITED', 'UNLIMITED'),
    fails: issuerOf('1000', 'UNLIMITED'),
  },

  plan_over_reserved: book(
    [stockPlan('small', { initial_shares_reserved: '100' }), option('o', { stock_plan_id: 'small' })],
    [stockPlan('small', { initial_shares_reserved: '99' }), option('o', { stock_plan_id: 'small' })]
  ),
  plan_split_ambiguous: book(
    [stockClass('b'), option('o'), stockSplit('split', '1', '2')],
    [
      stockClass('b'),
      stockPlan('both', { stock_class_ids: ['common', 'b'] }),
      option('o', { stock_plan_id: 'both' }),
      stockSplit('split', '1', '2'),
    ]
  ),
  cancelled_without_return: book(
    [
      stockPlan('open', { default_cancellation_behavior: 'RETURN_TO_POOL' }),
      option('o', { stock_plan_id: 'open' }),
      optionCancellation('x', 'o', '100'),
      poolReturn('r', 'o', '100', { stock_plan_id: 'open' }),
    ],
    [
      stockPlan('open', { default_cancellation_behavior: 'RETURN_TO_POOL' }),
      option('o', { stock_plan_id: 'open' }),
      optionCancellation('x', 'o', '100'),
    ]
  ),
  return_exceeds_released: book(
    [option('o'), optionCancellation('x', 'o', '100'), poolReturn('r', 'o', '100')],
    [option('o'), optionCancellation('x', 'o', '100'), poolReturn('r', 'o', '101')]
  ),
  return_quantity_uncertain: book(
    [option('o'), ...exercised40(), optionCancellation('x', 'o', '60'), poolReturn('r', 'o', '60')],
    // Shares withheld for tax may have returned as well.
    [option('o'), ...exercised40(), optionCancellation('x', 'o', '60'), poolReturn('r', 'o', '70')]
  ),
  return_without_cancellation: book(
    [option('o'), optionCancellation('x', 'o', '100'), poolReturn('r', 'o', '100')],
    [option('o'), poolReturn('r', 'o', '100')]
  ),
  return_before_event: book(
    [option('o'), optionCancellation('x', 'o', '100'), poolReturn('r', 'o', '100')],
    [option('o'), optionCancellation('x', 'o', '100'), poolReturn('r', 'o', '100', on('2020-12-31'))]
  ),
  return_of_planless_security: book(
    [option('o'), optionCancellation('x', 'o', '100'), poolReturn('r', 'o', '100')],
    [option('o', { stock_plan_id: undefined }), optionCancellation('x', 'o', '100'), poolReturn('r', 'o', '100')]
  ),

  duplicate_vesting_condition: book(
    [vestingTerms('v', [condition('a', ON_START, ['b'], half), condition('b', ON_EVENT, [], half)])],
    [vestingTerms('v', [condition('a', ON_START, []), condition('a', ON_EVENT, [])])]
  ),
  missing_vesting_condition: book(
    [vestingTerms('v', [condition('a', ON_START, ['b'], half), condition('b', ON_EVENT, [], half)])],
    [vestingTerms('v', [condition('a', ON_START, ['ghost'])])]
  ),
  vesting_graph_cycle: book(
    [vestingTerms('v', [condition('a', ON_START, ['b'], half), condition('b', ON_EVENT, [], half)])],
    [vestingTerms('v', [condition('a', ON_START, ['b'], half), condition('b', ON_EVENT, ['a'], half)])]
  ),
  vesting_amount_invalid: book(
    [vestingTerms('v', [condition('a', ON_START, [], { portion: { numerator: '4', denominator: '4' } })])],
    [vestingTerms('v', [condition('a', ON_START, [], { portion: { numerator: '4', denominator: '0' } })])]
  ),
  vesting_condition_unreachable: book(
    [vestingTerms('v', [condition('a', ON_START, ['b'], half), condition('b', monthsAfter('a'), [], half)])],
    [vestingTerms('v', [condition('a', ON_START, []), condition('b', monthsAfter('a'), [])])]
  ),
  vesting_relative_to_non_ancestor: book(
    [vestingTerms('v', [condition('a', ON_START, ['b'], half), condition('b', monthsAfter('a'), [], half)])],
    [
      vestingTerms('v', [
        condition('a', ON_START, ['b', 'c'], half),
        condition('b', monthsAfter('c'), [], half),
        condition('c', ON_EVENT, [], half),
      ]),
    ]
  ),
  several_vesting_start_conditions: book(
    [vestingTerms('v', [condition('a', ON_START, []), condition('b', ON_EVENT, [])])],
    [vestingTerms('v', [condition('a', ON_START, []), condition('b', ON_START, [])])]
  ),
  vesting_cliff_never_reached: book(
    [vestingTerms('v', [condition('a', ON_START, ['b'], nothing), condition('b', withCliff(4, 4), [], quarter)])],
    [vestingTerms('v', [condition('a', ON_START, ['b'], nothing), condition('b', withCliff(5, 4), [], quarter)])]
  ),
  vesting_terms_exceed_whole: book(
    [vestingTerms('v', [condition('a', ON_START, ['b'], half), condition('b', ON_EVENT, [], half)])],
    [vestingTerms('v', [condition('a', ON_START, ['b'], half), condition('b', ON_EVENT, [])])]
  ),
  vesting_terms_below_whole: book(
    [vestingTerms('v', [condition('a', ON_START, ['b'], half), condition('b', ON_EVENT, [], half)])],
    [vestingTerms('v', [condition('a', ON_START, [], half)])]
  ),

  unknown_vesting_condition: book(
    [...milestoneGrant(), vestingEvent('e', 'o', 'launch')],
    [...milestoneGrant(), vestingEvent('e', 'o', 'landing')]
  ),
  vesting_condition_trigger_mismatch: book(
    [...milestoneGrant(), vestingEvent('e', 'o', 'launch')],
    [...milestoneGrant(), vestingEvent('e', 'o', 'start')]
  ),
  vesting_record_without_terms: book(
    [...milestoneGrant(), vestingEvent('e', 'o', 'launch')],
    [option('o'), vestingEvent('e', 'o', 'launch')]
  ),
  vesting_record_beside_vestings: book(
    [option('o', { ...unvested, vesting_terms_id: 'terms' }), vestingStart('v', 'o')],
    [option('o', unvested), vestingStart('v', 'o')]
  ),
  vesting_repeated: book(
    [...milestoneGrant(), vestingEvent('e', 'o', 'launch')],
    [...milestoneGrant(), vestingEvent('e', 'o', 'launch'), vestingEvent('f', 'o', 'launch', on('2022-01-01'))]
  ),
  second_vesting_start: book(
    [...milestoneGrant()],
    [
      vestingTerms('two', [condition('start', ON_START, []), condition('restart', ON_START, [])]),
      option('o', { vesting_terms_id: 'two' }),
      vestingStart('v', 'o'),
      vestingStart('w', 'o', { vesting_condition_id: 'restart', date: D }),
    ],
    ['several_vesting_start_conditions']
  ),
  vesting_off_path: book(forkedGrant('left', 'leaf'), forkedGrant('right', 'leaf')),
  vesting_not_started: book(
    [option('o', { vesting_terms_id: 'terms' }), vestingStart('v', 'o')],
    [option('o', { vesting_terms_id: 'terms' })]
  ),
  vesting_start_after_event: book(
    [
      vestingTerms('free', [
        condition('start', ON_START, [], half),
        condition('listing', ON_EVENT, ['end'], half),
        condition('end', ON_EVENT, [], half),
      ]),
      option('o', { vesting_terms_id: 'free' }),
      vestingStart('v', 'o', on(D)),
      vestingEvent('e', 'o', 'listing'),
    ],
    [
      vestingTerms('free', [
        condition('start', ON_START, [], half),
        condition('listing', ON_EVENT, ['end'], half),
        condition('end', ON_EVENT, [], half),
      ]),
      option('o', { vesting_terms_id: 'free' }),
      vestingStart('v', 'o', on('2021-01-02')),
      vestingEvent('e', 'o', 'listing'),
    ]
  ),

  vestings_exceed_quantity: book([stock('s', vesting('50', '50'))], [stock('s', vesting('50', '51'))]),
  vestings_exceed_uncertain: book(
    [option('o', { ...vesting('100'), ...unit })],
    [option('o', { ...vesting('150'), ...unit })]
  ),
  vestings_below_quantity: book([stock('s', vesting('50', '50'))], [stock('s', vesting('50', '49'))]),
  zero_vesting_amount: book([stock('s', vesting('50', '50'))], [stock('s', vesting('0', '100'))]),
  vestings_and_terms_differ: book(
    [
      vestingTerms('fixed', [condition('start', ON_START, [], { portion: undefined, quantity: '100' })]),
      option('o', { ...vesting('100'), vesting_terms_id: 'fixed' }),
      vestingStart('v', 'o'),
    ],
    [
      vestingTerms('fixed', [condition('start', ON_START, [], { portion: undefined, quantity: '80' })]),
      option('o', { ...vesting('100'), vesting_terms_id: 'fixed' }),
      vestingStart('v', 'o'),
    ]
  ),
  vesting_terms_exceed_quantity: book(
    [
      vestingTerms('fixed', [condition('start', ON_START, [], { portion: undefined, quantity: '100' })]),
      option('o', { vesting_terms_id: 'fixed' }),
      vestingStart('v', 'o'),
    ],
    [
      vestingTerms('fixed', [condition('start', ON_START, [], { portion: undefined, quantity: '101' })]),
      option('o', { vesting_terms_id: 'fixed' }),
      vestingStart('v', 'o'),
    ]
  ),
  acceleration_exceeds_quantity: book(
    [option('o', unvested), acceleration('a', 'o', '100')],
    [option('o', unvested), acceleration('a', 'o', '101')]
  ),
  acceleration_exceeds_unvested: book(
    [option('o', halfVested), acceleration('a', 'o', '50')],
    [option('o', halfVested), acceleration('a', 'o', '51')]
  ),
  acceleration_on_fully_vested: book(
    [option('o', unvested), acceleration('a', 'o', '100')],
    [option('o'), acceleration('a', 'o', '100')]
  ),
  exercise_unvested: book(
    [option('o', halfVested), optionExercise('x', 'o', '50', ['s']), stock('s', half50)],
    [option('o', halfVested), optionExercise('x', 'o', '51', ['s']), stock('s', { date: D, quantity: '51' })]
  ),

  expiration_before_issuance: book(
    [option('o', { expiration_date: '2020-01-01' })],
    [option('o', { expiration_date: '2019-12-31' })]
  ),
  exercise_after_expiration: book(
    [option('o', { expiration_date: D }), optionExercise('x', 'o', '100', ['s']), stock('s', on(D))],
    [option('o', { expiration_date: '2020-12-31' }), optionExercise('x', 'o', '100', ['s']), stock('s', on(D))]
  ),
  exercise_after_termination_window: book(
    [...leaver('2020-10-01'), optionExercise('x', 'o', '100', ['s']), stock('s', on(D))],
    [...leaver('2020-09-30'), optionExercise('x', 'o', '100', ['s']), stock('s', on(D))]
  ),
  expired_outstanding: {
    ...book([option('o', { expiration_date: D })], [option('o', { expiration_date: '2020-12-31' })]),
    options: { asOf: D },
  },

  share_range_reversed: book([stock('s', numbers([1, 100]))], [stock('s', numbers([100, 1]))]),
  share_range_below_one: book([stock('s', numbers([1, 100]))], [stock('s', numbers([0, 99]))]),
  share_range_not_integer: book([stock('s', numbers([1, 100]))], [stock('s', numbers([0.5, 99.5]))]),
  share_ranges_overlap: book([stock('s', numbers([1, 50], [51, 100]))], [stock('s', numbers([1, 50], [50, 99]))]),
  share_ranges_sum: book([stock('s', numbers([1, 50], [101, 150]))], [stock('s', numbers([1, 101]))]),
  share_ranges_sum_uncertain: book(
    // The last certificate of a fractional holding covers the fraction.
    [stock('s', { ...numbers([1, 101]), quantity: '100.5' })],
    [stock('s', { ...numbers([1, 102]), quantity: '100.5' })]
  ),
  placeholder_share_range: book([stock('s', numbers([1, 100]))], [stock('s', numbers([0, 0]))]),
  share_numbers_reused: book(
    [stock('s', numbers([1, 100])), stock('t', numbers([101, 200]))],
    [stock('s', numbers([1, 100])), stock('t', numbers([100, 199]))]
  ),
  successor_share_numbers: book(
    [
      stock('s', numbers([1, 100])),
      stockTransfer('x', 's', '100', ['t']),
      stock('t', { ...bob, date: D, ...numbers([1, 100]) }),
    ],
    [
      stock('s', numbers([1, 100])),
      stockTransfer('x', 's', '100', ['t']),
      stock('t', { ...bob, date: D, ...numbers([2, 101]) }),
    ]
  ),
  share_numbers_lost: book(
    [
      stock('s', numbers([1, 100])),
      stockTransfer('x', 's', '100', ['t']),
      stock('t', { ...bob, date: D, ...numbers([1, 100]) }),
    ],
    [stock('s', numbers([1, 100])), stockTransfer('x', 's', '100', ['t']), stock('t', { ...bob, date: D })]
  ),

  convertible_currency_changed: book(
    [safe('c'), transferSafe('x', 'c', usd('100'), ['d']), safe('d', { ...bob, date: D })],
    [safe('c'), transferSafe('x', 'c', eur('90'), ['d']), safe('d', { ...bob, date: D, investment_amount: eur('90') })]
  ),
  repricing_currency: book([option('o'), reprice('x', 'o', usd('2'))], [option('o'), reprice('x', 'o', eur('2'))]),
  balance_price_currency: book(
    [stock('s'), stockCancellation('x', 's', '40', { balance_security_id: 'b' }), stock('b', half60)],
    [
      stock('s'),
      stockCancellation('x', 's', '40', { balance_security_id: 'b' }),
      stock('b', { ...half60, share_price: eur('1') }),
    ]
  ),
  conversion_price_currency: book(
    [stockClass('preferred', { conversion_rights: [ratioRight('common')], price_per_share: usd('1') })],
    [stockClass('preferred', { conversion_rights: [ratioRight('common')], price_per_share: eur('1') })]
  ),
  unknown_currency: book([stock('s', { share_price: usd('1') })], [stock('s', { share_price: inCurrency('ZZZ') })]),
  unknown_country_code: book(
    [stakeholder('carol', { addresses: [{ address_type: 'LEGAL', country: 'XK' }] })],
    [stakeholder('carol', { addresses: [{ address_type: 'LEGAL', country: 'UK' }] })]
  ),
  book_currency_outlier: book(pricedLots('USD'), pricedLots('EUR')),

  transaction_after_as_of: { ...book([stock('s', on(D))], [stock('s', on('2021-01-02'))]), options: { asOf: D } },
  placeholder_date: {
    passes: [issuer({ formation_date: '1970-01-02' })],
    fails: [issuer({ formation_date: '1970-01-01' })],
  },
  formation_after_as_of: {
    passes: [issuer()],
    fails: [issuer({ formation_date: '2015-01-02' })],
    options: { asOf: '2015-01-01' },
  },
  before_formation: book([stock('s', on('2014-12-01'))], [stock('s', on('2014-11-30'))]),
  approval_after_transaction: book(
    [stock('s', { board_approval_date: '2020-01-01' })],
    [stock('s', { board_approval_date: '2020-01-02' })]
  ),
  valuation_without_board_approval: book([valuation({ board_approval_date: D })], [valuation()]),
  issued_before_plan_approval: book(
    [stockPlan('b', { board_approval_date: '2020-02-01' }), option('o', { stock_plan_id: 'b' })],
    [stockPlan('b', { board_approval_date: '2020-02-02' }), option('o', { stock_plan_id: 'b' })]
  ),
  issued_before_class_approval: book(
    [stockClass('b', { board_approval_date: '2020-02-01' }), stock('s', { stock_class_id: 'b' })],
    [stockClass('b', { board_approval_date: '2020-02-02' }), stock('s', { stock_class_id: 'b' })]
  ),
  repricing_without_price: book(
    [option('o'), reprice('x', 'o', usd('2'))],
    [option('o', { compensation_type: 'RSU', exercise_price: undefined }), reprice('x', 'o', usd('2'))]
  ),
  status_conflict: book(
    [status('a', 'ACTIVE', D), status('b', 'LEAVE_OF_ABSENCE', '2021-01-02')],
    [status('a', 'ACTIVE', D), status('b', 'LEAVE_OF_ABSENCE', D)]
  ),
  status_unchanged: book(
    [status('a', 'LEAVE_OF_ABSENCE', D), status('b', 'ACTIVE', '2021-02-01')],
    [status('a', 'ACTIVE', D), status('b', 'ACTIVE', '2021-02-01')]
  ),
  relationship_unchanged: book(
    [
      relationship('a', { relationship_started: 'ADVISOR' }, D),
      relationship('b', { relationship_ended: 'ADVISOR' }, '2021-02-01'),
    ],
    [
      relationship('a', { relationship_started: 'ADVISOR' }, D),
      relationship('b', { relationship_started: 'ADVISOR' }, '2021-02-01'),
    ]
  ),
  current_status_differs: book(
    [stakeholder('carol', { current_status: 'LEAVE_OF_ABSENCE' }), carolLeaves],
    [stakeholder('carol', { current_status: 'ACTIVE' }), carolLeaves]
  ),
  current_relationship_differs: book(
    [stakeholder('carol', { current_relationships: ['ADVISOR'] }), carolAdvises],
    [stakeholder('carol', { current_relationships: ['EMPLOYEE'] }), carolAdvises]
  ),
  implausible_year: book(
    [option('o', { expiration_date: '2200-12-31' })],
    [option('o', { expiration_date: '2201-01-01' })]
  ),

  not_writable: book(
    [stockClass('b')],
    [stockClass('b', { price_per_share: { amount: `1${'0'.repeat(28)}`, currency: 'USD' } })]
  ),
  placeholder_reference: book(
    [stock('s'), stockCancellation('x', 's', '100')],
    [stock('s'), stockCancellation('x', 's', '100', { balance_security_id: '00000000-0000-0000-0000-000000000000' })]
  ),
  empty_text: book([stock('s', { comments: ['Paid', ' '] })], [stock('s', { comments: ['Paid', ''] })]),
  seniority_below_highest: book([safe('c', { seniority: 1 })], [safe('c', { seniority: 0 })]),
  option_grant_type_conflict: book(
    [option('o', { option_grant_type: 'NSO' })],
    [option('o', { option_grant_type: 'ISO' })]
  ),
  relationship_conflict: book(
    [stakeholder('carol', { current_relationship: 'ADVISOR', current_relationships: ['ADVISOR', 'INVESTOR'] })],
    [stakeholder('carol', { current_relationship: 'ADVISOR', current_relationships: ['INVESTOR'] })]
  ),
};

const rulesFound = (input: unknown[], options?: ValidateOcfBookOptions): string[] => [
  ...new Set(validateOcfBook(input, options).violations.map(({ rule }) => rule)),
];

describe('OCF_BOOK_RULES', () => {
  it.each(Object.entries(OCF_BOOK_RULES))('%s has a snake_case id and a description', (rule, { description }) => {
    expect(rule).toMatch(/^[a-z]+(_[a-z]+)*$/);
    expect(description).toMatch(/^[A-Z].*\.$/);
  });

  /** Whether the writers refuse an object that its schema allows, which the book validator has to say as well. */
  const isRefused = (object: unknown): boolean => {
    const { object_type: type } = (object ?? {}) as { object_type?: string };
    const entityType = type === undefined ? null : mapOcfObjectTypeToEntityType(type);
    if (type === undefined || entityType === null || !getOcfSchema(type).safeParse(object).success) return false;
    return tryWriteToLedgerData(entityType, object as Record<string, unknown>) === undefined;
  };

  describe.each(Object.entries(CASES))('%s', (rule, { passes, fails, also = [], options }) => {
    it('accepts a sound book', () => {
      expect(validateOcfBook(passes, options).violations).toEqual([]);
    });

    it('reports a broken one', () => {
      expect(rulesFound(fails, options).sort()).toEqual(
        [...new Set([rule, ...also, ...(fails.some(isRefused) ? ['not_writable'] : [])])].sort()
      );
    });
  });

  it('tells all findings of a book apart by rule and subject', () => {
    for (const { fails, options } of Object.values(CASES)) {
      const names = validateOcfBook(fails, options).violations.map(({ rule, subject }) => `${rule} ${subject}`);
      expect(new Set(names).size).toBe(names.length);
    }
  });

  it('gives a violation the severity and basis of its rule', () => {
    for (const { fails, options } of Object.values(CASES)) {
      const report = validateOcfBook(fails, options);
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

it('says how many shares a consolidation into another class makes of its lots', () => {
  const history = [
    stockClass('b'),
    stock('s', { quantity: '10' }),
    stock('t', { quantity: '20' }),
    consolidate('x', ['s', 't'], 'u'),
    stock('u', { date: D, stock_class_id: 'b', quantity: '1000000' }),
  ];
  expect(validateOcfBook([...definitions(), ...history]).violations).toMatchObject([
    { rule: 'consolidation_mixed_classes', details: { sourceQuantity: '30', resultQuantity: '1000000' } },
  ]);
});

describe('conversion ratio adjustments', () => {
  const found = (records: unknown[]) => rulesFound(records).filter((rule) => rule.startsWith('ratio_adjustment'));
  const common = () => stockClass('common');
  const at = (numerator: string, denominator: string) =>
    ratioAdjustment({ conversion_price: usd('0.30'), ratio: { numerator, denominator } });

  it('judges a class without conversion rights the same way whether the list is empty or left out', () => {
    const [empty, absent] = [stockClass('preferred', { conversion_rights: [] }), stockClass('preferred')];
    expect(found([common(), empty, ratioAdjustment()])).toEqual(found([common(), absent, ratioAdjustment()]));
  });

  it.each([
    ['exact terms', '1.00', '0.30'],
    ['a ratio rounded to two places', '3.33', '1'],
  ])('accepts %s', (_, numerator, denominator) => {
    expect(found([common(), preferredAt('1.00'), at(numerator, denominator)])).toEqual([]);
  });

  it('says nothing about the price once the class has split', () => {
    const split = tx('TX_STOCK_CLASS_SPLIT', 'sp', {
      stock_class_id: 'preferred',
      split_ratio: { numerator: '2', denominator: '1' },
    });
    expect(found([common(), preferredAt('1.00'), split, at('9', '1')])).not.toContain(
      'ratio_adjustment_price_mismatch'
    );
  });
});
