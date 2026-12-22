/** Schema-valid OCF objects with made-up data. Every builder takes overrides, and `undefined` removes a field. */

export type OcfJson = Record<string, unknown>;

function build(defaults: OcfJson, overrides: OcfJson): OcfJson {
  return Object.fromEntries(Object.entries({ ...defaults, ...overrides }).filter(([, value]) => value !== undefined));
}

export const usd = (amount: string): OcfJson => ({ amount, currency: 'USD' });

export const issuer = (overrides: OcfJson = {}): OcfJson =>
  build(
    {
      object_type: 'ISSUER',
      id: 'issuer',
      legal_name: 'Example Inc.',
      formation_date: '2015-01-01',
      country_of_formation: 'US',
    },
    overrides
  );

export const stakeholder = (id: string, overrides: OcfJson = {}): OcfJson =>
  build(
    { object_type: 'STAKEHOLDER', id, name: { legal_name: `Holder ${id}` }, stakeholder_type: 'INDIVIDUAL' },
    overrides
  );

export const stockClass = (id: string, overrides: OcfJson = {}): OcfJson =>
  build(
    {
      object_type: 'STOCK_CLASS',
      id,
      name: `Class ${id}`,
      class_type: 'COMMON',
      default_id_prefix: `${id}-`,
      initial_shares_authorized: '10000000',
      votes_per_share: '1',
      seniority: '1',
    },
    overrides
  );

export const ratioRight = (toClassId?: string): OcfJson =>
  build(
    {
      type: 'STOCK_CLASS_CONVERSION_RIGHT',
      conversion_mechanism: ratioMechanism(),
      converts_to_stock_class_id: toClassId,
    },
    {}
  );

export const ratioMechanism = (): OcfJson => ({
  type: 'RATIO_CONVERSION',
  conversion_price: usd('1'),
  ratio: { numerator: '1', denominator: '1' },
  rounding_type: 'NORMAL',
});

export const stockPlan = (id: string, overrides: OcfJson = {}): OcfJson =>
  build(
    {
      object_type: 'STOCK_PLAN',
      id,
      plan_name: `Plan ${id}`,
      initial_shares_reserved: '1000000',
      stock_class_ids: ['common'],
    },
    overrides
  );

export const legend = (id: string): OcfJson => ({
  object_type: 'STOCK_LEGEND_TEMPLATE',
  id,
  name: `Legend ${id}`,
  text: 'Restricted.',
});

export const vestingTerms = (id: string): OcfJson => ({
  object_type: 'VESTING_TERMS',
  id,
  name: `Terms ${id}`,
  description: 'All at start',
  allocation_type: 'CUMULATIVE_ROUNDING',
  vesting_conditions: [
    {
      id: 'start',
      portion: { numerator: '1', denominator: '1' },
      trigger: { type: 'VESTING_START_DATE' },
      next_condition_ids: [],
    },
  ],
});

/** Any transaction: its id is `id`, and only `date` has a default. */
export const tx = (type: string, id: string, fields: OcfJson): OcfJson =>
  build({ object_type: type, id, date: '2021-01-01' }, fields);

export const stock = (securityId: string, overrides: OcfJson = {}): OcfJson =>
  tx('TX_STOCK_ISSUANCE', `iss-${securityId}`, {
    date: '2020-01-01',
    security_id: securityId,
    custom_id: `CS-${securityId}`,
    stakeholder_id: 'alice',
    stock_class_id: 'common',
    security_law_exemptions: [],
    share_price: usd('1'),
    stock_legend_ids: [],
    quantity: '100',
    ...overrides,
  });

export const option = (securityId: string, overrides: OcfJson = {}): OcfJson =>
  tx('TX_EQUITY_COMPENSATION_ISSUANCE', `iss-${securityId}`, {
    date: '2020-01-01',
    security_id: securityId,
    custom_id: `OP-${securityId}`,
    stakeholder_id: 'alice',
    stock_plan_id: 'plan',
    stock_class_id: 'common',
    security_law_exemptions: [],
    compensation_type: 'OPTION_NSO',
    exercise_price: usd('1'),
    expiration_date: null,
    termination_exercise_windows: [],
    quantity: '100',
    ...overrides,
  });

export const exerciseTrigger = (id: string, toClassId = 'common'): OcfJson => ({
  type: 'ELECTIVE_AT_WILL',
  trigger_id: id,
  conversion_right: {
    type: 'WARRANT_CONVERSION_RIGHT',
    conversion_mechanism: { type: 'FIXED_AMOUNT_CONVERSION', converts_to_quantity: '100' },
    converts_to_stock_class_id: toClassId,
  },
});

export const warrant = (securityId: string, overrides: OcfJson = {}): OcfJson =>
  tx('TX_WARRANT_ISSUANCE', `iss-${securityId}`, {
    date: '2020-01-01',
    security_id: securityId,
    custom_id: `W-${securityId}`,
    stakeholder_id: 'alice',
    security_law_exemptions: [],
    purchase_price: usd('0'),
    exercise_triggers: [exerciseTrigger('t1')],
    quantity: '100',
    quantity_source: 'INSTRUMENT_FIXED',
    ...overrides,
  });

export const safeTrigger = (id: string, toClassId?: string): OcfJson => ({
  type: 'ELECTIVE_AT_WILL',
  trigger_id: id,
  conversion_right: build(
    {
      type: 'CONVERTIBLE_CONVERSION_RIGHT',
      conversion_mechanism: { type: 'SAFE_CONVERSION', conversion_mfn: false },
      converts_to_stock_class_id: toClassId,
    },
    {}
  ),
});

export const safe = (securityId: string, overrides: OcfJson = {}): OcfJson =>
  tx('TX_CONVERTIBLE_ISSUANCE', `iss-${securityId}`, {
    date: '2020-01-01',
    security_id: securityId,
    custom_id: `SAFE-${securityId}`,
    stakeholder_id: 'alice',
    security_law_exemptions: [],
    investment_amount: usd('100'),
    convertible_type: 'SAFE',
    conversion_triggers: [safeTrigger('c1')],
    seniority: 1,
    ...overrides,
  });

export const stockTransfer = (
  id: string,
  from: string,
  quantity: string,
  to: string[],
  fields: OcfJson = {}
): OcfJson => tx('TX_STOCK_TRANSFER', id, { security_id: from, quantity, resulting_security_ids: to, ...fields });

export const stockCancellation = (id: string, from: string, quantity: string, fields: OcfJson = {}): OcfJson =>
  tx('TX_STOCK_CANCELLATION', id, { security_id: from, quantity, reason_text: 'Cancelled', ...fields });

export const optionCancellation = (id: string, from: string, quantity: string, fields: OcfJson = {}): OcfJson =>
  tx('TX_EQUITY_COMPENSATION_CANCELLATION', id, { security_id: from, quantity, reason_text: 'Left', ...fields });

export const optionExercise = (
  id: string,
  from: string,
  quantity: string,
  to: string[],
  fields: OcfJson = {}
): OcfJson =>
  tx('TX_EQUITY_COMPENSATION_EXERCISE', id, { security_id: from, quantity, resulting_security_ids: to, ...fields });

export const stockRetraction = (id: string, from: string, fields: OcfJson = {}): OcfJson =>
  tx('TX_STOCK_RETRACTION', id, { security_id: from, reason_text: 'Void', ...fields });

export const stockSplit = (id: string, numerator: string, denominator: string, fields: OcfJson = {}): OcfJson =>
  tx('TX_STOCK_CLASS_SPLIT', id, { stock_class_id: 'common', split_ratio: { numerator, denominator }, ...fields });

/** An authorization that goes with a split on the same day, so that the split raises no question by itself. */
export const authorize = (id: string, shares: string, fields: OcfJson = {}): OcfJson =>
  tx('TX_STOCK_CLASS_AUTHORIZED_SHARES_ADJUSTMENT', id, {
    stock_class_id: 'common',
    new_shares_authorized: shares,
    ...fields,
  });

/** The definitions the other builders refer to. */
export const definitions = (): OcfJson[] => [
  issuer(),
  stakeholder('alice'),
  stakeholder('bob'),
  stockClass('common'),
  stockPlan('plan'),
  legend('legend'),
  vestingTerms('terms'),
];
