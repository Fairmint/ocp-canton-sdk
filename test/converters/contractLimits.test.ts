import { OcpValidationError } from '../../src/errors';
import { convertToDaml } from '../../src/functions/OpenCapTable/capTable/ocfToDaml';
import { stockIssuance } from '../register/bookFixtures';

const money = { amount: '100', currency: 'USD' };
const customRight = {
  type: 'WARRANT_CONVERSION_RIGHT',
  conversion_mechanism: { type: 'CUSTOM_CONVERSION', custom_conversion_description: 'As agreed' },
};
const warrant = (...exercise_triggers: object[]) => ({
  object_type: 'TX_WARRANT_ISSUANCE',
  id: 'WI',
  date: '2024-01-01',
  security_id: 'W-1',
  custom_id: 'W-1',
  stakeholder_id: 'SH',
  security_law_exemptions: [],
  purchase_price: money,
  exercise_triggers,
});
const convertible = (conversion_mechanism: object) => ({
  object_type: 'TX_CONVERTIBLE_ISSUANCE',
  id: 'CI',
  date: '2024-01-01',
  security_id: 'C-1',
  custom_id: 'C-1',
  stakeholder_id: 'SH',
  security_law_exemptions: [],
  investment_amount: money,
  convertible_type: 'NOTE',
  seniority: 1,
  conversion_triggers: [
    {
      type: 'ELECTIVE_AT_WILL',
      trigger_id: 'T',
      conversion_right: { type: 'CONVERTIBLE_CONVERSION_RIGHT', conversion_mechanism },
    },
  ],
});
const note = (fields: object) => ({
  type: 'CONVERTIBLE_NOTE_CONVERSION',
  interest_rates: [{ rate: '0.05', accrual_start_date: '2024-01-01' }],
  day_count_convention: 'ACTUAL_365',
  interest_payout: 'DEFERRED',
  interest_accrual_period: 'ANNUAL',
  compounding_type: 'SIMPLE',
  ...fields,
});
const stockClass = (denominator: string, target: string) => ({
  object_type: 'STOCK_CLASS',
  id: 'CLS',
  name: 'Preferred',
  class_type: 'PREFERRED',
  default_id_prefix: 'PS-',
  initial_shares_authorized: '100',
  votes_per_share: '1',
  seniority: '1',
  conversion_rights: [
    {
      type: 'STOCK_CLASS_CONVERSION_RIGHT',
      converts_to_stock_class_id: target,
      conversion_mechanism: {
        type: 'RATIO_CONVERSION',
        ratio: { numerator: '1', denominator },
        conversion_price: money,
        rounding_type: 'NORMAL',
      },
    },
  ],
});
const document = (location: object) => ({
  object_type: 'DOCUMENT',
  id: 'DOC',
  md5: 'd41d8cd98f00b204e9800998ecf8427e',
  ...location,
});
const stakeholder = (fields: object) => ({
  object_type: 'STAKEHOLDER',
  id: 'SH',
  name: { legal_name: 'Alice' },
  stakeholder_type: 'INDIVIDUAL',
  ...fields,
});
const withEmail = (email_address: string) =>
  stakeholder({ contact_info: { emails: [{ email_type: 'OTHER', email_address }] } });
const range = (start_date: string, end_date: string) => ({
  type: 'ELECTIVE_IN_RANGE',
  trigger_id: 'T',
  start_date,
  end_date,
  conversion_right: customRight,
});

type EntityType = Parameters<typeof convertToDaml>[0];

const numbered = (...ranges: Array<[string, string]>) => ({
  ...stockIssuance({ quantity: '20' }),
  share_numbers_issued: ranges.map(([starting_share_number, ending_share_number]) => ({
    starting_share_number,
    ending_share_number,
  })),
});

function refusal(entityType: EntityType, data: object): OcpValidationError | undefined {
  try {
    convertToDaml(entityType, data as never);
    return undefined;
  } catch (error) {
    if (error instanceof OcpValidationError) return error;
    throw error;
  }
}

describe('values the contract refuses are refused first, naming the field', () => {
  const atWill = { type: 'ELECTIVE_AT_WILL', trigger_id: 'T', conversion_right: customRight };

  test.each<[string, EntityType, object, string]>([
    ['two triggers with one ID', 'warrantIssuance', warrant(atWill, atWill), 'exercise_triggers[1].trigger_id'],
    [
      'a range that ends before it starts',
      'warrantIssuance',
      warrant(range('2024-02-02', '2024-02-01')),
      'exercise_triggers[0].end_date',
    ],
    [
      'an interest period that ends before it starts',
      'convertibleIssuance',
      convertible(
        note({ interest_rates: [{ rate: '0.05', accrual_start_date: '2024-02-02', accrual_end_date: '2024-02-01' }] })
      ),
      'conversion_right.conversion_mechanism.interest_rates[0].accrual_end_date',
    ],
    [
      'an exit multiple over zero',
      'convertibleIssuance',
      convertible(note({ exit_multiple: { numerator: '2', denominator: '0' } })),
      'conversion_mechanism.exit_multiple.denominator',
    ],
    ['a ratio over zero', 'stockClass', stockClass('0.0', 'CLS-2'), 'conversion_mechanism.ratio.denominator'],
    [
      'a class that converts into itself',
      'stockClass',
      stockClass('1', 'CLS'),
      'conversion_rights[0].converts_to_stock_class_id',
    ],
    ['a share number below 1', 'stockIssuance', numbered(['0', '20']), 'share_numbers_issued[0].starting_share_number'],
    ['a share number with a fraction', 'stockIssuance', numbered(['1', '2.5']), 'issued[0].ending_share_number'],
    ['a reversed range of share numbers', 'stockIssuance', numbered(['1', '2'], ['5', '4']), 'issued[1].ending'],
    ['overlapping share numbers', 'stockIssuance', numbered(['10', '20'], ['1', '10']), 'share_numbers_issued[0]'],
    ['a date in the year 0', 'stockIssuance', { ...numbered(), date: '0000-02-29' }, 'stockIssuance.date'],
    ['an empty path', 'document', document({ path: '' }), 'document.path'],
    ['an absolute path', 'document', document({ path: '/a.pdf' }), 'document.path'],
    ['a path on a drive', 'document', document({ path: 'C:\\a.pdf' }), 'document.path'],
    ['a URI without a scheme', 'document', document({ uri: './a.pdf' }), 'document.uri'],
  ])('%s', (_name, entityType, data, field) => {
    expect(refusal(entityType, data)).toMatchObject({
      classification: 'contract_limit',
      fieldPath: expect.stringContaining(field),
    });
  });

  test.each<[string, EntityType, object]>([
    ['share numbers in any order', 'stockIssuance', numbered(['11', '20.0'], ['+1', '10'], ['21', '21'])],
    ['a range of one day', 'warrantIssuance', warrant(range('2024-02-01', '2024-02-01'))],
    [
      'a ratio of zero',
      'convertibleIssuance',
      convertible(note({ exit_multiple: { numerator: '0', denominator: '2' } })),
    ],
    ['a class that converts into another', 'stockClass', stockClass('1', 'CLS-2')],
    ['a file name with a colon', 'document', document({ path: 'Exhibit: A.pdf' })],
    ['a URI with a space', 'document', document({ uri: 's3://bucket/an agreement.pdf' })],
  ])('takes %s', (_name, entityType, data) => {
    expect(refusal(entityType, data)).toBeUndefined();
  });
});

describe('e-mail addresses are those of RFC 5322', () => {
  test.each([
    'a@b.co',
    'a@localhost',
    'first.last+tag@example.com',
    '"joe bloggs"@example.com',
    '"joe@bloggs"@example.com',
    'joe.bloggs@[127.0.0.1]',
  ])('takes %s', (address) => {
    expect(refusal('stakeholder', withEmail(address))).toBeUndefined();
  });

  test.each([
    'Joe Bloggs <joe@example.com>',
    'a@example.com, b@example.com',
    'a@b@example.com',
    'te..st@example.com',
    'jane@example.com.',
    'josé@example.com',
    'a@example.com\n',
    '@example.com',
    '',
  ])('refuses %j', (address) => {
    expect(refusal('stakeholder', withEmail(address))).toBeDefined();
  });
});

test.each(['a\ud800b', '\udc00', 'a\u0000b'])('text the ledger would change or refuse (%j) is refused', (text) => {
  expect(refusal('stakeholder', stakeholder({ comments: ['ok', text] }))).toMatchObject({
    classification: 'invalid_ocf_json',
    fieldPath: expect.stringContaining('comments[1]'),
  });
  expect(refusal('stakeholder', stakeholder({ comments: ['A whole pair: \ud83d\ude00'] }))).toBeUndefined();
});
