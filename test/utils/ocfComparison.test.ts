/** Tests for OCF comparison utilities */

import {
  DEFAULT_INTERNAL_FIELDS,
  SCHEMA_DEFAULT_EQUIVALENCE_RULES,
  diffOcfObjects,
  isSchemaDefaultEquivalent,
  isSchemaDefaultEquivalentWithContext,
  ocfCompare,
  ocfDeepEqual,
} from '../../src/utils/ocfComparison';

/** Realistic 1:1 RATIO_CONVERSION right, modeled on production data. */
const ONE_TO_ONE_RIGHT = {
  type: 'STOCK_CLASS_CONVERSION_RIGHT',
  conversion_mechanism: {
    type: 'RATIO_CONVERSION',
    ratio: { numerator: '1', denominator: '1' },
    rounding_type: 'NORMAL',
    conversion_price: { amount: '1.00', currency: 'USD' },
  },
} as const;

/** Production-like preferred stock class fixture (portals 683d572d / 71fefa84 drift). */
const REALISTIC_PREFERRED_STOCK_CLASS_WITH_RIGHT = {
  object_type: 'STOCK_CLASS',
  id: 'stock-class_7a420f2c8697',
  name: 'Series Seed Preferred Stock',
  class_type: 'PREFERRED',
  default_id_prefix: 'SS-',
  current_shares_authorized: '10000000',
  board_approval_date: '2024-08-14',
  conversion_rights: [
    {
      type: 'STOCK_CLASS_CONVERSION_RIGHT',
      conversion_mechanism: {
        type: 'RATIO_CONVERSION',
        ratio: { numerator: '1', denominator: '1' },
        rounding_type: 'NORMAL',
        conversion_price: { amount: '1.00', currency: 'USD' },
      },
      converts_to_stock_class_id: 'stock-class_8b1719257017',
    },
  ],
};

describe('ocfDeepEqual', () => {
  test('returns true for identical objects', () => {
    const obj = { id: 'test-1', name: 'Test', quantity: '100' };
    expect(ocfDeepEqual(obj, { ...obj })).toBe(true);
  });

  test('returns true for numeric strings with different precision', () => {
    expect(ocfDeepEqual({ quantity: '100' }, { quantity: '100.0000000000' })).toBe(true);
    expect(ocfDeepEqual({ quantity: '100.5' }, { quantity: '100.5' })).toBe(true);
  });

  test('returns true when comparing undefined to empty array', () => {
    expect(ocfDeepEqual({ items: undefined }, { items: [] })).toBe(true);
    expect(ocfDeepEqual({ items: [] }, { items: undefined })).toBe(true);
  });

  test('returns true when comparing undefined to empty object', () => {
    expect(ocfDeepEqual({ data: undefined }, { data: {} })).toBe(true);
  });

  test.each([
    ['name', 'Test', '  Test  '],
    ['id', '007', '7'],
    ['security_id', '1', '1.0'],
    ['custom_id', '1e3', '1000'],
    ['custom_id', '0x10', '16'],
    ['custom_id', '123456789012345678901', '123456789012345678902'],
    ['comments', ['1.10'], ['1.1']],
    ['stock_class_ids', ['01'], ['1']],
    ['consideration_text', '2024-01-15', '2024-01-15T00:00:00Z'],
  ])('compares the text field %s exactly: %j is not %j', (field, a, b) => {
    expect(ocfDeepEqual({ [field]: a }, { [field]: a })).toBe(true);
    expect(ocfDeepEqual({ [field]: a }, { [field]: b })).toBe(false);
    expect(diffOcfObjects({ [field]: a }, { [field]: b })).toHaveLength(1);
  });

  test.each([
    ['9007199254740993', '9007199254740992'],
    // More digits than the ledger stores
    [`1${'0'.repeat(28)}`, `1${'0'.repeat(27)}1`],
    ['10000000000.0000000001', '10000000000.0000000002'],
    ['1000', '1e3'],
    ['16', '0x10'],
    ['7', ' 7'],
  ])('keeps Numerics apart that differ past float precision or are not OCF decimals: %s and %s', (a, b) => {
    expect(ocfDeepEqual({ quantity: a }, { quantity: b })).toBe(false);
    expect(diffOcfObjects({ quantity: a }, { quantity: b })).toHaveLength(1);
  });

  test.each([
    ['+1.50', '1.5'],
    ['0001', '1'],
    ['-0.0', '0'],
    ['.2', '0.2000000000'],
  ])('compares decimal spellings of one value as equal: %s and %s', (a, b) => {
    expect(ocfDeepEqual({ rate: a }, { rate: b })).toBe(true);
    expect(diffOcfObjects({ rate: a }, { rate: b })).toEqual([]);
  });

  test('compares a JS number at the scale the ledger stores', () => {
    expect(ocfDeepEqual({ amount: 0.1 + 0.2 }, { amount: '0.3' })).toBe(true);
    expect(ocfDeepEqual({ amount: 1e21 }, { amount: '1000000000000000000000' })).toBe(true);
    expect(ocfDeepEqual({ amount: 0.1 + 0.2 }, { amount: 0.3 })).toBe(true);
    expect(ocfDeepEqual({ amount: 0.3 }, { amount: '0.30000001' })).toBe(false);
  });

  test('compares vestings as a set of dated rows', () => {
    const rows = [
      { date: '2024-02-01', amount: '5' },
      { date: '2024-03-01', amount: '7' },
      { date: '2024-04-01', amount: '0' },
    ];
    const same = [{ date: '2024-03-01T00:00:00Z', amount: 7 }, { date: '2024-04-01', amount: '0.0' }, rows[0]];
    expect(ocfDeepEqual({ vestings: rows }, { vestings: same })).toBe(true);
    expect(diffOcfObjects({ vestings: same }, { vestings: rows })).toEqual([]);
    expect(ocfDeepEqual({ vestings: [{ date: '2024-04-01', amount: '0' }] }, {})).toBe(false);

    for (const other of [
      [rows[0], rows[1]],
      [rows[0], rows[0], rows[1]],
      [rows[0], rows[2], { date: '2025-03-01', amount: '7' }],
      [rows[0], rows[2], { date: '2024-03-01', amount: '7.0000000001' }],
      undefined,
    ]) {
      expect(ocfDeepEqual({ vestings: rows }, { vestings: other }, { ignoredFields: DEFAULT_INTERNAL_FIELDS })).toBe(
        false
      );
    }
  });

  test('takes a property set to undefined in a vestings row as absent, as the writer does', () => {
    const row = { date: '2024-02-01', amount: '5' };
    expect(ocfDeepEqual({ vestings: [{ ...row, note: undefined }] }, { vestings: [row] })).toBe(true);
    expect(ocfDeepEqual({ vestings: [{ ...row, note: 'x' }] }, { vestings: [row] })).toBe(false);
  });

  test('does not let an ignored field of a row hide that two vestings arrays are the same', () => {
    const stored = [
      { date: '2024-02-01', amount: '5' },
      { date: '2024-03-01', amount: '7' },
    ];
    const source = [
      { _id: 'row-2', date: '2024-03-01', amount: '7' },
      { _id: 'row-1', date: '2024-02-01', amount: '5' },
    ];
    const options = { ignoredFields: DEFAULT_INTERNAL_FIELDS };
    expect(DEFAULT_INTERNAL_FIELDS).toContain('_id');
    expect(ocfDeepEqual({ vestings: source }, { vestings: stored }, options)).toBe(true);
    expect(ocfDeepEqual({ vestings: source }, { vestings: stored }, { deprecatedFields: ['_id'] })).toBe(true);
    expect(ocfDeepEqual({ vestings: source }, { vestings: stored })).toBe(false);
    expect(ocfDeepEqual({ vestings: source }, { vestings: stored.slice(1) }, options)).toBe(false);
  });

  test('returns false for different values', () => {
    expect(ocfDeepEqual({ quantity: '100' }, { quantity: '200' })).toBe(false);
  });

  test('returns true for number vs equivalent numeric string (DB JSONB vs DAML readback)', () => {
    // DB JSONB stores numbers as JS numbers, DAML readback returns strings
    expect(ocfDeepEqual({ value: 100 }, { value: '100' })).toBe(true);
    expect(ocfDeepEqual({ value: '100' }, { value: 100 })).toBe(true);
    expect(ocfDeepEqual({ value: 22500 }, { value: '22500' })).toBe(true);
    expect(ocfDeepEqual({ value: 35000 }, { value: '35000' })).toBe(true);
    expect(ocfDeepEqual({ value: 100.5 }, { value: '100.5' })).toBe(true);
  });

  test('returns false for number vs non-equivalent string', () => {
    expect(ocfDeepEqual({ value: 100 }, { value: 'abc' })).toBe(false);
    expect(ocfDeepEqual({ value: 100 }, { value: '200' })).toBe(false);
  });

  test('handles nested number vs string comparison', () => {
    // Simulates purchase_price.amount stored as number in DB vs string from Canton
    const dbData = {
      purchase_price: { amount: 22500, currency: 'USD' },
      exercise_triggers: [
        {
          conversion_right: {
            conversion_mechanism: { converts_to_quantity: 22500 },
          },
        },
      ],
    };
    const cantonData = {
      purchase_price: { amount: '22500', currency: 'USD' },
      exercise_triggers: [
        {
          conversion_right: {
            conversion_mechanism: { converts_to_quantity: '22500' },
          },
        },
      ],
    };
    expect(ocfDeepEqual(dbData, cantonData)).toBe(true);
  });

  test('handles nested objects correctly', () => {
    const a = { issuer: { id: 'test', name: { legal_name: 'Test Corp' } } };
    const b = { issuer: { id: 'test', name: { legal_name: 'Test Corp' } } };
    expect(ocfDeepEqual(a, b)).toBe(true);
  });

  test('takes a share number range of 0 to 0 as a value, which only normalizeOcfData leaves out', () => {
    expect(
      ocfDeepEqual(
        { share_numbers: [{ starting_share_number: 0, ending_share_number: 0 }] },
        { share_numbers: undefined }
      )
    ).toBe(false);
  });

  test('treats omitted remainder and false as equivalent', () => {
    expect(
      ocfDeepEqual(
        { portion: { numerator: '1', denominator: '4' } },
        { portion: { numerator: '1', denominator: '4', remainder: false } }
      )
    ).toBe(true);
    expect(
      ocfDeepEqual(
        { portion: { numerator: '1', denominator: '4', remainder: false } },
        { portion: { numerator: '1', denominator: '4' } }
      )
    ).toBe(true);
  });

  test('remainder: true is NOT equivalent to omitted or false', () => {
    // remainder: true should NOT match omitted remainder
    expect(ocfDeepEqual({ portion: { remainder: true } }, { portion: {} })).toBe(false);
    // remainder: true should NOT match remainder: false
    expect(ocfDeepEqual({ portion: { remainder: true } }, { portion: { remainder: false } })).toBe(false);
  });
});

describe('date normalization', () => {
  test('returns true for date-only vs ISO timestamp with same date', () => {
    expect(ocfDeepEqual({ date: '2024-01-15' }, { date: '2024-01-15T00:00:00.000Z' })).toBe(true);
  });

  test('returns true for ISO timestamp vs date-only with same date', () => {
    expect(ocfDeepEqual({ date: '2024-01-15T12:30:00Z' }, { date: '2024-01-15' })).toBe(true);
  });

  test('returns true for two identical date-only strings', () => {
    expect(ocfDeepEqual({ date: '2024-01-15' }, { date: '2024-01-15' })).toBe(true);
  });

  test('returns true for two ISO timestamps with same date', () => {
    expect(ocfDeepEqual({ date: '2024-01-15T00:00:00.000Z' }, { date: '2024-01-15T12:30:00Z' })).toBe(true);
  });

  test('returns false for different dates', () => {
    expect(ocfDeepEqual({ date: '2024-01-15' }, { date: '2024-01-16' })).toBe(false);
  });

  test('handles nested date fields in transaction-like objects', () => {
    const dbData = {
      id: 'tx-1',
      date: '2024-08-14T00:00:00.000Z',
      security_id: 'sec-1',
    };
    const cantonData = {
      id: 'tx-1',
      date: '2024-08-14',
      security_id: 'sec-1',
    };
    expect(ocfDeepEqual(dbData, cantonData)).toBe(true);
  });

  test('handles date in array elements', () => {
    const a = { items: [{ date: '2024-01-15T00:00:00.000Z' }] };
    const b = { items: [{ date: '2024-01-15' }] };
    expect(ocfDeepEqual(a, b)).toBe(true);
  });

  test('does not treat non-date strings as dates', () => {
    expect(ocfDeepEqual({ val: 'hello' }, { val: 'hello' })).toBe(true);
    expect(ocfDeepEqual({ val: 'hello' }, { val: 'world' })).toBe(false);
  });

  test('does not match date-prefixed IDs as dates', () => {
    // Strings starting with YYYY-MM-DD but without valid time suffix
    // must NOT be normalized as dates (could be IDs, codes, etc.)
    expect(ocfDeepEqual({ id: '2024-01-15TICKET' }, { id: '2024-01-15TICKET' })).toBe(true);
    expect(ocfDeepEqual({ id: '2024-01-15TICKET' }, { id: '2024-01-15' })).toBe(false);
    expect(ocfDeepEqual({ id: '2024-01-15Tabc' }, { id: '2024-01-15' })).toBe(false);
  });

  test('handles date with timezone offset', () => {
    expect(ocfDeepEqual({ date: '2024-01-15' }, { date: '2024-01-15T12:00:00+05:00' })).toBe(true);
  });

  test('keeps lexical date-prefix semantics when an offset crosses a UTC day', () => {
    expect(ocfDeepEqual({ date: '2024-01-15' }, { date: '2024-01-15T23:30:00-05:00' })).toBe(true);
    expect(ocfDeepEqual({ date: '2024-01-15' }, { date: '2024-01-15T00:30:00+14:00' })).toBe(true);
  });

  test.each([
    '2024-02-30T00:00:00Z',
    '2024-01-15T12:30:00',
    '2024-01-15T24:00:00Z',
    '2024-01-15T12:30:00+24:00',
    '2024-01-15T12:30:00Zjunk',
  ])('does not normalize invalid date-time %s', (invalidDateTime) => {
    expect(ocfDeepEqual({ date: '2024-01-15' }, { date: invalidDateTime })).toBe(false);
  });

  test('does not normalize impossible date-only values', () => {
    expect(ocfDeepEqual({ date: '2024-02-30' }, { date: '2024-02-30T00:00:00Z' })).toBe(false);
    expect(ocfDeepEqual({ date: '2023-02-29' }, { date: '2023-02-29T00:00:00Z' })).toBe(false);
  });
});

describe('ocfCompare', () => {
  test('reports no differences for number vs equivalent string', () => {
    const result = ocfCompare({ amount: 22500 }, { amount: '22500' });
    expect(result.equal).toBe(true);
    expect(result.differences).toHaveLength(0);
  });

  test('reports differences for actually different values', () => {
    const result = ocfCompare({ amount: '100' }, { amount: '200' });
    expect(result.equal).toBe(false);
    expect(result.differences.length).toBeGreaterThan(0);
  });

  test('reports no differences for date format variations', () => {
    const result = ocfCompare({ date: '2024-08-14T00:00:00.000Z' }, { date: '2024-08-14' });
    expect(result.equal).toBe(true);
    expect(result.differences).toHaveLength(0);
  });

  test('reports differences for different dates', () => {
    const result = ocfCompare({ date: '2024-08-14' }, { date: '2024-08-15' });
    expect(result.equal).toBe(false);
    expect(result.differences.length).toBeGreaterThan(0);
  });
});

describe('diffOcfObjects', () => {
  test('returns no diffs for number vs equivalent string', () => {
    const diffs = diffOcfObjects({ amount: 22500 }, { amount: '22500' });
    expect(diffs).toHaveLength(0);
  });

  test('returns diffs for number vs non-equivalent string', () => {
    const diffs = diffOcfObjects({ value: 100 }, { value: 'abc' });
    expect(diffs.length).toBeGreaterThan(0);
  });

  test('handles nested number/string equivalence', () => {
    const a = { purchase_price: { amount: 22500, currency: 'USD' } };
    const b = { purchase_price: { amount: '22500', currency: 'USD' } };
    const diffs = diffOcfObjects(a, b);
    expect(diffs).toHaveLength(0);
  });

  test('treats omitted remainder and false as no diff', () => {
    const a = { vesting_conditions: [{ portion: { numerator: '1', denominator: '4' } }] };
    const b = { vesting_conditions: [{ portion: { numerator: '1', denominator: '4', remainder: false } }] };
    const diffs = diffOcfObjects(a, b);
    expect(diffs).toHaveLength(0);
  });

  test('1:1 right vs absent conversion_rights: opt-in required (default reports drift)', () => {
    const dbSide = { stockClasses: [REALISTIC_PREFERRED_STOCK_CLASS_WITH_RIGHT] };
    const cantonSide = {
      stockClasses: [{ ...REALISTIC_PREFERRED_STOCK_CLASS_WITH_RIGHT, conversion_rights: undefined }],
    };
    expect(diffOcfObjects(dbSide, cantonSide)).toHaveLength(1);
    expect(diffOcfObjects(dbSide, cantonSide, '', { allowSchemaDefaultEquivalence: true })).toHaveLength(0);
  });

  test('returns no diffs for date format variations', () => {
    const diffs = diffOcfObjects({ date: '2024-08-14T00:00:00.000Z' }, { date: '2024-08-14' });
    expect(diffs).toHaveLength(0);
  });
});

describe('schema-default equivalence rules', () => {
  describe('rule table shape', () => {
    test('keeps the portion.remainder rule and adds the conversion-rights rule', () => {
      const ids = SCHEMA_DEFAULT_EQUIVALENCE_RULES.map((rule) => rule.id);
      expect(ids).toContain('portion-remainder-false-default');
      expect(ids).toContain('conversion-rights-single-1to1-ratio');
      expect(new Set(ids).size).toBe(ids.length); // ids unique
      for (const rule of SCHEMA_DEFAULT_EQUIVALENCE_RULES) {
        expect(typeof rule.id).toBe('string');
        expect(rule.id.length).toBeGreaterThan(0);
        expect(typeof rule.description).toBe('string');
        expect(rule.description.length).toBeGreaterThan(0);
        expect(['exact', 'suffix']).toContain(rule.match.kind);
        expect(typeof rule.match.path).toBe('string');
        expect(typeof rule.isEquivalent).toBe('function');
      }
    });
  });

  describe('isSchemaDefaultEquivalent predicate', () => {
    test('portion.remainder: false vs undefined-like equivalent, side-agnostic', () => {
      expect(isSchemaDefaultEquivalent('portion.remainder', false, undefined)).toBe(true);
      expect(isSchemaDefaultEquivalent('portion.remainder', undefined, false)).toBe(true);
      expect(isSchemaDefaultEquivalent('nested.portion.remainder', false, null)).toBe(true);
    });

    test('portion.remainder: true vs false NOT equivalent', () => {
      expect(isSchemaDefaultEquivalent('portion.remainder', true, false)).toBe(false);
    });

    test('non-matching path never fires a rule', () => {
      expect(isSchemaDefaultEquivalent('notportion.remainder', false, undefined)).toBe(false);
      expect(isSchemaDefaultEquivalent('portion.remainderx', false, undefined)).toBe(false);
      expect(isSchemaDefaultEquivalent('conversion_rights_x', ONE_TO_ONE_RIGHT, undefined)).toBe(false);
    });
  });

  describe('conversion_rights rule (1:1 RATIO_CONVERSION vs absent)', () => {
    test('direct predicate: opt-in required by default; equivalence with allowSchemaDefaultEquivalence (both directions)', () => {
      expect(isSchemaDefaultEquivalent('conversion_rights', [ONE_TO_ONE_RIGHT], undefined)).toBe(false);
      expect(
        isSchemaDefaultEquivalentWithContext('conversion_rights', [ONE_TO_ONE_RIGHT], undefined, {
          allowSchemaDefaultEquivalence: true,
        })
      ).toBe(true);
      expect(
        isSchemaDefaultEquivalentWithContext('conversion_rights', undefined, [ONE_TO_ONE_RIGHT], {
          allowSchemaDefaultEquivalence: true,
        })
      ).toBe(true);
      expect(
        isSchemaDefaultEquivalentWithContext('conversion_rights', [ONE_TO_ONE_RIGHT], [], {
          allowSchemaDefaultEquivalence: true,
        })
      ).toBe(true);
      expect(
        isSchemaDefaultEquivalentWithContext('conversion_rights', [], [ONE_TO_ONE_RIGHT], {
          allowSchemaDefaultEquivalence: true,
        })
      ).toBe(true);
      expect(
        isSchemaDefaultEquivalentWithContext('a.conversion_rights', [ONE_TO_ONE_RIGHT], null, {
          allowSchemaDefaultEquivalence: true,
        })
      ).toBe(true);
      expect(
        isSchemaDefaultEquivalentWithContext('x.y.conversion_rights', null, [ONE_TO_ONE_RIGHT], {
          allowSchemaDefaultEquivalence: true,
        })
      ).toBe(true);
    });

    test('rejects 2:1 ratio vs empty (non-1:1; exercised under opt-in)', () => {
      const twoToOne = {
        type: 'STOCK_CLASS_CONVERSION_RIGHT',
        conversion_mechanism: {
          type: 'RATIO_CONVERSION',
          ratio: { numerator: '2', denominator: '1' },
          rounding_type: 'NORMAL',
          conversion_price: { amount: '1.00', currency: 'USD' },
        },
      };
      expect(isSchemaDefaultEquivalent('conversion_rights', [twoToOne], [])).toBe(false);
      expect(isSchemaDefaultEquivalent('conversion_rights', [], [twoToOne])).toBe(false);
      // Opted-in: rejection must come from the rule's own ratio predicate, not the gate.
      expect(
        isSchemaDefaultEquivalentWithContext('conversion_rights', [twoToOne], [], {
          allowSchemaDefaultEquivalence: true,
        })
      ).toBe(false);
      expect(
        isSchemaDefaultEquivalentWithContext('conversion_rights', [], [twoToOne], {
          allowSchemaDefaultEquivalence: true,
        })
      ).toBe(false);
    });

    test('rejects converts_to_future_round: true (changes semantics; exercised under opt-in)', () => {
      const futureRoundRight = {
        type: 'STOCK_CLASS_CONVERSION_RIGHT',
        conversion_mechanism: {
          type: 'RATIO_CONVERSION',
          ratio: { numerator: '1', denominator: '1' },
          rounding_type: 'NORMAL',
          conversion_price: { amount: '1.00', currency: 'USD' },
        },
        converts_to_future_round: true,
      };
      expect(isSchemaDefaultEquivalent('conversion_rights', [futureRoundRight], [])).toBe(false);
      expect(isSchemaDefaultEquivalent('conversion_rights', [], [futureRoundRight])).toBe(false);
      expect(
        isSchemaDefaultEquivalentWithContext('conversion_rights', [futureRoundRight], [], {
          allowSchemaDefaultEquivalence: true,
        })
      ).toBe(false);
      expect(
        isSchemaDefaultEquivalentWithContext('conversion_rights', [], [futureRoundRight], {
          allowSchemaDefaultEquivalence: true,
        })
      ).toBe(false);
    });

    test('rejects two rights on one side (opt-in)', () => {
      expect(isSchemaDefaultEquivalent('conversion_rights', [ONE_TO_ONE_RIGHT, ONE_TO_ONE_RIGHT], [])).toBe(false);
      expect(isSchemaDefaultEquivalent('conversion_rights', [], [ONE_TO_ONE_RIGHT, ONE_TO_ONE_RIGHT])).toBe(false);
      expect(
        isSchemaDefaultEquivalentWithContext('conversion_rights', [ONE_TO_ONE_RIGHT, ONE_TO_ONE_RIGHT], [], {
          allowSchemaDefaultEquivalence: true,
        })
      ).toBe(false);
    });

    test('accepts an omitted type but not a wrong one; numeric ratio components are schema-invalid', () => {
      // OCF makes `type` an optional const, and the ratio mechanism belongs to stock-class rights only.
      const untyped = {
        conversion_mechanism: {
          type: 'RATIO_CONVERSION',
          ratio: { numerator: '1', denominator: '1' },
          rounding_type: 'NORMAL',
          conversion_price: { amount: '1.00', currency: 'USD' },
        },
      };
      expect(isSchemaDefaultEquivalent('conversion_rights', [untyped], undefined)).toBe(false);
      expect(
        isSchemaDefaultEquivalentWithContext('conversion_rights', [untyped], undefined, {
          allowSchemaDefaultEquivalence: true,
        })
      ).toBe(true);
      expect(
        isSchemaDefaultEquivalentWithContext('conversion_rights', undefined, [untyped], {
          allowSchemaDefaultEquivalence: true,
        })
      ).toBe(true);
      // Wrong discriminator value also drifts.
      const wrongType = { ...untyped, type: 'WARRANT_CONVERSION_RIGHT' };
      expect(
        isSchemaDefaultEquivalentWithContext('conversion_rights', [wrongType], [], {
          allowSchemaDefaultEquivalence: true,
        })
      ).toBe(false);
      // Numeric ratio components are not canonical OCF Numeric (string-only contract):
      // they must surface as drift even under opt-in (see Copilot review).
      const numericRatio = {
        conversion_mechanism: {
          type: 'RATIO_CONVERSION',
          ratio: { numerator: 1, denominator: 1.0 },
          rounding_type: 'NORMAL',
          conversion_price: { amount: '1.00', currency: 'USD' },
        },
      };
      expect(
        isSchemaDefaultEquivalentWithContext('conversion_rights', [numericRatio], [], {
          allowSchemaDefaultEquivalence: true,
        })
      ).toBe(false);
      expect(
        isSchemaDefaultEquivalentWithContext('conversion_rights', [], [numericRatio], {
          allowSchemaDefaultEquivalence: true,
        })
      ).toBe(false);
    });

    test('non-RATIO_CONVERSION mechanisms are not schema-default (opt-in)', () => {
      const fixedConversion = {
        type: 'STOCK_CLASS_CONVERSION_RIGHT',
        conversion_mechanism: {
          type: 'FIXED_RATE_CONVERSION',
          conversion_price: { amount: '1.00', currency: 'USD' },
        },
      };
      expect(isSchemaDefaultEquivalent('conversion_rights', [fixedConversion], [])).toBe(false);
      expect(
        isSchemaDefaultEquivalentWithContext('conversion_rights', [fixedConversion], [], {
          allowSchemaDefaultEquivalence: true,
        })
      ).toBe(false);
    });

    test('rejects non-NORMAL rounding_type (changes fractional-share semantics; opt-in)', () => {
      for (const rounding of ['CEILING', 'FLOOR']) {
        const roundedRight = {
          type: 'STOCK_CLASS_CONVERSION_RIGHT',
          conversion_mechanism: {
            type: 'RATIO_CONVERSION',
            ratio: { numerator: '1', denominator: '1' },
            rounding_type: rounding,
            conversion_price: { amount: '1.00', currency: 'USD' },
          },
        };
        expect(isSchemaDefaultEquivalent('conversion_rights', [roundedRight], [])).toBe(false);
        expect(isSchemaDefaultEquivalent('conversion_rights', [], [roundedRight])).toBe(false);
        expect(
          isSchemaDefaultEquivalentWithContext('conversion_rights', [roundedRight], [], {
            allowSchemaDefaultEquivalence: true,
          })
        ).toBe(false);
      }
    });

    test('rejects malformed right missing rounding_type or conversion_price', () => {
      const missingRounding = {
        type: 'STOCK_CLASS_CONVERSION_RIGHT',
        conversion_mechanism: {
          type: 'RATIO_CONVERSION',
          ratio: { numerator: '1', denominator: '1' },
          conversion_price: { amount: '1.00', currency: 'USD' },
        },
      };
      const missingPrice = {
        type: 'STOCK_CLASS_CONVERSION_RIGHT',
        conversion_mechanism: {
          type: 'RATIO_CONVERSION',
          ratio: { numerator: '1', denominator: '1' },
          rounding_type: 'NORMAL',
        },
      };
      const emptyPrice = {
        type: 'STOCK_CLASS_CONVERSION_RIGHT',
        conversion_mechanism: {
          type: 'RATIO_CONVERSION',
          ratio: { numerator: '1', denominator: '1' },
          rounding_type: 'NORMAL',
          conversion_price: {},
        },
      };
      expect(isSchemaDefaultEquivalent('conversion_rights', [missingRounding], [])).toBe(false);
      expect(isSchemaDefaultEquivalent('conversion_rights', [missingPrice], [])).toBe(false);
      expect(isSchemaDefaultEquivalent('conversion_rights', [emptyPrice], [])).toBe(false);
      for (const right of [missingRounding, missingPrice, emptyPrice]) {
        expect(
          isSchemaDefaultEquivalentWithContext('conversion_rights', [right], [], {
            allowSchemaDefaultEquivalence: true,
          })
        ).toBe(false);
      }
    });

    test('rejects schema-invalid ratio encodings even when opted in ("1e0", " 1 ", "1.0.0", over-precision)', () => {
      const withRatio = (numerator: unknown, denominator: unknown) => ({
        type: 'STOCK_CLASS_CONVERSION_RIGHT',
        conversion_mechanism: {
          type: 'RATIO_CONVERSION',
          ratio: { numerator, denominator },
          rounding_type: 'NORMAL',
          conversion_price: { amount: '1.00', currency: 'USD' },
        },
      });
      // Negative ratios are real economics, never a 1:1 schema default (Bugbot).
      for (const numerator of ['-1', '-0', '-1.00', '-0.000']) {
        const right = withRatio(numerator, '1');
        expect(
          isSchemaDefaultEquivalentWithContext('conversion_rights', [right], [], {
            allowSchemaDefaultEquivalence: true,
          })
        ).toBe(false);
        expect(
          isSchemaDefaultEquivalentWithContext('conversion_rights', [], [right], {
            allowSchemaDefaultEquivalence: true,
          })
        ).toBe(false);
      }
      expect(
        isSchemaDefaultEquivalentWithContext('conversion_rights', [withRatio('1', '-1')], [], {
          allowSchemaDefaultEquivalence: true,
        })
      ).toBe(false);
      const invalidRatios: Array<{
        numerator: unknown;
        denominator: unknown;
        invalidComponent: 'numerator' | 'denominator';
      }> = [
        { numerator: '1e0', denominator: '1', invalidComponent: 'numerator' },
        { numerator: ' 1 ', denominator: '1', invalidComponent: 'numerator' },
        { numerator: '1.0.0', denominator: '1', invalidComponent: 'numerator' },
        { numerator: '1.00000000001', denominator: '1', invalidComponent: 'numerator' },
        { numerator: '0.99999999999999999', denominator: '1', invalidComponent: 'numerator' },
        { numerator: '1', denominator: '1e0', invalidComponent: 'denominator' },
        { numerator: '1', denominator: '1.00000000001', invalidComponent: 'denominator' },
        { numerator: '', denominator: '1', invalidComponent: 'numerator' },
      ];
      for (const { numerator, denominator, invalidComponent } of invalidRatios) {
        const right = withRatio(numerator, denominator);
        expect(
          isSchemaDefaultEquivalentWithContext('conversion_rights', [right], [], {
            allowSchemaDefaultEquivalence: true,
          })
        ).toBe(false);
        expect(
          isSchemaDefaultEquivalentWithContext('conversion_rights', [], [right], {
            allowSchemaDefaultEquivalence: true,
          })
        ).toBe(false);
        // The invalid component fails the canonical OCF Numeric(10) pattern itself
        // (over-precision, exponent, whitespace, or empty — no coercion escape hatch).
        const invalidValue = invalidComponent === 'numerator' ? numerator : denominator;
        if (typeof invalidValue === 'string') {
          expect(/^[+-]?\d+(?:\.\d{1,10})?$/.test(invalidValue)).toBe(false);
        }
      }
      // '+1' is schema-valid per the canonical OCF Numeric(10) pattern and equals exactly 1.
      expect(
        isSchemaDefaultEquivalentWithContext('conversion_rights', [withRatio('+1', '1')], [], {
          allowSchemaDefaultEquivalence: true,
        })
      ).toBe(true);
      // Canonical string forms (including '1.00'-style trailing zeros) still equate when
      // opted in. Numeric components are schema-invalid (OCF Numeric is string-only).
      for (const ratio of [
        { numerator: '1', denominator: '1' },
        { numerator: '1.00', denominator: '1' },
        { numerator: '+1', denominator: '1' },
        { numerator: '01', denominator: '0001.00' },
      ]) {
        const right = withRatio(ratio.numerator, ratio.denominator);
        expect(
          isSchemaDefaultEquivalentWithContext('conversion_rights', [right], [], {
            allowSchemaDefaultEquivalence: true,
          })
        ).toBe(true);
      }
    });

    test('rejects near-one ratios that float64 would round to 1 (exact decimal comparison)', () => {
      for (const numerator of ['1.0000000000000001', '0.9999999999999999', '1.00000000000000001']) {
        const right = {
          type: 'STOCK_CLASS_CONVERSION_RIGHT',
          conversion_mechanism: {
            type: 'RATIO_CONVERSION',
            ratio: { numerator, denominator: '1' },
            rounding_type: 'NORMAL',
            conversion_price: { amount: '1.00', currency: 'USD' },
          },
        };
        // These are NOT 1:1 — must be drift even under opt-in (float64 Number() would
        // round the first and third to 1 and the classic Number() coercion would miss it).
        expect(
          isSchemaDefaultEquivalentWithContext('conversion_rights', [right], [], {
            allowSchemaDefaultEquivalence: true,
          })
        ).toBe(false);
        expect(
          isSchemaDefaultEquivalentWithContext('conversion_rights', [], [right], {
            allowSchemaDefaultEquivalence: true,
          })
        ).toBe(false);
      }
      // Long trailing-zero forms of exactly 1 (within Numeric(10) precision) still equate.
      const right = {
        type: 'STOCK_CLASS_CONVERSION_RIGHT',
        conversion_mechanism: {
          type: 'RATIO_CONVERSION',
          ratio: { numerator: '1.0000000000', denominator: '1.0' },
          rounding_type: 'NORMAL',
          conversion_price: { amount: '1.00', currency: 'USD' },
        },
      };
      expect(
        isSchemaDefaultEquivalentWithContext('conversion_rights', [right], [], {
          allowSchemaDefaultEquivalence: true,
        })
      ).toBe(true);
      // Over-precision (>10 fractional digits) is schema-invalid even if all zeros.
      const overPrecision = {
        ...right,
        conversion_mechanism: {
          ...right.conversion_mechanism,
          ratio: { numerator: '1.00000000000000000000', denominator: '1.0' },
        },
      };
      expect(
        isSchemaDefaultEquivalentWithContext('conversion_rights', [overPrecision], [], {
          allowSchemaDefaultEquivalence: true,
        })
      ).toBe(false);
    });

    test('rejects malformed Monetary values in conversion_price (null/non-string/empty)', () => {
      const nullPrice = {
        type: 'STOCK_CLASS_CONVERSION_RIGHT',
        conversion_mechanism: {
          type: 'RATIO_CONVERSION',
          ratio: { numerator: '1', denominator: '1' },
          rounding_type: 'NORMAL',
          conversion_price: { amount: null, currency: null },
        },
      };
      const numericPrice = {
        type: 'STOCK_CLASS_CONVERSION_RIGHT',
        conversion_mechanism: {
          type: 'RATIO_CONVERSION',
          ratio: { numerator: '1', denominator: '1' },
          rounding_type: 'NORMAL',
          conversion_price: { amount: 1, currency: 'USD' },
        },
      };
      const emptyCurrency = {
        type: 'STOCK_CLASS_CONVERSION_RIGHT',
        conversion_mechanism: {
          type: 'RATIO_CONVERSION',
          ratio: { numerator: '1', denominator: '1' },
          rounding_type: 'NORMAL',
          conversion_price: { amount: '1.00', currency: '' },
        },
      };
      const numericCurrency = {
        type: 'STOCK_CLASS_CONVERSION_RIGHT',
        conversion_mechanism: {
          type: 'RATIO_CONVERSION',
          ratio: { numerator: '1', denominator: '1' },
          rounding_type: 'NORMAL',
          conversion_price: { amount: '1.00', currency: 840 },
        },
      };
      for (const right of [nullPrice, numericPrice, emptyCurrency, numericCurrency]) {
        // Default (rule disabled) and opted-in must both reject malformed Monetary values.
        expect(isSchemaDefaultEquivalent('conversion_rights', [right], [])).toBe(false);
        expect(isSchemaDefaultEquivalent('conversion_rights', [], [right])).toBe(false);
        expect(
          isSchemaDefaultEquivalentWithContext('conversion_rights', [right], [], {
            allowSchemaDefaultEquivalence: true,
          })
        ).toBe(false);
        expect(
          isSchemaDefaultEquivalentWithContext('conversion_rights', [], [right], {
            allowSchemaDefaultEquivalence: true,
          })
        ).toBe(false);
      }
    });

    test('rejects schema-invalid Monetary shapes even when opted in (non-numeric amount, bad currency)', () => {
      const nonNumericAmount = {
        type: 'STOCK_CLASS_CONVERSION_RIGHT',
        conversion_mechanism: {
          type: 'RATIO_CONVERSION',
          ratio: { numerator: '1', denominator: '1' },
          rounding_type: 'NORMAL',
          conversion_price: { amount: 'not-a-number', currency: 'USD' },
        },
      };
      const twoLetterCurrency = {
        type: 'STOCK_CLASS_CONVERSION_RIGHT',
        conversion_mechanism: {
          type: 'RATIO_CONVERSION',
          ratio: { numerator: '1', denominator: '1' },
          rounding_type: 'NORMAL',
          conversion_price: { amount: '1.00', currency: 'US' },
        },
      };
      const lowercaseCurrency = {
        type: 'STOCK_CLASS_CONVERSION_RIGHT',
        conversion_mechanism: {
          type: 'RATIO_CONVERSION',
          ratio: { numerator: '1', denominator: '1' },
          rounding_type: 'NORMAL',
          conversion_price: { amount: '1.00', currency: 'usd' },
        },
      };
      const fourLetterCurrency = {
        type: 'STOCK_CLASS_CONVERSION_RIGHT',
        conversion_mechanism: {
          type: 'RATIO_CONVERSION',
          ratio: { numerator: '1', denominator: '1' },
          rounding_type: 'NORMAL',
          conversion_price: { amount: '1.00', currency: 'USDD' },
        },
      };
      for (const right of [nonNumericAmount, twoLetterCurrency, lowercaseCurrency, fourLetterCurrency]) {
        expect(
          isSchemaDefaultEquivalentWithContext('conversion_rights', [right], [], {
            allowSchemaDefaultEquivalence: true,
          })
        ).toBe(false);
        expect(
          isSchemaDefaultEquivalentWithContext('conversion_rights', [], [right], {
            allowSchemaDefaultEquivalence: true,
          })
        ).toBe(false);
      }
      // A valid price still equates under opt-in, confirming the rejection is specific.
      expect(
        isSchemaDefaultEquivalentWithContext(
          'conversion_rights',
          [
            {
              ...nonNumericAmount,
              conversion_mechanism: {
                ...nonNumericAmount.conversion_mechanism,
                conversion_price: { amount: '1.00', currency: 'USD' },
              },
            },
          ],
          [],
          { allowSchemaDefaultEquivalence: true }
        )
      ).toBe(true);
    });

    test('rejects malformed absence counterparts even when opted in (empty string, undefined-only array)', () => {
      const malformedCounterparts: unknown[] = ['', [undefined, undefined], {}];
      for (const counterpart of malformedCounterparts) {
        expect(
          isSchemaDefaultEquivalentWithContext('conversion_rights', [ONE_TO_ONE_RIGHT], counterpart, {
            allowSchemaDefaultEquivalence: true,
          })
        ).toBe(false);
        expect(
          isSchemaDefaultEquivalentWithContext('conversion_rights', counterpart, [ONE_TO_ONE_RIGHT], {
            allowSchemaDefaultEquivalence: true,
          })
        ).toBe(false);
      }
      // Genuine absence still equates when opted in.
      for (const absent of [undefined, null, []]) {
        expect(
          isSchemaDefaultEquivalentWithContext('conversion_rights', [ONE_TO_ONE_RIGHT], absent, {
            allowSchemaDefaultEquivalence: true,
          })
        ).toBe(true);
      }
    });

    test('rejects malformed non-boolean converts_to_future_round values even when opted in', () => {
      for (const flag of ['false', 'true', 0, 1, 'yes', {}]) {
        const right = { ...ONE_TO_ONE_RIGHT, converts_to_future_round: flag };
        expect(
          isSchemaDefaultEquivalentWithContext('conversion_rights', [right], [], {
            allowSchemaDefaultEquivalence: true,
          })
        ).toBe(false);
        expect(
          isSchemaDefaultEquivalentWithContext('conversion_rights', [], [right], {
            allowSchemaDefaultEquivalence: true,
          })
        ).toBe(false);
      }
      // Legitimate "no future round" encodings still equate when opted in.
      for (const absentFlag of [undefined, null, false]) {
        const right = { ...ONE_TO_ONE_RIGHT, converts_to_future_round: absentFlag };
        expect(
          isSchemaDefaultEquivalentWithContext('conversion_rights', [right], [], {
            allowSchemaDefaultEquivalence: true,
          })
        ).toBe(true);
      }
      // Literal true is real economics — always drift.
      expect(
        isSchemaDefaultEquivalentWithContext(
          'conversion_rights',
          [{ ...ONE_TO_ONE_RIGHT, converts_to_future_round: true }],
          [],
          { allowSchemaDefaultEquivalence: true }
        )
      ).toBe(false);
    });

    test('rejects malformed converts_to_stock_class_id targets even when opted in', () => {
      for (const target of [42, {}, '']) {
        const right = { ...ONE_TO_ONE_RIGHT, converts_to_stock_class_id: target };
        expect(
          isSchemaDefaultEquivalentWithContext('conversion_rights', [right], [], {
            allowSchemaDefaultEquivalence: true,
          })
        ).toBe(false);
        expect(
          isSchemaDefaultEquivalentWithContext('conversion_rights', [], [right], {
            allowSchemaDefaultEquivalence: true,
          })
        ).toBe(false);
      }
      // A valid non-empty string target still equates when opted in.
      expect(
        isSchemaDefaultEquivalentWithContext('conversion_rights', [ONE_TO_ONE_RIGHT], [], {
          allowSchemaDefaultEquivalence: true,
        })
      ).toBe(true);
    });

    test('rejects unknown properties at any nested boundary even when opted in (additionalProperties: false)', () => {
      const extraOnRight = { ...ONE_TO_ONE_RIGHT, unexpected_term: 'x' };
      const extraOnMechanism = {
        ...ONE_TO_ONE_RIGHT,
        conversion_mechanism: { ...ONE_TO_ONE_RIGHT.conversion_mechanism, unexpected_term: 'x' },
      };
      const extraOnRatio = {
        ...ONE_TO_ONE_RIGHT,
        conversion_mechanism: {
          ...ONE_TO_ONE_RIGHT.conversion_mechanism,
          ratio: { ...ONE_TO_ONE_RIGHT.conversion_mechanism.ratio, unexpected_term: 'x' },
        },
      };
      const extraOnPrice = {
        ...ONE_TO_ONE_RIGHT,
        conversion_mechanism: {
          ...ONE_TO_ONE_RIGHT.conversion_mechanism,
          conversion_price: { ...ONE_TO_ONE_RIGHT.conversion_mechanism.conversion_price, unexpected_term: 'x' },
        },
      };
      for (const right of [extraOnRight, extraOnMechanism, extraOnRatio, extraOnPrice]) {
        expect(
          isSchemaDefaultEquivalentWithContext('conversion_rights', [right], [], {
            allowSchemaDefaultEquivalence: true,
          })
        ).toBe(false);
        expect(
          isSchemaDefaultEquivalentWithContext('conversion_rights', [], [right], {
            allowSchemaDefaultEquivalence: true,
          })
        ).toBe(false);
      }
    });

    test('generic absence fallback does not mask malformed conversion_rights shapes (path-aware)', () => {
      // ocfCompare: malformed absence shapes on a conversion_rights path must be drift,
      // even though the generic isUndefinedLike fallback would treat them as absent.
      for (const malformed of ['', {}, [undefined, undefined], '   ']) {
        expect(ocfCompare({ conversion_rights: [ONE_TO_ONE_RIGHT] }, { conversion_rights: malformed }).equal).toBe(
          false
        );
        expect(ocfCompare({ conversion_rights: malformed }, { conversion_rights: [ONE_TO_ONE_RIGHT] }).equal).toBe(
          false
        );
      }
      // Genuine absence still compares equal without the opt-in? No — default is drift;
      // under opt-in it is equivalent.
      expect(ocfCompare({ conversion_rights: [ONE_TO_ONE_RIGHT] }, {}).equal).toBe(false);
      expect(
        ocfCompare({ conversion_rights: [ONE_TO_ONE_RIGHT] }, {}, { allowSchemaDefaultEquivalence: true }).equal
      ).toBe(true);
      // Other fields keep the generic undefined-like semantics (empty ≡ absent).
      expect(ocfCompare({ comments: [] }, { comments: undefined }).equal).toBe(true);
    });

    test('diffOcfObjects conversion-rights labels match the generic branches (ledger=a, DB=b)', () => {
      // diffOcfObjects(a=ledger, b=db): when the ledger side holds the right and the DB
      // side is absent, the message must say "present in ledger only" (Bugbot).
      const ledgerSide = { stockClasses: [REALISTIC_PREFERRED_STOCK_CLASS_WITH_RIGHT] };
      const dbSide = {
        stockClasses: [{ ...REALISTIC_PREFERRED_STOCK_CLASS_WITH_RIGHT, conversion_rights: undefined }],
      };
      const ledgerOnly = diffOcfObjects(ledgerSide, dbSide);
      expect(ledgerOnly).toHaveLength(1);
      expect(ledgerOnly[0]).toContain('present in ledger only');

      const dbOnly = diffOcfObjects(dbSide, ledgerSide);
      expect(dbOnly).toHaveLength(1);
      expect(dbOnly[0]).toContain('present in DB only');
    });

    test('exported rules table is deeply frozen (cannot mutate comparison semantics)', () => {
      expect(Object.isFrozen(SCHEMA_DEFAULT_EQUIVALENCE_RULES)).toBe(true);
      for (const rule of SCHEMA_DEFAULT_EQUIVALENCE_RULES) {
        expect(Object.isFrozen(rule)).toBe(true);
        expect(Object.isFrozen(rule.match)).toBe(true);
      }
      expect(() => {
        'use strict';
        (SCHEMA_DEFAULT_EQUIVALENCE_RULES as unknown as { push: (r: unknown) => number }).push({});
      }).toThrow();
    });
  });

  describe('ocfCompare / ocfDeepEqual end-to-end', () => {
    // The conversion-rights rule is opt-in: default (conservative) behavior reports
    // a one-sided 1:1 right as drift; equivalence requires allowSchemaDefaultEquivalence.
    const optIn = { allowSchemaDefaultEquivalence: true };

    test('(a) default: one-sided 1:1 right → NOT equal (genuine drift); opt-in → equal', () => {
      const withRight = { ...REALISTIC_PREFERRED_STOCK_CLASS_WITH_RIGHT };
      const withoutRight = { ...REALISTIC_PREFERRED_STOCK_CLASS_WITH_RIGHT, conversion_rights: [] };
      expect(ocfCompare(withRight, withoutRight).equal).toBe(false);
      expect(ocfCompare(withoutRight, withRight).equal).toBe(false);
      expect(ocfCompare(withRight, withoutRight, optIn)).toEqual({ equal: true, differences: [] });
      expect(ocfCompare(withoutRight, withRight, optIn)).toEqual({ equal: true, differences: [] });

      const absent = { ...REALISTIC_PREFERRED_STOCK_CLASS_WITH_RIGHT, conversion_rights: undefined };
      expect(ocfCompare(withRight, absent, optIn)).toEqual({ equal: true, differences: [] });
      expect(ocfCompare(absent, withRight, optIn)).toEqual({ equal: true, differences: [] });
      expect(ocfCompare(withRight, absent).equal).toBe(false);
    });

    test('(b) nested path with .conversion_rights suffix: default drift, opt-in equal', () => {
      const dbRow = {
        id: 'stock-class_7a420f2c8697',
        stockClass: REALISTIC_PREFERRED_STOCK_CLASS_WITH_RIGHT,
      };
      const cantonRow = {
        id: 'stock-class_7a420f2c8697',
        stockClass: { ...REALISTIC_PREFERRED_STOCK_CLASS_WITH_RIGHT, conversion_rights: undefined },
      };
      expect(ocfCompare(dbRow, cantonRow, optIn)).toEqual({ equal: true, differences: [] });
      expect(ocfCompare(cantonRow, dbRow, optIn)).toEqual({ equal: true, differences: [] });
      expect(ocfCompare(dbRow, cantonRow).equal).toBe(false);
      expect(ocfCompare(cantonRow, dbRow).equal).toBe(false);
    });

    test('(c) 2:1 right vs empty → NOT equal, including under opt-in', () => {
      const twoToOneRight = {
        ...ONE_TO_ONE_RIGHT,
        conversion_mechanism: {
          ...ONE_TO_ONE_RIGHT.conversion_mechanism,
          ratio: { numerator: '2', denominator: '1' },
        },
      };
      const dbRow = { ...REALISTIC_PREFERRED_STOCK_CLASS_WITH_RIGHT, conversion_rights: [twoToOneRight] };
      const cantonRow = { ...REALISTIC_PREFERRED_STOCK_CLASS_WITH_RIGHT, conversion_rights: undefined };
      const result = ocfCompare(dbRow, cantonRow);
      expect(result.equal).toBe(false);
      expect(result.differences.length).toBeGreaterThan(0);
      expect(ocfCompare(cantonRow, dbRow).equal).toBe(false);
      // Opted-in: still drift — rejection comes from the rule's ratio predicate itself.
      expect(ocfCompare(dbRow, cantonRow, optIn).equal).toBe(false);
      expect(ocfCompare(cantonRow, dbRow, optIn).equal).toBe(false);
    });

    test('(d) 1:1 with converts_to_future_round: true vs empty → NOT equal, including under opt-in', () => {
      const futureRoundRight = { ...ONE_TO_ONE_RIGHT, converts_to_future_round: true };
      const dbRow = { ...REALISTIC_PREFERRED_STOCK_CLASS_WITH_RIGHT, conversion_rights: [futureRoundRight] };
      const cantonRow = { ...REALISTIC_PREFERRED_STOCK_CLASS_WITH_RIGHT, conversion_rights: undefined };
      const result = ocfCompare(dbRow, cantonRow);
      expect(result.equal).toBe(false);
      expect(result.differences.length).toBeGreaterThan(0);
      expect(ocfCompare(cantonRow, dbRow).equal).toBe(false);
      expect(ocfCompare(dbRow, cantonRow, optIn).equal).toBe(false);
      expect(ocfCompare(cantonRow, dbRow, optIn).equal).toBe(false);
    });

    test('(e) two rights on one side vs empty → NOT equal, including under opt-in', () => {
      const dbRow = {
        ...REALISTIC_PREFERRED_STOCK_CLASS_WITH_RIGHT,
        conversion_rights: [ONE_TO_ONE_RIGHT, ONE_TO_ONE_RIGHT],
      };
      const cantonRow = { ...REALISTIC_PREFERRED_STOCK_CLASS_WITH_RIGHT, conversion_rights: undefined };
      const result = ocfCompare(dbRow, cantonRow);
      expect(result.equal).toBe(false);
      expect(result.differences.length).toBeGreaterThan(0);
      expect(ocfCompare(cantonRow, dbRow).equal).toBe(false);
      expect(ocfCompare(dbRow, cantonRow, optIn).equal).toBe(false);
      expect(ocfCompare(cantonRow, dbRow, optIn).equal).toBe(false);
    });

    test('(f) existing portion.remainder behavior still passes', () => {
      expect(
        ocfDeepEqual(
          { portion: { numerator: '1', denominator: '4' } },
          { portion: { numerator: '1', denominator: '4', remainder: false } }
        )
      ).toBe(true);
      expect(ocfDeepEqual({ portion: { remainder: true } }, { portion: { remainder: false } })).toBe(false);
    });

    test('(g) realistic production-style fixture: default drift; opt-in equal with no differences', () => {
      const dbRow = REALISTIC_PREFERRED_STOCK_CLASS_WITH_RIGHT;
      const cantonRow = { ...REALISTIC_PREFERRED_STOCK_CLASS_WITH_RIGHT, conversion_rights: undefined };
      expect(ocfCompare(dbRow, cantonRow, optIn)).toEqual({ equal: true, differences: [] });
      expect(ocfCompare(cantonRow, dbRow, optIn)).toEqual({ equal: true, differences: [] });
      expect(ocfCompare(dbRow, cantonRow).equal).toBe(false);
    });

    test('(h) direct predicate respects opt-in gate', () => {
      expect(isSchemaDefaultEquivalent('conversion_rights', [ONE_TO_ONE_RIGHT], undefined)).toBe(false);
      expect(isSchemaDefaultEquivalentWithContext('conversion_rights', [ONE_TO_ONE_RIGHT], undefined, optIn)).toBe(
        true
      );
      // portion.remainder rule (no opt-in required) still fires without the flag
      expect(isSchemaDefaultEquivalentWithContext('portion.remainder', false, undefined, {})).toBe(true);
    });
  });
});
