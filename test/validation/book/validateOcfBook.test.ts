import {
  assertValidOcfBook,
  OcpBookValidationError,
  OcpValidationError,
  validateOcfBook,
  type OcfBookInput,
  type OcfBookViolation,
  type OcfBookViolationRef,
} from '../../../src';
import type { OcfManifest } from '../../../src/utils/cantonOcfExtractor';
import { findings } from './bookFindings';
import {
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
  ratioRight,
  safe,
  safeTrigger,
  stakeholder,
  stock,
  stockCancellation,
  stockClass,
  stockTransfer,
  tx,
  vestingTerms,
  warrant,
  type OcfJson,
} from './bookFixtures';

const fail = (): never => {
  throw new Error('no value');
};

const refs = (violations: readonly OcfBookViolation[]): OcfBookViolationRef[] =>
  violations.map(({ rule, subject }) => ({ rule, subject }));

describe('validateOcfBook input', () => {
  const objects = [...definitions(), stock('s'), stockCancellation('x', 's', '101')];

  it('reads a manifest as extractCantonOcfManifest returns it', () => {
    const manifest: OcfManifest = {
      issuer: issuer(),
      stakeholders: [stakeholder('alice')],
      stockClasses: [stockClass('common')],
      stockPlans: [],
      vestingTerms: [],
      stockLegendTemplates: [],
      valuations: [],
      documents: [],
      financings: [],
      transactions: [stock('s'), stockCancellation('x', 's', '101')],
    };
    const report = validateOcfBook(manifest);
    expect(refs(report.violations)).toEqual([{ rule: 'overdraw', subject: 'TX_STOCK_CANCELLATION:x' }]);
    expect(report.counts.objects).toBe(5);
  });

  it('gives the same findings for a list in any order, and for any iterable', () => {
    const expected = [{ rule: 'overdraw', subject: 'TX_STOCK_CANCELLATION:x' }];
    expect(refs(validateOcfBook(objects).violations)).toEqual(expected);
    expect(refs(validateOcfBook([...objects].reverse()).violations)).toEqual(expected);
    expect(refs(validateOcfBook(new Set(objects)).violations)).toEqual(expected);
  });

  it('does not change its input', () => {
    const input = [...definitions(), stock('s', { stock_plan_id: '00000000-0000-0000-0000-000000000000' })];
    const before = JSON.stringify(input);
    expect(validateOcfBook(input).ok).toBe(true);
    expect(JSON.stringify(input)).toBe(before);
  });

  it('takes plan security records as equity compensation', () => {
    const report = validateOcfBook([
      ...definitions(),
      option('o', { object_type: 'TX_PLAN_SECURITY_ISSUANCE' }),
      optionCancellation('x', 'o', '40', { object_type: 'TX_PLAN_SECURITY_CANCELLATION' }),
      optionCancellation('x', 'o', '40'),
    ]);
    expect(refs(report.violations)).toEqual([
      { rule: 'duplicate_object_id', subject: 'TX_EQUITY_COMPENSATION_CANCELLATION:x' },
      { rule: 'partial_without_balance', subject: 'TX_EQUITY_COMPENSATION_CANCELLATION:x' },
    ]);
  });
});

describe('validateOcfBook on bad data', () => {
  const cyclic: Record<string, unknown> = { object_type: 'STAKEHOLDER' };
  cyclic.self = cyclic;
  const throwing = {
    get object_type(): string {
      throw new Error('no value');
    },
  };
  const unreadable: Array<[string, unknown]> = [
    ['null', null],
    ['undefined', undefined],
    ['a number', 1],
    ['a list', []],
    ['a bigint', 1n],
    ['a function', () => 1],
    ['a cyclic object', cyclic],
    ['a throwing getter', throwing],
    // As `null`, which JSON has for them, these would be a grant without an expiration.
    ['a grant that expires on NaN', option('o', { expiration_date: NaN })],
    ['a grant that expires on infinity', option('o', { expiration_date: -Infinity })],
    ['an unknown type', { object_type: 'TX_STOCK_GIFT', id: 'x' }],
    ['a type from the prototype', { object_type: 'toString', id: 'x' }],
  ];

  it.each(unreadable)('reports %s and checks the rest', (_name, entry) => {
    const report = validateOcfBook([entry, ...definitions(), stock('s'), stockCancellation('x', 's', '101')]);
    expect(refs(report.violations)).toEqual([
      { rule: 'unreadable_object', subject: 'ENTRY' },
      { rule: 'overdraw', subject: 'TX_STOCK_CANCELLATION:x' },
    ]);
  });

  it.each([null, undefined, 5, 'text', { transactions: 7 }, { transactions: null }])(
    'reports the input %p',
    (input) => {
      const report = validateOcfBook(input as OcfBookInput);
      expect(report.ok).toBe(false);
      expect(report.counts.byRule).toMatchObject({ unreadable_object: 1, issuer_count: 1 });
    }
  );

  it.each<[string, unknown, string[]]>([
    ['a misspelled list', { issuer: issuer(), transaction: [stock('s')] }, ['transaction']],
    ['a manifest file', { issuer: issuer(), stakeholders: [], ocf_version: '1.2.0' }, ['ocf_version']],
    ['one object', stock('s'), ['input']],
    ['an empty object', {}, ['input']],
    ['only lists it does not know', { items: [stock('s')] }, ['input']],
    [
      'a list that cannot be read',
      {
        issuer: issuer(),
        get transactions(): unknown {
          throw new Error('no value');
        },
      },
      ['transactions'],
    ],
  ])('never takes %s for a sound book', (_name, input, subjects) => {
    for (const scope of ['full', 'partial'] as const) {
      const report = validateOcfBook(input as OcfBookInput, { scope });
      expect(report.ok).toBe(false);
      expect(
        report.violations.filter(({ rule }) => rule === 'unreadable_object').map(({ subject }) => subject)
      ).toEqual(subjects);
    }
  });

  it.each<[string, ProxyHandler<OcfJson>, boolean]>([
    ['whether it has a member', { has: () => fail() }, false],
    ['for its members', { ownKeys: () => fail() }, true],
  ])('reports an input that throws when it is asked %s, and checks what it could read', (_name, traps, isRead) => {
    const input = new Proxy({ issuer: issuer(), stakeholders: [stakeholder('alice', { name: 7 })] }, traps);
    const { ok, violations, counts } = validateOcfBook(input);
    expect(ok).toBe(false);
    expect(refs(violations)).toContainEqual({ rule: 'unreadable_object', subject: 'input' });
    expect(counts.objects).toBe(isRead ? 2 : 0);
    expect(violations.some(({ rule }) => rule === 'schema_violation')).toBe(isRead);
  });

  it('takes a manifest member without a value as absent', () => {
    const manifest = { issuer: issuer(), documents: undefined, items: undefined, notes: null };
    expect(validateOcfBook(manifest as OcfBookInput).violations).toEqual([]);
  });

  it('compares copies of an object at any depth', () => {
    const nested = (depth: number, end: string) => {
      let value: unknown = end;
      for (let level = 0; level < depth; level += 1) value = [value];
      return stock('s', { extra: value });
    };
    // JSON.stringify itself gives up on much deeper ones, and that is reported as unreadable.
    for (const depth of [10, 3_000]) {
      const identical = (end: string) => {
        const { violations } = validateOcfBook([...definitions(), nested(depth, 'a'), nested(depth, end)]);
        return violations.find(({ rule }) => rule === 'duplicate_object_id')?.details.identical;
      };
      expect(identical('a')).toBe(true);
      expect(identical('b')).toBe(false);
    }
    const [first, { quantity, ...rest }] = [stock('s'), stock('s')];
    const reordered = validateOcfBook([...definitions(), first, { ...rest, quantity }]);
    expect(reordered.violations).toMatchObject([{ rule: 'duplicate_object_id', details: { identical: true } }]);
  });

  it('takes the all-zero UUID of a database for no split', () => {
    const reissued = (split: string) =>
      validateOcfBook([
        ...definitions(),
        stock('s'),
        tx('TX_STOCK_REISSUANCE', 'x', {
          security_id: 's',
          resulting_security_ids: ['t'],
          split_transaction_id: split,
        }),
        stock('t', { date: '2021-01-01' }),
      ]).violations.map(({ rule }) => rule);
    expect(reissued('00000000-0000-0000-0000-000000000000')).toEqual(['placeholder_reference']);
    expect(reissued('gone')).toEqual(['missing_split']);
  });

  it('takes the all-zero UUID of a database for no target of a conversion right', () => {
    const converting = (target: string) =>
      validateOcfBook([
        ...definitions(),
        safe('c', { conversion_triggers: [safeTrigger('c1', target)] }),
        warrant('w', { exercise_triggers: [exerciseTrigger('w1', target)] }),
      ]).violations.map(({ rule }) => rule);
    expect(converting('00000000-0000-0000-0000-000000000000')).toEqual([
      'placeholder_reference',
      'placeholder_reference',
    ]);
    expect(converting('gone')).toEqual(['missing_conversion_target']);
  });

  it('reports every malformed field once and derives nothing from them', () => {
    const report = validateOcfBook([
      ...definitions(),
      stock('s', { quantity: 'many' }),
      stockTransfer('x', 's', '50', ['t']),
      stock('t', { quantity: 50, date: '2021-02-30', stakeholder_id: 'bob' }),
      option('o'),
      optionExercise('y', 'o', '1e3', ['u']),
      stock('u', { quantity: '', date: 'soon', stock_legend_ids: 'legend', vestings: [null, 7] }),
    ]);
    expect(new Set(report.violations.map(({ rule }) => rule))).toEqual(new Set(['schema_violation']));
    expect(report.violations.map(({ subject }) => subject)).toEqual([
      'TX_STOCK_ISSUANCE:iss-t/date',
      'TX_STOCK_ISSUANCE:iss-t/quantity',
      'TX_STOCK_ISSUANCE:iss-u/date',
      'TX_STOCK_ISSUANCE:iss-u/quantity',
      'TX_STOCK_ISSUANCE:iss-u/vestings[0]',
      'TX_STOCK_ISSUANCE:iss-u/vestings[1]',
      'TX_STOCK_ISSUANCE:iss-u/stock_legend_ids',
      'TX_STOCK_ISSUANCE:iss-s/quantity',
      'TX_EQUITY_COMPENSATION_EXERCISE:y/quantity',
    ]);
  });

  it('survives every field of every kind of object being of the wrong type', () => {
    const objects = [
      ...definitions(),
      stock('s'),
      option('o'),
      stockTransfer('x', 's', '50', ['t'], { balance_security_id: 'b' }),
    ];
    for (const wrong of [null, 0, '', [], {}, [null], [{}], 'constructor', '__proto__']) {
      for (const object of objects) {
        for (const field of Object.keys(object)) {
          if (field === 'object_type') continue;
          const book = objects.map((other) => (other === object ? { ...other, [field]: wrong } : other));
          expect(() => validateOcfBook(book)).not.toThrow();
        }
      }
    }
  });
});

describe('validateOcfBook on nested values that cannot become text', () => {
  const opaque = { toString: null, valueOf: null };

  /** Copies of a value, each with another nested member replaced. */
  function* damaged(value: unknown): Generator {
    if (typeof value !== 'object' || value === null) return;
    for (const [key, member] of Object.entries(value)) {
      if (key === 'object_type') continue;
      for (const wrong of [opaque, ...damaged(member)]) {
        yield Array.isArray(value)
          ? value.map((item: unknown, index) => (`${index}` === key ? wrong : item))
          : { ...value, [key]: wrong };
      }
    }
  }

  it('reports them and never throws', () => {
    const D = '2021-01-01';
    const ratio = { numerator: '1', denominator: '0' };
    const objects = [
      stockClass('b', { conversion_rights: [ratioRight('common', ratio)] }),
      vestingTerms('v', [condition('start', ON_START, ['next']), condition('next', monthsAfter('start'), [])]),
      option('o', {
        vesting_terms_id: 'v',
        termination_exercise_windows: [{ reason: 'VOLUNTARY_OTHER', period: 3, period_type: 'MONTHS' }],
      }),
      tx('CE_STAKEHOLDER_STATUS', 'left', {
        stakeholder_id: 'alice',
        new_status: 'TERMINATION_VOLUNTARY_OTHER',
        date: '2020-02-01',
      }),
      optionExercise('x', 'o', '100', ['s']),
      stock('s', { date: D, share_numbers_issued: [{ starting_share_number: '1', ending_share_number: '100' }] }),
      safe('c'),
      warrant('w'),
    ];
    for (const object of objects) {
      for (const wrong of damaged(object)) {
        const { violations } = validateOcfBook([
          ...definitions(),
          ...objects.map((other) => (other === object ? wrong : other)),
        ]);
        expect(violations.map(({ rule }) => rule)).toContain('schema_violation');
      }
    }
  });
});

describe('validateOcfBook findings', () => {
  it('reports one missing object once, with every record that names it', () => {
    const report = validateOcfBook([
      ...definitions(),
      stock('s', { stakeholder_id: 'ghost' }),
      stock('t', { stakeholder_id: 'ghost' }),
      stock('u', { stakeholder_id: 'plan' }),
      stockCancellation('x', 'gone', '1'),
      stockTransfer('y', 'gone', '100', ['v']),
      stock('v', { date: '2021-01-01' }),
      stockCancellation('z', 'iss-t', '1'),
    ]);
    expect(report.violations).toMatchObject([
      { rule: 'missing_stakeholder', subject: 'STAKEHOLDER:ghost', recordIds: ['iss-s', 'iss-t'] },
      {
        rule: 'missing_stakeholder',
        subject: 'STAKEHOLDER:plan',
        details: { hint: 'the id belongs to STOCK_PLAN:plan' },
      },
      { rule: 'missing_security', subject: 'SECURITY:gone', recordIds: ['x', 'y'], securityIds: ['gone'] },
      {
        rule: 'missing_security',
        subject: 'SECURITY:iss-t',
        details: { hint: 'it is an object id used as a security_id; TX_STOCK_ISSUANCE:iss-t is about t' },
      },
    ]);
  });

  it('names the root of a finding that follows from another', () => {
    const report = validateOcfBook([
      ...definitions(),
      stock('s'),
      stock('s', { id: 'iss-s-again', quantity: '70', custom_id: 'CS-2' }),
      stockCancellation('x', 's', '100'),
      stockCancellation('y', 's', '70', { date: '2022-01-01' }),
      option('o'),
      optionCancellation('v', 'o', '110'),
      optionCancellation('w', 'o', '60', { date: '2022-01-01' }),
      option('p', { custom_id: 'ES-2' }),
      optionCancellation('y2', 'p', '40'),
      optionCancellation('z', 'p', '70', { date: '2022-01-01' }),
    ]);
    const causes = Object.fromEntries(
      report.violations.map(({ rule, recordIds, causedBy }) => [`${rule} ${recordIds.join()}`, causedBy])
    );
    expect(causes).toEqual({
      'duplicate_security_id iss-s,iss-s-again': undefined,
      'two_terminal_events y': { rule: 'duplicate_security_id', subject: 'SECURITY:s' },
      'overdraw v': undefined,
      'two_terminal_events w': { rule: 'overdraw', subject: 'TX_EQUITY_COMPENSATION_CANCELLATION:v' },
      'partial_without_balance y2': undefined,
      // An error does not follow from a warning, which may be the truth.
      'overdraw z': undefined,
    });
  });

  it('keeps the source date and puts errors first', () => {
    const report = validateOcfBook([
      ...definitions(),
      stakeholder(''),
      stock('s', { stock_class_id: 'ghost', date: '2019-05-05' }),
    ]);
    expect(report.violations).toMatchObject([
      { rule: 'missing_stock_class', severity: 'error', date: '2019-05-05' },
      { rule: 'empty_identifier', severity: 'warning' },
      { rule: 'not_writable', severity: 'warning' },
    ]);
    expect(report.counts).toEqual({
      objects: 9,
      errors: 1,
      warnings: 2,
      acknowledged: 0,
      byRule: { missing_stock_class: 1, empty_identifier: 1, not_writable: 1 },
    });
  });
});

describe('validateOcfBook options', () => {
  it.each([Number.NaN, -1, Infinity, -Infinity, '90', null])('refuses a window of %p days', (days) => {
    const options = { splitAuthorizationWindowDays: days as number };
    expect(() => validateOcfBook([], options)).toThrow(OcpValidationError);
    expect(() => assertValidOcfBook([], options)).toThrow('options.splitAuthorizationWindowDays');
  });

  const partial = [
    stock('s'),
    stock('t', { date: '2021-01-01' }),
    stockCancellation('x', 's', '100'),
    stockTransfer('y', 'elsewhere', '1', ['t']),
  ];

  it('leaves out what a partial book cannot know', () => {
    expect(Object.keys(validateOcfBook(partial).counts.byRule).sort()).toEqual([
      'issuer_count',
      'missing_security',
      'missing_stakeholder',
      'missing_stock_class',
      'transfer_results',
    ]);
    expect(refs(validateOcfBook(partial, { scope: 'partial' }).violations)).toEqual([
      { rule: 'transfer_results', subject: 'TX_STOCK_TRANSFER:y' },
    ]);
    expect(validateOcfBook([issuer(), issuer({ id: 'other' })], { scope: 'partial' }).counts.byRule).toEqual({
      issuer_count: 1,
    });
  });

  it('fails a book with warnings only in strict mode', () => {
    const book = [...definitions(), stock('s', { comments: [''] })];
    expect(validateOcfBook(book)).toMatchObject({ ok: true, counts: { warnings: 1 } });
    expect(validateOcfBook(book, { strict: true })).toMatchObject({ ok: false, counts: { warnings: 1 } });
  });

  it('lets reviewed findings through, still reports them, and names entries that match nothing', () => {
    const book = [
      ...definitions(),
      option('o'),
      optionCancellation('x', 'o', '140'),
      option('p'),
      optionCancellation('y', 'p', '140', { stakeholder_id: undefined }),
    ];
    const acknowledged = (id: string) =>
      ({
        rule: 'overdraw',
        subject: `TX_EQUITY_COMPENSATION_CANCELLATION:${id}`,
        reason: 'The source never recorded an earlier grant',
      }) as const;

    const one = validateOcfBook(book, { acknowledged: [acknowledged('x'), acknowledged('z')] });
    expect(one.ok).toBe(false);
    expect(one.violations.map(({ acknowledged: reason }) => reason)).toEqual([
      'The source never recorded an earlier grant',
      undefined,
    ]);
    expect(one.counts).toMatchObject({ errors: 2, acknowledged: 1 });
    expect(one.unusedAcknowledgements).toEqual([acknowledged('z')]);

    expect(validateOcfBook(book, { acknowledged: [acknowledged('x'), acknowledged('y')] }).ok).toBe(true);
  });
});

describe('an acknowledgement', () => {
  /** Acknowledges the first finding of a rule by copying it from the report, and returns what is left. */
  const leftAfter = (rule: string, history: unknown[]): string[] => {
    const input = [...definitions(), ...history];
    const finding = validateOcfBook(input).violations.find((violation) => violation.rule === rule);
    if (finding === undefined) throw new Error(`No ${rule} was found`);
    const report = validateOcfBook(input, {
      strict: true,
      acknowledged: [{ rule: finding.rule, subject: finding.subject, reason: 'Reviewed' }],
    });
    expect(report.unusedAcknowledgements).toEqual([]);
    return report.violations.filter(({ acknowledged }) => acknowledged === undefined).map(({ subject }) => subject);
  };
  const vest = (...amounts: string[]) => ({ vestings: amounts.map((amount) => ({ date: '2021-01-01', amount })) });
  const issuance = 'TX_STOCK_ISSUANCE:iss-s';

  it('covers one field of a record', () => {
    const grant = option('s', {
      quantity: '100',
      exercise_price: { amount: '-1', currency: 'USD' },
      ...vest('1', '-1'),
    });
    expect(leftAfter('negative_quantity', [grant])).toEqual(['TX_EQUITY_COMPENSATION_ISSUANCE:iss-s/vestings[1]']);
    expect(leftAfter('schema_violation', [stock('s', { quantity: 5, extra: 1, share_price: undefined })])).toEqual([
      `${issuance}/extra`,
      `${issuance}/quantity`,
    ]);
    expect(leftAfter('empty_identifier', [stock('s', { stakeholder_id: '', id: '' })])).toEqual([
      'STAKEHOLDER:',
      'TX_STOCK_ISSUANCE:#1/stakeholder_id',
      'TX_STOCK_ISSUANCE:#1/id',
    ]);
  });

  it('covers one part of a schema with alternatives', () => {
    const trigger = (id: string, mechanism: unknown) => ({
      ...exerciseTrigger(id),
      conversion_right: { type: 'WARRANT_CONVERSION_RIGHT', conversion_mechanism: mechanism },
    });
    expect(
      leftAfter('schema_violation', [
        warrant('w', { exercise_triggers: [trigger('a', { type: 'FIXED' }), trigger('b', {}), exerciseTrigger('c')] }),
      ])
    ).toEqual(['TX_WARRANT_ISSUANCE:iss-w/exercise_triggers[1]']);
  });

  it('no longer covers a finding that grows', () => {
    const report = validateOcfBook([...definitions(), stock('s', vest('0', '0', '100', '0'))]);
    expect(refs(report.violations)).toEqual([{ rule: 'zero_vesting_amount', subject: `${issuance}/vestings[0-1,3]` }]);
  });

  it('covers one source of a consolidation', () => {
    const merge = tx('TX_STOCK_CONSOLIDATION', 'x', {
      security_ids: ['s', 't'],
      resulting_security_id: 'm',
      date: '2019-01-01',
    });
    const history = [stock('s'), stock('t'), merge, stock('m', { date: '2019-01-01', quantity: '200' })];
    expect(leftAfter('event_before_issuance', history)).toEqual(['TX_STOCK_CONSOLIDATION:x/t']);
  });

  it('covers one of several copies', () => {
    expect(leftAfter('schema_violation', [stock('s', { quantity: 5 }), stock('s', { quantity: 6 })])).toEqual([
      `${issuance}/quantity#2`,
      issuance,
    ]);
  });

  it('covers one finding even when the data has a name like that of a copy', () => {
    const subjects = (input: unknown) =>
      validateOcfBook(input as OcfBookInput)
        .violations.filter(({ rule }) => rule === 'unreadable_object')
        .map(({ subject }) => subject);
    expect(subjects({ issuer: issuer(), transactions: [1, 2, 3], 'ENTRY#2': [] })).toEqual([
      'ENTRY#2',
      'ENTRY',
      'ENTRY#3',
      'ENTRY#4',
    ]);

    // Here the numbered name comes first.
    const conditions = ['a', 'a', 'a#2', 'a#2'].map((id) =>
      condition(id, ON_EVENT, [], { quantity: '-1', portion: undefined })
    );
    const terms = (id: string) => vestingTerms(id, conditions);
    const report = validateOcfBook([
      ...definitions(),
      terms('v'),
      terms('v/a'),
      stock('s', { id: '#1', quantity: '-1' }),
      stock('t', { id: undefined, quantity: '-1' }),
    ]);
    const names = report.violations.map(({ rule, subject }) => `${rule} ${subject}`);
    expect(new Set(names).size).toBe(names.length);
  });
});

describe('assertValidOcfBook', () => {
  it('returns the report of a book that is ok', () => {
    expect(assertValidOcfBook([...definitions(), stock('s', { comments: [''] })])).toMatchObject({
      ok: true,
      counts: { warnings: 1 },
    });
  });

  it('throws a validation error that carries the report', () => {
    const book = [...definitions(), stock('s'), stockCancellation('x', 's', '101')];
    let thrown: unknown;
    try {
      assertValidOcfBook(book);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(OcpValidationError);
    expect(thrown).toBeInstanceOf(OcpBookValidationError);
    const error = thrown as OcpBookValidationError;
    expect(error).toMatchObject({ code: 'INVALID_FORMAT', classification: 'invalid_ocf_book', fieldPath: 'ocfBook' });
    expect(error.message).toContain('[overdraw] TX_STOCK_CANCELLATION:x takes 101, but only 100 remain of s');
    expect(error.report).toEqual(validateOcfBook(book));
    expect(error.context).toMatchObject({ errors: 1, rules: ['overdraw'] });
  });
});

describe('the order of the input', () => {
  const D = '2021-01-01';

  it('does not change what a finding is named after', () => {
    const history = [
      option('o'),
      option('p'),
      optionExercise('x', 'o', '100', ['s']),
      optionExercise('y', 'p', '100', ['s']),
      stock('s', { date: D, quantity: '201' }),
      // Two records of one event, two copies of one object, and entries without a name.
      stockCancellation('c', 's', '1'),
      stockCancellation('d', 's', '1'),
      stakeholder('carol'),
      stakeholder('carol', { name: { legal_name: 'Another' } }),
      stakeholder('', { id: undefined, name: { legal_name: 'One' } }),
      stakeholder('', { id: undefined, name: { legal_name: 'Two', wrong: true } }),
    ];
    const input = [...definitions(), ...history, null, { object_type: 'TX_STOCK_GIFT' }];
    const named = (book: unknown[]) =>
      validateOcfBook(book).violations.map(({ rule, subject }) => `${rule} ${subject}`);
    const names = named(input);
    expect(names).toEqual(
      expect.arrayContaining([
        'exercise_output_exceeds TX_EQUITY_COMPENSATION_EXERCISE:x',
        'probable_duplicate_record TX_STOCK_CANCELLATION:c',
        'schema_violation STAKEHOLDER:#2/name.wrong',
        'unreadable_object ENTRY',
        'unreadable_object ENTRY#2',
      ])
    );
    expect(named([...input].reverse())).toEqual(names);
  });

  it('tells two consolidations of one day apart, but not one that is recorded twice', () => {
    const lots = ['a', 'b', 'c', 'd'].map((id) => stock(id));
    const join = (id: string, from: string[], to: string) =>
      tx('TX_STOCK_CONSOLIDATION', id, { security_ids: from, resulting_security_id: to });
    const merged = ['m', 'n'].map((id) => stock(id, { date: D, quantity: '200' }));
    expect(findings([...lots, join('x', ['a', 'b'], 'm'), join('y', ['c', 'd'], 'n'), ...merged])).toEqual([]);
    expect(findings([...lots, join('x', ['a', 'b'], 'm'), join('y', ['b', 'a'], 'm'), ...merged])).toContain(
      'probable_duplicate_record?'
    );
  });
});

it('does not hold a passed expiration against part of a book, which may lack its source', () => {
  const late = [option('b', { date: '2022-01-01', expiration_date: '2021-06-01' })];
  expect(findings(late, { scope: 'partial' })).toEqual([]);
  expect(findings(late)).toEqual(['expiration_before_issuance?']);
});
