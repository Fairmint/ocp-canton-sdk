/**
 * Each row holds a schema-valid value the v34 contract refuses, and its nearest neighbour the contract accepts. The
 * first must fail in the SDK with the field's path, the second must reach the ledger payload.
 */

import { OcpErrorCodes, OcpValidationError } from '../../src/errors';
import type { OcfEntityType } from '../../src/functions/OpenCapTable/capTable/batchTypes';
import { buildCreateIssuerCommand } from '../../src/functions/OpenCapTable/issuer';
import type { CreateIssuerParams } from '../../src/functions/OpenCapTable/issuer/types';
import { getOcfSchema } from '../../src/utils/ocfZodSchemas';
import { writeToLedgerData } from '../utils/ledgerRoundTrip';

type OcfRecord = Record<string, unknown>;

const usd = (amount: string) => ({ amount, currency: 'USD' });
const event = { id: 'event-1', date: '2024-06-01', security_id: 'security-1' };
const reduction = { ...event, quantity: '1', reason_text: 'Reason' };
const transfer = { ...event, quantity: '1', resulting_security_ids: ['security-2'] };
const issuance = {
  id: 'issuance-1',
  date: '2024-01-15',
  security_id: 'security-1',
  custom_id: 'S-1',
  stakeholder_id: 'stakeholder-1',
  security_law_exemptions: [],
};
const vestings = [
  { date: '2024-02-01', amount: '60.5' },
  { date: '2024-03-01', amount: '39.5' },
];

const ratioRight = (mechanism: OcfRecord = {}) => ({
  type: 'STOCK_CLASS_CONVERSION_RIGHT',
  converts_to_stock_class_id: 'stock-class-2',
  conversion_mechanism: {
    type: 'RATIO_CONVERSION',
    ratio: { numerator: '1', denominator: '1' },
    conversion_price: usd('1'),
    rounding_type: 'NORMAL',
    ...mechanism,
  },
});
const convertibleRight = (conversion_mechanism: OcfRecord) => ({
  type: 'CONVERTIBLE_CONVERSION_RIGHT',
  conversion_mechanism,
});
const warrantRight = (conversion_mechanism: OcfRecord) => ({
  type: 'WARRANT_CONVERSION_RIGHT',
  conversion_mechanism,
});
const atWill = (conversion_right: OcfRecord, trigger_id = 'trigger-1') => ({
  type: 'ELECTIVE_AT_WILL',
  trigger_id,
  conversion_right,
});
const fixedAmount = (converts_to_quantity = '1') => ({ type: 'FIXED_AMOUNT_CONVERSION', converts_to_quantity });
const inRange = (start_date: string, end_date: string) => ({
  ...atWill(warrantRight(fixedAmount())),
  type: 'ELECTIVE_IN_RANGE',
  start_date,
  end_date,
});
const onDate = (trigger_date: string) => ({
  ...atWill(warrantRight(fixedAmount())),
  type: 'AUTOMATIC_ON_DATE',
  trigger_date,
});
const safe = (terms: OcfRecord) => ({ type: 'SAFE_CONVERSION', conversion_mfn: false, ...terms });
const note = (interest_rates: OcfRecord[], terms: OcfRecord = {}) => ({
  type: 'CONVERTIBLE_NOTE_CONVERSION',
  interest_rates,
  day_count_convention: 'ACTUAL_365',
  interest_payout: 'DEFERRED',
  interest_accrual_period: 'ANNUAL',
  compounding_type: 'SIMPLE',
  ...terms,
});
const interest = (accrual_start_date: string, accrual_end_date?: string) => ({
  rate: '0.05',
  accrual_start_date,
  ...(accrual_end_date === undefined ? {} : { accrual_end_date }),
});
const pps = (terms: OcfRecord) => ({ type: 'PPS_BASED_CONVERSION', description: 'Next round', ...terms });
const percent = (converts_to_percent: string) => ({
  type: 'FIXED_PERCENT_OF_CAPITALIZATION_CONVERSION',
  converts_to_percent,
});
const valuation = (terms: OcfRecord) => ({ type: 'VALUATION_BASED_CONVERSION', ...terms });

const relativeVesting = (length: number) => ({
  vesting_conditions: [
    { id: 'start', quantity: '0', trigger: { type: 'VESTING_START_DATE' }, next_condition_ids: ['later'] },
    {
      id: 'later',
      quantity: '1',
      trigger: {
        type: 'VESTING_SCHEDULE_RELATIVE',
        relative_to_condition_id: 'start',
        period: { type: 'DAYS', length, occurrences: 1 },
      },
      next_condition_ids: [],
    },
  ],
});
const vestingCondition = (amount: OcfRecord) => ({
  vesting_conditions: [{ id: 'start', trigger: { type: 'VESTING_START_DATE' }, next_condition_ids: [], ...amount }],
});

const BASES: Partial<Record<OcfEntityType, OcfRecord>> = {
  convertibleCancellation: { ...event, object_type: 'TX_CONVERTIBLE_CANCELLATION', reason_text: 'Reason' },
  convertibleConversion: {
    ...event,
    object_type: 'TX_CONVERTIBLE_CONVERSION',
    reason_text: 'Reason',
    trigger_id: 'trigger-1',
    resulting_security_ids: ['security-2'],
  },
  convertibleIssuance: {
    ...issuance,
    object_type: 'TX_CONVERTIBLE_ISSUANCE',
    investment_amount: usd('1'),
    convertible_type: 'NOTE',
    seniority: 1,
    conversion_triggers: [atWill(convertibleRight(fixedAmount()))],
  },
  convertibleTransfer: {
    ...event,
    object_type: 'TX_CONVERTIBLE_TRANSFER',
    amount: usd('1'),
    resulting_security_ids: ['security-2'],
  },
  equityCompensationCancellation: { ...reduction, object_type: 'TX_EQUITY_COMPENSATION_CANCELLATION' },
  equityCompensationExercise: { ...transfer, object_type: 'TX_EQUITY_COMPENSATION_EXERCISE' },
  equityCompensationIssuance: {
    ...issuance,
    object_type: 'TX_EQUITY_COMPENSATION_ISSUANCE',
    compensation_type: 'OPTION',
    quantity: '100',
    exercise_price: usd('1'),
    expiration_date: null,
    termination_exercise_windows: [],
  },
  equityCompensationRelease: {
    ...transfer,
    object_type: 'TX_EQUITY_COMPENSATION_RELEASE',
    settlement_date: '2024-06-02',
    release_price: usd('1'),
  },
  equityCompensationRepricing: { ...event, object_type: 'TX_EQUITY_COMPENSATION_REPRICING' },
  equityCompensationTransfer: { ...transfer, object_type: 'TX_EQUITY_COMPENSATION_TRANSFER' },
  financing: { object_type: 'FINANCING', id: 'financing-1', name: 'Seed', date: '2024-01-15', issuance_ids: ['i-1'] },
  issuer: {
    object_type: 'ISSUER',
    id: 'issuer-1',
    legal_name: 'Acme',
    country_of_formation: 'US',
    formation_date: '2024-01-01',
    tax_ids: [],
  },
  issuerAuthorizedSharesAdjustment: {
    object_type: 'TX_ISSUER_AUTHORIZED_SHARES_ADJUSTMENT',
    id: 'event-1',
    date: '2024-06-01',
    issuer_id: 'issuer-1',
  },
  stakeholder: {
    object_type: 'STAKEHOLDER',
    id: 'stakeholder-1',
    name: { legal_name: 'Alice Doe' },
    stakeholder_type: 'INDIVIDUAL',
  },
  stockCancellation: { ...reduction, object_type: 'TX_STOCK_CANCELLATION' },
  stockClass: {
    object_type: 'STOCK_CLASS',
    id: 'stock-class-1',
    name: 'Common',
    class_type: 'COMMON',
    default_id_prefix: 'CS-',
    initial_shares_authorized: '100',
    votes_per_share: '1',
    seniority: '1',
  },
  stockClassAuthorizedSharesAdjustment: {
    object_type: 'TX_STOCK_CLASS_AUTHORIZED_SHARES_ADJUSTMENT',
    id: 'event-1',
    date: '2024-06-01',
    stock_class_id: 'stock-class-1',
  },
  stockClassConversionRatioAdjustment: {
    object_type: 'TX_STOCK_CLASS_CONVERSION_RATIO_ADJUSTMENT',
    id: 'event-1',
    date: '2024-06-01',
    stock_class_id: 'stock-class-1',
  },
  stockClassSplit: {
    object_type: 'TX_STOCK_CLASS_SPLIT',
    id: 'event-1',
    date: '2024-06-01',
    stock_class_id: 'stock-class-1',
  },
  stockConversion: {
    ...event,
    object_type: 'TX_STOCK_CONVERSION',
    quantity_converted: '1',
    resulting_security_ids: ['security-2'],
  },
  stockIssuance: {
    ...issuance,
    object_type: 'TX_STOCK_ISSUANCE',
    stock_class_id: 'stock-class-1',
    stock_legend_ids: [],
    quantity: '100',
    share_price: usd('1'),
  },
  stockLegendTemplate: { object_type: 'STOCK_LEGEND_TEMPLATE', id: 'legend-1', name: 'Legend' },
  stockPlan: {
    object_type: 'STOCK_PLAN',
    id: 'plan-1',
    plan_name: 'Plan',
    initial_shares_reserved: '1',
    stock_class_ids: ['stock-class-1'],
  },
  stockPlanPoolAdjustment: {
    object_type: 'TX_STOCK_PLAN_POOL_ADJUSTMENT',
    id: 'event-1',
    date: '2024-06-01',
    stock_plan_id: 'plan-1',
  },
  stockPlanReturnToPool: {
    ...reduction,
    object_type: 'TX_STOCK_PLAN_RETURN_TO_POOL',
    stock_plan_id: 'plan-1',
  },
  stockReissuance: { ...event, object_type: 'TX_STOCK_REISSUANCE' },
  stockRepurchase: { ...event, object_type: 'TX_STOCK_REPURCHASE', quantity: '1', price: usd('1') },
  stockTransfer: { ...transfer, object_type: 'TX_STOCK_TRANSFER' },
  valuation: {
    object_type: 'VALUATION',
    id: 'valuation-1',
    stock_class_id: 'stock-class-1',
    effective_date: '2024-01-15',
    valuation_type: '409A',
  },
  vestingAcceleration: { ...reduction, object_type: 'TX_VESTING_ACCELERATION' },
  vestingTerms: {
    object_type: 'VESTING_TERMS',
    id: 'terms-1',
    name: 'Terms',
    description: 'Terms',
    allocation_type: 'CUMULATIVE_ROUNDING',
  },
  warrantCancellation: { ...reduction, object_type: 'TX_WARRANT_CANCELLATION' },
  warrantExercise: {
    ...event,
    object_type: 'TX_WARRANT_EXERCISE',
    trigger_id: 'trigger-1',
    resulting_security_ids: ['security-2'],
  },
  warrantIssuance: {
    ...issuance,
    object_type: 'TX_WARRANT_ISSUANCE',
    purchase_price: usd('1'),
    exercise_triggers: [],
  },
  warrantTransfer: { ...transfer, object_type: 'TX_WARRANT_TRANSFER' },
};

const write = (entityType: OcfEntityType, values: OcfRecord) =>
  writeToLedgerData(entityType, { ...BASES[entityType], ...values });

function refusal(run: () => unknown): OcpValidationError {
  try {
    run();
  } catch (error) {
    if (error instanceof OcpValidationError) return error;
    throw error;
  }
  throw new Error('Expected the write to be refused');
}

type Row = readonly [entityType: OcfEntityType, fieldPath: string, refused: OcfRecord, accepted: OcfRecord];

const convertibleMechanism = (refused: OcfRecord, accepted: OcfRecord, field: string): Row => [
  'convertibleIssuance',
  `conversion_triggers[0].conversion_right.conversion_mechanism.${field}`,
  { conversion_triggers: [atWill(convertibleRight(refused))] },
  { conversion_triggers: [atWill(convertibleRight(accepted))] },
];
const warrantMechanism = (refused: OcfRecord, accepted: OcfRecord, field: string): Row => [
  'warrantIssuance',
  `exercise_triggers[0].conversion_right.conversion_mechanism.${field}`,
  { exercise_triggers: [atWill(warrantRight(refused))] },
  { exercise_triggers: [atWill(warrantRight(accepted))] },
];

const exerciseWindow = (period: number) => ({
  termination_exercise_windows: [{ reason: 'VOLUNTARY_OTHER', period, period_type: 'DAYS' }],
});

const ROWS: readonly Row[] = [
  // Whole numbers: a Daml Int has 64 bits, and the largest JavaScript number that fits is 2^63 - 1024.
  ['convertibleIssuance', 'seniority', { seniority: 2 ** 63 }, { seniority: 2 ** 63 - 1024 }],
  ['convertibleIssuance', 'seniority', { seniority: 1e21 }, { seniority: 1 }],
  ['convertibleIssuance', 'seniority', { seniority: -1e19 }, { seniority: 1024 - 2 ** 63 }],
  [
    'equityCompensationIssuance',
    'termination_exercise_windows[0].period',
    exerciseWindow(2 ** 63),
    exerciseWindow(2 ** 63 - 1024),
  ],
  // Quantities
  ['convertibleCancellation', 'amount.amount', { amount: usd('0') }, { amount: usd('0.01') }],
  ['convertibleConversion', 'quantity_converted', { quantity_converted: '0' }, { quantity_converted: '0.0000000001' }],
  ['convertibleTransfer', 'amount.amount', { amount: usd('0') }, { amount: usd('0.01') }],
  ['equityCompensationCancellation', 'quantity', { quantity: '0' }, { quantity: '1' }],
  ['equityCompensationExercise', 'quantity', { quantity: '-1' }, { quantity: '0' }],
  ['equityCompensationRelease', 'quantity', { quantity: '0' }, { quantity: '1' }],
  ['equityCompensationTransfer', 'quantity', { quantity: '0' }, { quantity: '1' }],
  ['stockCancellation', 'quantity', { quantity: '0' }, { quantity: '1' }],
  ['stockConversion', 'quantity_converted', { quantity_converted: '0' }, { quantity_converted: '1' }],
  ['stockIssuance', 'quantity', { quantity: '0' }, { quantity: '1' }],
  ['stockPlanReturnToPool', 'quantity', { quantity: '0' }, { quantity: '1' }],
  ['stockRepurchase', 'quantity', { quantity: '0' }, { quantity: '1' }],
  ['stockTransfer', 'quantity', { quantity: '0' }, { quantity: '1' }],
  ['vestingAcceleration', 'quantity', { quantity: '0' }, { quantity: '1' }],
  ['warrantCancellation', 'quantity', { quantity: '0' }, { quantity: '1' }],
  ['warrantTransfer', 'quantity', { quantity: '0' }, { quantity: '1' }],

  // Totals that may be 0 but not negative
  [
    'issuerAuthorizedSharesAdjustment',
    'new_shares_authorized',
    { new_shares_authorized: '-1' },
    { new_shares_authorized: '0' },
  ],
  [
    'stockClassAuthorizedSharesAdjustment',
    'new_shares_authorized',
    { new_shares_authorized: '-1' },
    { new_shares_authorized: '0' },
  ],
  ['stockPlanPoolAdjustment', 'shares_reserved', { shares_reserved: '-1' }, { shares_reserved: '0' }],
  ['stockPlan', 'initial_shares_reserved', { initial_shares_reserved: '-1' }, { initial_shares_reserved: '0' }],
  ['issuer', 'initial_shares_authorized', { initial_shares_authorized: '-1' }, { initial_shares_authorized: '0' }],
  ['stockClass', 'initial_shares_authorized', { initial_shares_authorized: '-1' }, { initial_shares_authorized: '0' }],
  ['stockClass', 'votes_per_share', { votes_per_share: '-1' }, { votes_per_share: '0' }],
  ['stockClass', 'seniority', { seniority: '-1' }, { seniority: '0' }],
  [
    'stockClass',
    'liquidation_preference_multiple',
    { liquidation_preference_multiple: '-1' },
    { liquidation_preference_multiple: '0' },
  ],
  [
    'stockClass',
    'participation_cap_multiple',
    { participation_cap_multiple: '-1' },
    { participation_cap_multiple: '0' },
  ],
  [
    'equityCompensationIssuance',
    'termination_exercise_windows[0].period',
    { termination_exercise_windows: [{ reason: 'VOLUNTARY_OTHER', period: -1, period_type: 'DAYS' }] },
    { termination_exercise_windows: [{ reason: 'VOLUNTARY_OTHER', period: 0, period_type: 'DAYS' }] },
  ],

  // Money
  [
    'convertibleIssuance',
    'investment_amount.amount',
    { investment_amount: usd('-1') },
    { investment_amount: usd('0') },
  ],
  ['equityCompensationIssuance', 'exercise_price.amount', { exercise_price: usd('-1') }, { exercise_price: usd('0') }],
  ['equityCompensationIssuance', 'base_price.amount', { base_price: usd('-1') }, { base_price: usd('0') }],
  ['equityCompensationRelease', 'release_price.amount', { release_price: usd('-1') }, { release_price: usd('0') }],
  [
    'equityCompensationRepricing',
    'new_exercise_price.amount',
    { new_exercise_price: usd('-1') },
    { new_exercise_price: usd('0') },
  ],
  ['stockClass', 'par_value.amount', { par_value: usd('-1') }, { par_value: usd('0') }],
  ['stockClass', 'price_per_share.amount', { price_per_share: usd('-1') }, { price_per_share: usd('0') }],
  ['stockIssuance', 'share_price.amount', { share_price: usd('-1') }, { share_price: usd('0') }],
  ['stockRepurchase', 'price.amount', { price: usd('-1') }, { price: usd('0') }],
  ['valuation', 'price_per_share.amount', { price_per_share: usd('-1') }, { price_per_share: usd('0') }],
  ['warrantIssuance', 'purchase_price.amount', { purchase_price: usd('-1') }, { purchase_price: usd('0') }],

  // Lists
  ['convertibleConversion', 'resulting_security_ids', { resulting_security_ids: [] }, {}],
  ['equityCompensationRelease', 'resulting_security_ids', { resulting_security_ids: [] }, {}],
  ['stockConversion', 'resulting_security_ids', { resulting_security_ids: [] }, {}],
  ['stockReissuance', 'resulting_security_ids', { resulting_security_ids: [] }, { resulting_security_ids: ['s-2'] }],
  ['warrantExercise', 'resulting_security_ids', { resulting_security_ids: [] }, {}],

  // Texts
  ['stockCancellation', 'reason_text', { reason_text: '' }, { reason_text: ' ' }],
  ['convertibleConversion', 'reason_text', { reason_text: '' }, { reason_text: 'x' }],
  ['stockLegendTemplate', 'text', { text: '' }, { text: 'x' }],
  ['stockIssuance', 'custom_id', { custom_id: '' }, { custom_id: 'x' }],
  [
    'stockIssuance',
    'security_law_exemptions[0].description',
    { security_law_exemptions: [{ description: '', jurisdiction: 'US' }] },
    { security_law_exemptions: [{ description: 'Rule 701', jurisdiction: 'US' }] },
  ],
  ['stockTransfer', 'resulting_security_ids[1]', { resulting_security_ids: ['a', ''] }, {}],
  ['stakeholder', 'name.legal_name', { name: { legal_name: '' } }, {}],
  [
    'stakeholder',
    'tax_ids[0].tax_id',
    { tax_ids: [{ tax_id: '', country: 'US' }] },
    { tax_ids: [{ tax_id: '1', country: 'US' }] },
  ],

  // Countries and contact details
  ['issuer', 'country_of_formation', { country_of_formation: 'UK' }, { country_of_formation: 'GB' }],
  [
    'issuer',
    'address.country',
    { address: { address_type: 'LEGAL', country: 'UK' } },
    { address: { address_type: 'LEGAL', country: 'GB' } },
  ],
  [
    'issuer',
    'tax_ids[0].country',
    { tax_ids: [{ tax_id: '1', country: 'UK' }] },
    { tax_ids: [{ tax_id: '1', country: 'GB' }] },
  ],
  [
    'stakeholder',
    'addresses[1].country',
    { addresses: ['US', 'XX'].map((country) => ({ address_type: 'LEGAL', country })) },
    { addresses: ['US', 'CA'].map((country) => ({ address_type: 'LEGAL', country })) },
  ],
  [
    'stakeholder',
    'contact_info',
    { contact_info: { phone_numbers: [], emails: [] } },
    { contact_info: { emails: [{ email_type: 'OTHER', email_address: 'a@example.com' }] } },
  ],
  [
    'stakeholder',
    'primary_contact',
    { primary_contact: { name: { legal_name: 'Bob Roe' }, phone_numbers: [], emails: [] } },
    {
      primary_contact: {
        name: { legal_name: 'Bob Roe' },
        phone_numbers: [{ phone_type: 'OTHER', phone_number: '+1 555 010 0000' }],
        emails: [],
      },
    },
  ],

  // Vesting
  ['vestingTerms', 'vesting_conditions[1].trigger.period.length', relativeVesting(0), relativeVesting(1)],
  [
    'vestingTerms',
    'vesting_conditions[0].portion.numerator',
    vestingCondition({ portion: { numerator: '-1', denominator: '1' } }),
    vestingCondition({ portion: { numerator: '0', denominator: '1' } }),
  ],
  [
    'vestingTerms',
    'vesting_conditions[0].portion.denominator',
    vestingCondition({ portion: { numerator: '1', denominator: '0' } }),
    vestingCondition({ portion: { numerator: '1', denominator: '1' } }),
  ],
  ['stockIssuance', 'vestings', { vestings, quantity: '99.9999999999' }, { vestings, quantity: '100' }],
  ['equityCompensationIssuance', 'vestings', { vestings, quantity: '99.9999999999' }, { vestings, quantity: '100' }],
  [
    'warrantIssuance',
    'vestings',
    { vestings, quantity: '99', quantity_source: 'INSTRUMENT_MAX' },
    { vestings, quantity: '99', quantity_source: 'INSTRUMENT_MIN' },
  ],

  // Ratios
  [
    'stockClassSplit',
    'split_ratio.numerator',
    { split_ratio: { numerator: '0', denominator: '1' } },
    { split_ratio: { numerator: '1', denominator: '1' } },
  ],
  [
    'stockClassConversionRatioAdjustment',
    'new_ratio_conversion_mechanism.ratio.denominator',
    {
      new_ratio_conversion_mechanism: ratioRight({ ratio: { numerator: '1', denominator: '0' } }).conversion_mechanism,
    },
    { new_ratio_conversion_mechanism: ratioRight().conversion_mechanism },
  ],
  [
    'stockClass',
    'conversion_rights[0].conversion_mechanism.ratio.numerator',
    { conversion_rights: [ratioRight({ ratio: { numerator: '0', denominator: '1' } })] },
    { conversion_rights: [ratioRight()] },
  ],
  [
    'warrantIssuance',
    'exercise_triggers[0].conversion_right.conversion_mechanism.conversion_price.amount',
    { exercise_triggers: [atWill(ratioRight({ conversion_price: usd('-1') }))] },
    { exercise_triggers: [atWill(ratioRight({ conversion_price: usd('0') }))] },
  ],

  // Dates
  [
    'equityCompensationIssuance',
    'expiration_date',
    { expiration_date: '2024-01-14' },
    { expiration_date: '2024-01-15' },
  ],
  [
    'warrantIssuance',
    'warrant_expiration_date',
    { warrant_expiration_date: '2024-01-14' },
    { warrant_expiration_date: '2024-01-15' },
  ],
  [
    'warrantIssuance',
    'exercise_triggers[0].trigger_date',
    { warrant_expiration_date: '2025-01-15', exercise_triggers: [onDate('2025-01-16')] },
    { warrant_expiration_date: '2025-01-15', exercise_triggers: [onDate('2025-01-15')] },
  ],
  [
    'warrantIssuance',
    'exercise_triggers[0].end_date',
    { warrant_expiration_date: '2025-01-15', exercise_triggers: [inRange('2024-01-15', '2025-01-16')] },
    { warrant_expiration_date: '2025-01-15', exercise_triggers: [inRange('2024-01-15', '2025-01-15')] },
  ],
  [
    'warrantIssuance',
    'exercise_triggers[0].end_date',
    { exercise_triggers: [inRange('2024-01-15', '2024-01-14')] },
    { exercise_triggers: [inRange('2024-01-15', '2024-01-15')] },
  ],
  [
    'warrantIssuance',
    'exercise_triggers[1].trigger_id',
    { exercise_triggers: ['a', 'a'].map((id) => atWill(warrantRight(fixedAmount()), id)) },
    { exercise_triggers: ['a', 'b'].map((id) => atWill(warrantRight(fixedAmount()), id)) },
  ],
  [
    'convertibleIssuance',
    'conversion_triggers[1].trigger_id',
    { conversion_triggers: ['a', 'a'].map((id) => atWill(convertibleRight(fixedAmount()), id)) },
    { conversion_triggers: ['a', 'b'].map((id) => atWill(convertibleRight(fixedAmount()), id)) },
  ],

  // Convertible mechanisms
  convertibleMechanism(safe({ conversion_discount: '1' }), safe({ conversion_discount: '0' }), 'conversion_discount'),
  convertibleMechanism(
    safe({ conversion_valuation_cap: usd('-1') }),
    safe({ conversion_valuation_cap: usd('0') }),
    'conversion_valuation_cap.amount'
  ),
  convertibleMechanism(
    note([interest('2024-01-15')], { exit_multiple: { numerator: '0', denominator: '1' } }),
    note([interest('2024-01-15')], { exit_multiple: { numerator: '2', denominator: '1' } }),
    'exit_multiple.numerator'
  ),
  convertibleMechanism(
    note([interest('2024-01-15', '2024-01-14')]),
    note([interest('2024-01-15', '2024-01-15')]),
    'interest_rates[0].accrual_end_date'
  ),
  // The later period comes first here: the contract sorts them before it compares.
  convertibleMechanism(
    note([interest('2024-07-01'), interest('2024-01-15', '2024-07-01')]),
    note([interest('2024-07-01'), interest('2024-01-15', '2024-06-30')]),
    'interest_rates[0].accrual_start_date'
  ),
  convertibleMechanism(
    note([interest('2024-01-15'), interest('2024-01-15')]),
    note([interest('2024-01-15'), interest('2024-01-16')]),
    'interest_rates[1].accrual_start_date'
  ),
  [
    'convertibleIssuance',
    'conversion_triggers[0].conversion_right.type',
    { conversion_triggers: [atWill(warrantRight(fixedAmount()))] },
    { conversion_triggers: [atWill(convertibleRight(fixedAmount()))] },
  ],
  [
    'convertibleIssuance',
    'conversion_triggers[1].conversion_right.type',
    { conversion_triggers: [atWill(convertibleRight(fixedAmount()), 'a'), atWill(ratioRight(), 'b')] },
    { conversion_triggers: [atWill(convertibleRight(fixedAmount()), 'a')] },
  ],
  convertibleMechanism(fixedAmount('0'), fixedAmount('1'), 'converts_to_quantity'),
  convertibleMechanism(percent('0'), percent('1'), 'converts_to_percent'),

  // Warrant mechanisms
  warrantMechanism(fixedAmount('0'), fixedAmount('1'), 'converts_to_quantity'),
  warrantMechanism(percent('0'), percent('1'), 'converts_to_percent'),
  warrantMechanism(
    pps({ discount: true, discount_percentage: '0' }),
    pps({ discount: true, discount_percentage: '1' }),
    'discount_percentage'
  ),
  warrantMechanism(
    pps({ discount: true, discount_amount: usd('-1') }),
    pps({ discount: true, discount_amount: usd('0') }),
    'discount_amount.amount'
  ),
  warrantMechanism(
    valuation({ valuation_type: 'ACTUAL' }),
    valuation({ valuation_type: 'ACTUAL', valuation_amount: usd('0') }),
    'valuation_amount'
  ),
];

describe('values the OCF schema allows and the v34 contract refuses', () => {
  it.each(ROWS)('%s names %s', (entityType, fieldPath, refused, accepted) => {
    const error = refusal(() => write(entityType, refused));
    expect(error.fieldPath).toBe(`${entityType}.${fieldPath}`);
    expect(error.message).toContain('The v34 contract cannot store');
    expect(error.code).toBe(OcpErrorCodes.OUT_OF_RANGE);
    expect(error.classification).toBe('v34_contract_limit');

    expect(() => write(entityType, accepted)).not.toThrow();
  });

  it.each<readonly [OcfEntityType, OcfRecord]>([
    ['stockIssuance', { cost_basis: usd('-1') }],
    ['equityCompensationIssuance', { quantity: '0' }],
    ['equityCompensationExercise', { resulting_security_ids: [] }],
    ['warrantIssuance', { quantity: '-1', exercise_price: usd('-1') }],
    ['convertibleIssuance', { seniority: -1, pro_rata: '-1' }],
    ['financing', { name: '' }],
  ])('keeps writing the odd %s values the contract does not check', (entityType, values) => {
    expect(() => write(entityType, values)).not.toThrow();
  });

  // The pattern of an OCF Percentage admits the empty text, and v34 refuses a discount without a number.
  it('names an empty percentage of a discount, and drops one where there is no discount', () => {
    const triggers = (discount: boolean) => ({
      exercise_triggers: [atWill(warrantRight(pps({ discount, discount_percentage: '' })))],
    });
    const error = refusal(() => write('warrantIssuance', triggers(true)));
    expect(error.fieldPath).toBe(
      'warrantIssuance.exercise_triggers[0].conversion_right.conversion_mechanism.discount_percentage'
    );
    expect(JSON.stringify(write('warrantIssuance', triggers(false)))).toContain('"discount_percentage":null');
  });

  it('applies to the issuer a new cap table is created with', () => {
    const params = (country_of_formation: string) =>
      ({
        issuerAuthorizationContractDetails: { templateId: 'template', contractId: 'contract' },
        issuerParty: 'issuer::party',
        issuerData: { ...BASES.issuer, country_of_formation },
      }) as unknown as CreateIssuerParams;
    expect(refusal(() => buildCreateIssuerCommand(params('UK'))).fieldPath).toBe('issuer.country_of_formation');
    expect(() => buildCreateIssuerCommand(params('GB'))).not.toThrow();
  });
});

describe('numbers above what a DAML Numeric(10) holds', () => {
  const LARGEST = '9'.repeat(28);
  const TOO_LARGE = `1${'0'.repeat(28)}`;

  /** Every text in a value, with its path and a copy of the value that has another text there. */
  function texts(value: unknown, path = ''): ReadonlyArray<{ path: string; replacedBy: (text: string) => unknown }> {
    if (typeof value === 'string') return [{ path, replacedBy: (text) => text }];
    if (typeof value !== 'object' || value === null) return [];
    return Object.entries(value).flatMap(([key, item]) =>
      texts(item, Array.isArray(value) ? `${path}[${key}]` : path === '' ? key : `${path}.${key}`).map((found) => ({
        path: found.path,
        replacedBy: (text: string) =>
          Array.isArray(value)
            ? value.map((other: unknown, index) => (String(index) === key ? found.replacedBy(text) : other))
            : { ...value, [key]: found.replacedBy(text) },
      }))
    );
  }

  const more: ReadonlyArray<readonly [OcfEntityType, OcfRecord]> = [
    [
      'stockIssuance',
      {
        cost_basis: usd('1'),
        vestings: [{ date: '2024-02-01', amount: '1' }],
        share_numbers_issued: [{ starting_share_number: '1', ending_share_number: '100' }],
      },
    ],
    ['equityCompensationIssuance', { vestings: [{ date: '2024-02-01', amount: '1' }] }],
    ['convertibleIssuance', { pro_rata: '1' }],
    ['warrantIssuance', { quantity: '1', exercise_price: usd('1'), vestings: [{ date: '2024-02-01', amount: '1' }] }],
    ['vestingTerms', vestingCondition({ quantity: '1' })],
    [
      'stockClass',
      {
        liquidation_preference_multiple: '1',
        participation_cap_multiple: '1',
        conversion_rights: [{ ...ratioRight(), converts_to_stock_class_id: 'stock-class-2' }],
      },
    ],
  ];

  const fields = new Map<string, readonly [entityType: OcfEntityType, path: string, tooLarge: OcfRecord]>();
  for (const [entityType, accepted] of [...ROWS.map(([type, , , values]) => [type, values] as const), ...more]) {
    const object = { ...BASES[entityType], ...accepted };
    const schema = getOcfSchema(object.object_type as string);
    for (const { path, replacedBy } of texts(object)) {
      // A text that may hold this number but no word is a number.
      const isNumber = schema.safeParse(replacedBy(TOO_LARGE)).success && !schema.safeParse(replacedBy('word')).success;
      if (isNumber) fields.set(`${entityType}.${path}`, [entityType, path, replacedBy(TOO_LARGE) as OcfRecord]);
    }
  }

  it('are tried in many fields', () => {
    expect(fields.size).toBeGreaterThan(70);
  });

  it.each([...fields.values()])('are refused in %s.%s', (entityType, path, tooLarge) => {
    const error = refusal(() => writeToLedgerData(entityType, tooLarge));
    // The error may name the path without the entity type.
    expect(`.${entityType}.${path}`.slice(-error.fieldPath.length - 1)).toBe(`.${error.fieldPath}`);
    expect(error.message).toMatch(/28[- ]digit|28 digits/);
  });

  it('are a limit of size only', () => {
    const quantityOf = (quantity: string) => write('stockCancellation', { quantity }).quantity;
    expect(quantityOf(`${LARGEST}.${'9'.repeat(10)}`)).toBe(`${LARGEST}.${'9'.repeat(10)}`);
    expect(quantityOf(`+${'0'.repeat(300)}${LARGEST}`)).toBe(LARGEST);
  });
});
