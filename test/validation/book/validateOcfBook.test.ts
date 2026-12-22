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
import {
  definitions,
  issuer,
  option,
  optionCancellation,
  optionExercise,
  stakeholder,
  stock,
  stockCancellation,
  stockClass,
  stockTransfer,
} from './bookFixtures';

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
    ['an unknown type', { object_type: 'TX_STOCK_GIFT', id: 'x' }],
    ['a type from the prototype', { object_type: 'toString', id: 'x' }],
  ];

  it.each(unreadable)('reports %s and checks the rest', (_name, entry) => {
    const report = validateOcfBook([entry, ...definitions(), stock('s'), stockCancellation('x', 's', '101')]);
    expect(refs(report.violations)).toEqual([
      { rule: 'unreadable_object', subject: '#0' },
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

  it('reports malformed fields once and derives nothing from them', () => {
    const report = validateOcfBook([
      ...definitions(),
      stock('s', { quantity: 'many' }),
      stockTransfer('x', 's', '50', ['t']),
      stock('t', { quantity: 50, date: '2021-02-30', stakeholder_id: 'bob' }),
      option('o'),
      optionExercise('y', 'o', '1e3', ['u']),
      stock('u', { quantity: '', date: 'soon', stock_legend_ids: 'legend', vestings: [null, 7] }),
    ]);
    expect(refs(report.violations)).toEqual([
      { rule: 'schema_violation', subject: 'TX_STOCK_ISSUANCE:iss-s' },
      { rule: 'schema_violation', subject: 'TX_STOCK_ISSUANCE:iss-t' },
      { rule: 'schema_violation', subject: 'TX_EQUITY_COMPENSATION_EXERCISE:y' },
      { rule: 'schema_violation', subject: 'TX_STOCK_ISSUANCE:iss-u' },
    ]);
    const { issues } = report.violations[1]?.details as { issues: Array<{ path: string }> };
    expect(issues.map(({ path }) => path)).toEqual(expect.arrayContaining(['quantity', 'date']));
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
      stock('s', { id: 'again', quantity: '70', custom_id: 'CS-2' }),
      stockCancellation('x', 's', '100'),
      stockCancellation('y', 's', '70', { date: '2022-01-01' }),
      option('o'),
      optionCancellation('v', 'o', '40'),
      optionCancellation('w', 'o', '60', { date: '2022-01-01' }),
    ]);
    const causes = Object.fromEntries(report.violations.map(({ rule, causedBy }) => [rule, causedBy]));
    expect(causes).toEqual({
      duplicate_security_id: undefined,
      two_terminal_events: { rule: 'duplicate_security_id', subject: 'SECURITY:s' },
      partial_without_balance: undefined,
      used_after_partial: { rule: 'partial_without_balance', subject: 'TX_EQUITY_COMPENSATION_CANCELLATION:v' },
    });
  });

  it('keeps the source date and puts errors first', () => {
    const report = validateOcfBook([
      ...definitions(),
      stakeholder(''),
      stock('s'),
      stockCancellation('x', 's', '100', { date: '2019-05-05' }),
    ]);
    expect(report.violations).toMatchObject([
      { rule: 'event_before_issuance', severity: 'error', date: '2019-05-05' },
      { rule: 'empty_identifier', severity: 'warning' },
    ]);
    expect(report.counts).toEqual({
      objects: 10,
      errors: 1,
      warnings: 1,
      acknowledged: 0,
      byRule: { event_before_issuance: 1, empty_identifier: 1 },
    });
  });
});

describe('validateOcfBook options', () => {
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
    const book = [...definitions(), stakeholder('')];
    expect(validateOcfBook(book)).toMatchObject({ ok: true, counts: { warnings: 1 } });
    expect(validateOcfBook(book, { strict: true })).toMatchObject({ ok: false, counts: { warnings: 1 } });
  });

  it('lets reviewed findings through, still reports them, and names entries that match nothing', () => {
    const book = [
      ...definitions(),
      option('o'),
      optionCancellation('x', 'o', '40'),
      option('p'),
      optionCancellation('y', 'p', '40', { stakeholder_id: undefined }),
    ];
    const acknowledged = (id: string) =>
      ({
        rule: 'partial_without_balance',
        subject: `TX_EQUITY_COMPENSATION_CANCELLATION:${id}`,
        reason: 'The source never recorded the balance',
      }) as const;

    const one = validateOcfBook(book, { acknowledged: [acknowledged('x'), acknowledged('z')] });
    expect(one.ok).toBe(false);
    expect(one.violations.map(({ acknowledged: reason }) => reason)).toEqual([
      'The source never recorded the balance',
      undefined,
    ]);
    expect(one.counts).toMatchObject({ errors: 2, acknowledged: 1 });
    expect(one.unusedAcknowledgements).toEqual([acknowledged('z')]);

    expect(validateOcfBook(book, { acknowledged: [acknowledged('x'), acknowledged('y')] }).ok).toBe(true);
  });
});

describe('assertValidOcfBook', () => {
  it('returns the report of a book that is ok', () => {
    expect(assertValidOcfBook([...definitions(), stakeholder('')])).toMatchObject({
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
