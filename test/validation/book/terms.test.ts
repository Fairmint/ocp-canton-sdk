import { OcpValidationError, validateOcfBook, type OcfBookRuleId } from '../../../src';
import { addPeriod } from '../../../src/validation/book/dates';
import { findings } from './bookFindings';
import {
  authorize,
  definitions,
  exerciseTrigger,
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
  stockSplit,
  stockTransfer,
  tx,
  usd,
  warrant,
  type OcfJson,
} from './bookFixtures';

const D = '2021-01-01';
const LATER = '2022-01-01';
const eur = (amount: string): OcfJson => ({ amount, currency: 'EUR' });
const forward = [stockSplit('split', '2', '1'), authorize('auth', '20000000')];

describe('the price of a balance', () => {
  const balance = (price: OcfJson, between: OcfJson[] = [], quantity = '60') => [
    option('o', { exercise_price: usd('0.25') }),
    ...between,
    optionCancellation('x', 'o', '40', { balance_security_id: 'b', date: LATER }),
    option('b', { date: LATER, quantity, exercise_price: price }),
  ];
  const reprice = (id: string, price: string, date = D) =>
    tx('TX_EQUITY_COMPENSATION_REPRICING', id, { security_id: 'o', new_exercise_price: usd(price), date });

  it('is that of its source, or of the latest repricing', () => {
    expect(findings(balance(usd('0.250')))).toEqual([]);
    expect(findings(balance(usd('0.26')))).toEqual(['balance_terms_differ?']);
    expect(findings(balance(usd('0.10'), [reprice('r', '0.1')]))).toEqual([]);
    expect(findings(balance(usd('0.25'), [reprice('r', '0.1')]))).toEqual(['balance_terms_differ?']);
    // The repricing may come before or after the cancellation of its day.
    expect(findings(balance(usd('0.25'), [reprice('r', '0.1', LATER)]))).toEqual([]);
  });

  it('may follow a split, rounded to a cent', () => {
    expect(findings(balance(usd('0.13'), forward, '160'))).toEqual([]);
    expect(findings(balance(usd('0.25'), forward, '160'))).toEqual([]);
    expect(findings(balance(usd('0.5'), forward, '160'))).toEqual(['balance_terms_differ?']);
  });

  it('may follow a split between the event and the issuance of the balance', () => {
    const split = [
      stockSplit('split', '2', '1', { date: '2022-02-01' }),
      authorize('auth', '20000000', { date: '2022-02-01' }),
    ];
    const issuedLater = (price: string) =>
      findings(
        balance(usd(price), split, '120').map((object) =>
          object.security_id === 'b' ? { ...object, date: '2022-03-01' } : object
        )
      );
    expect(issuedLater('0.13')).toEqual(['output_after_event?']);
    expect(issuedLater('0.25')).toEqual(['output_after_event?']);
    expect(issuedLater('0.5')).toEqual(['output_after_event?', 'balance_terms_differ?']);
  });
});

describe('a repricing', () => {
  const reprice = (id: string, price = usd('0.1')) =>
    tx('TX_EQUITY_COMPENSATION_REPRICING', id, { security_id: 'o', new_exercise_price: price });
  const right = (id: string, fields: OcfJson = {}) =>
    option(id, { compensation_type: 'CSAR', exercise_price: undefined, base_price: usd('0.25'), ...fields });

  it('of an appreciation right replaces its base price', () => {
    const left = (price: string) => [
      right('o'),
      reprice('r'),
      optionCancellation('x', 'o', '40', { balance_security_id: 'b', date: LATER }),
      right('b', { date: LATER, quantity: '60', base_price: usd(price) }),
    ];
    expect(findings([right('o'), reprice('r')])).toEqual([]);
    expect(findings(left('0.1'))).toEqual([]);
    expect(findings(left('0.25'))).toEqual(['balance_terms_differ?']);
    expect(findings([right('o'), reprice('r', eur('0.1'))])).toEqual(['repricing_currency?']);
  });

  it('to another price on the same day is another event', () => {
    expect(findings([option('o'), reprice('r'), reprice('s', usd('0.2'))])).toEqual([]);
    expect(findings([option('o'), reprice('r'), reprice('s', usd('0.10'))])).toEqual(['probable_duplicate_record?']);
  });
});

describe('the sale of a convertible', () => {
  const sale = (amount: string, fields: OcfJson = {}) =>
    tx('TX_CONVERTIBLE_TRANSFER', 'x', {
      security_id: 'c',
      amount: usd(amount),
      resulting_security_ids: ['d'],
      ...fields,
    });
  const held = (id: string, amount: string, holder = 'bob') =>
    safe(id, { date: D, stakeholder_id: holder, investment_amount: usd(amount) });

  it('may state its price, which is not the principal', () => {
    expect(findings([safe('c'), sale('100'), held('d', '100')])).toEqual([]);
    for (const price of ['150', '80']) {
      const found = findings([safe('c'), sale(price), held('d', '100')]);
      expect(found).toContain('quantity_mismatch_uncertain?');
      expect(found.filter((rule) => !rule.endsWith('?'))).toEqual([]);
    }
    const part = [safe('c'), sale('60', { balance_security_id: 'b' }), held('d', '40'), held('b', '60', 'alice')];
    expect(findings(part).filter((rule) => !rule.endsWith('?'))).toEqual([]);
  });
});

describe('what exercises deliver', () => {
  const exercise = (delivered: string, fields: OcfJson = {}, grant: OcfJson = {}, between: OcfJson[] = []) =>
    findings([
      option('o', grant),
      ...between,
      optionExercise('x', 'o', '100', ['s'], fields),
      stock('s', { date: D, quantity: delivered }),
    ]);

  it('may be less when shares pay the price', () => {
    expect(exercise('80')).toEqual(['exercise_output_less?']);
    expect(exercise('80', { consideration_text: 'Net exercise' })).toEqual([]);
    expect(exercise('80', {}, { compensation_type: 'SSAR', exercise_price: undefined, base_price: usd('1') })).toEqual(
      []
    );
  });

  it('is added up over all events that one certificate settles', () => {
    const together = (quantity: string) =>
      findings([
        option('o'),
        option('p'),
        optionExercise('x', 'o', '100', ['s']),
        optionExercise('y', 'p', '100', ['s'], { date: '2020-12-31' }),
        stock('s', { date: D, quantity }),
      ]);
    expect(together('200')).toEqual([]);
    expect(together('199')).toEqual(['successor_shared?', 'exercise_output_less?']);
    expect(together('201')).toEqual(['exercise_output_exceeds', 'successor_shared?']);
  });

  it('is no more than an event takes in the certificates that it alone results in', () => {
    const partly = (n: string, q: string) =>
      findings([
        option('o'),
        option('p'),
        optionExercise('x', 'o', '100', ['s', 'n']),
        optionExercise('y', 'p', '100', ['s', 'q']),
        ...Object.entries({ s: '50', n, q }).map(([id, quantity]) => stock(id, { date: D, quantity })),
      ]);
    expect(partly('100', '50')).toEqual(['successor_shared?']);
    expect(partly('125', '25')).toEqual(['exercise_output_exceeds', 'successor_shared?']);
    expect(partly('25', '125')).toEqual(['exercise_output_exceeds', 'successor_shared?']);
    // They are named once when together they result in too much as well.
    expect(partly('125', '50')).toEqual(['exercise_output_exceeds', 'successor_shared?']);
  });

  it('is added up in the shares of the certificate when a split lies between the events', () => {
    const together = (quantity: string) =>
      findings([
        option('o', { quantity: '50' }),
        option('p', { date: '2021-06-02' }),
        optionExercise('x', 'o', '50', ['s'], { date: '2021-05-31' }),
        stockSplit('split', '2', '1', { date: '2021-06-01' }),
        optionExercise('y', 'p', '100', ['s'], { date: '2021-06-03' }),
        stock('s', { date: '2021-06-03', quantity }),
      ]).filter((finding) => finding === 'successor_shared?');
    expect(together('200')).toEqual([]);
    expect(together('150')).toEqual(['successor_shared?']);
  });

  it('is not known for one of several certificates that an event results in', () => {
    expect(
      findings([
        option('o'),
        option('p'),
        optionExercise('x', 'o', '100', ['s', 't']),
        optionExercise('y', 'p', '100', ['s']),
        stock('s', { date: D, quantity: '200' }),
        stock('t', { date: D, quantity: '10' }),
      ])
    ).toEqual(['exercise_output_exceeds', 'successor_shared?']);
  });

  describe('with fractions', () => {
    const delivered = (taken: string, certificates: string[], ratio?: [string, string]) =>
      findings([
        option('o', { quantity: '1000' }),
        optionExercise(
          'x',
          'o',
          taken,
          certificates.map((_, index) => `s${index}`)
        ),
        ...(ratio === undefined ? [] : [stockSplit('split', ...ratio, { date: LATER })]),
        authorize('auth', '20000000', { date: LATER }),
        ...certificates.map((quantity, index) =>
          stock(`s${index}`, { date: ratio === undefined ? D : LATER, quantity })
        ),
      ]).filter((rule) => rule !== 'output_after_event?');

    it('is no more than whole shares that were taken', () => {
      expect(delivered('100', ['100.5'])).toEqual(['exercise_output_exceeds']);
      expect(delivered('100', ['99.5', '1'])).toEqual(['exercise_output_exceeds']);
      expect(delivered('100', ['99.5'])).toEqual(['exercise_output_less?']);
    });

    it('may be rounded to whole shares for every certificate', () => {
      for (const quantity of ['100', '101']) expect(delivered('100.5', [quantity])).toEqual([]);
      expect(delivered('100.5', ['51', '51'])).toEqual([]);
      for (const wrong of ['101.4', '101.5', '102']) {
        expect(delivered('100.5', [wrong])).toEqual(['exercise_output_exceeds']);
      }
      expect(delivered('100.5', ['99'])).toEqual(['exercise_output_less?']);
    });

    it('may be rounded before or after a split', () => {
      expect(delivered('100.5', ['202'], ['2', '1'])).toEqual([]);
      expect(delivered('100.5', ['203'], ['2', '1'])).toEqual(['exercise_output_exceeds']);
      expect(delivered('100.1', ['252.5'], ['5', '2'])).toEqual([]);
      // Of 100 shares, 33 and 67 become 49.5 and 100.5.
      expect(delivered('100', ['50', '101'], ['3', '2'])).toEqual([]);
      expect(delivered('100', ['50', '102'], ['3', '2'])).toEqual(['exercise_output_exceeds']);
      expect(delivered('100', ['151'], ['3', '2'])).toEqual(['exercise_output_exceeds']);
    });

    it('may be cut to ten decimals', () => {
      const each = (count: number, quantity: string) => Array.from({ length: count }, () => quantity);
      expect(delivered('100', each(6, '16.6666666667'))).toEqual([]);
      expect(delivered('100', each(3, '33.3333333333'))).toEqual([]);
      expect(delivered('66.6666666666', ['66.6666666667'])).toEqual([]);
      expect(delivered('100', each(6, '16.6666666668'))).toEqual(['exercise_output_exceeds']);
    });

    it('may be rounded in the last decimal that is given', () => {
      expect(delivered('100.333333', ['100.3334'])).toEqual([]);
      expect(delivered('100.33', ['100.333333'])).toEqual([]);
      expect(delivered('100', ['16.67', '16.67', '16.67', '16.67', '16.67', '16.67'])).toEqual([]);
      expect(delivered('100', ['100.01'])).toEqual(['exercise_output_exceeds']);
      expect(delivered('100.333333', ['100.3335'])).toEqual(['exercise_output_exceeds']);
    });

    it('are not left by a split from before the exercise', () => {
      const exercised = (certificates: string[]) =>
        findings([
          option('o', { quantity: '1000' }),
          stockSplit('split', '1', '3', { date: '2020-06-01' }),
          optionExercise(
            'x',
            'o',
            '100',
            certificates.map((_, index) => `s${index}`)
          ),
          ...certificates.map((quantity, index) => stock(`s${index}`, { date: D, quantity })),
        ]);
      expect(exercised(['50', '50'])).toEqual([]);
      // Only the shares of a grant that the split did not adjust could be rounded to this.
      expect(exercised(['50', '51'])).toEqual(['split_units_ambiguous?']);
      expect(exercised(['50', '52'])).toEqual(['exercise_output_exceeds']);
    });
  });

  it('may be in the units of either side of a split of that day', () => {
    expect(exercise('200', {}, {}, forward)).not.toContain('exercise_output_exceeds');
    expect(exercise('201', {}, {}, forward)).toContain('exercise_output_exceeds');
  });
});

describe('what conversions of stock deliver', () => {
  const convert = (converted: string, delivered: string, between: OcfJson[] = []) =>
    findings([
      stockClass('preferred', {
        conversion_rights: [ratioRight('common', { numerator: '3', denominator: '2' })],
      }),
      stock('p', { stock_class_id: 'preferred' }),
      ...between,
      tx('TX_STOCK_CONVERSION', 'x', {
        security_id: 'p',
        quantity_converted: converted,
        resulting_security_ids: ['s'],
        date: LATER,
      }),
      stock('s', { date: LATER, quantity: delivered }),
    ]);

  it('follows the ratio of the class, its latest adjustment and the splits since', () => {
    expect(convert('100', '150')).toEqual([]);
    expect(convert('100', '300', forward)).toEqual([]);
    const adjusted = tx('TX_STOCK_CLASS_CONVERSION_RATIO_ADJUSTMENT', 'a', {
      stock_class_id: 'preferred',
      new_ratio_conversion_mechanism: ratioMechanism({ numerator: '2', denominator: '1' }),
    });
    expect(convert('100', '200', [adjusted])).toEqual([]);
    expect(convert('100', '150', [adjusted])).toEqual(['stock_conversion_ratio?']);
    expect(convert('100', '175')).toEqual(['stock_conversion_ratio?']);
  });

  it('may be one certificate for all that a holder converts, share for share', () => {
    const together = (delivered: string, holder = 'alice') =>
      findings([
        stockClass('preferred', { conversion_rights: [ratioRight('common')] }),
        ...['p', 'q'].flatMap((id) => [
          stock(id, { stock_class_id: 'preferred' }),
          tx('TX_STOCK_CONVERSION', `x-${id}`, {
            security_id: id,
            quantity_converted: '100',
            resulting_security_ids: ['s'],
          }),
        ]),
        stock('s', { date: D, quantity: delivered, stakeholder_id: holder }),
      ]);
    expect(together('200')).toEqual([]);
    expect(together('250')).toEqual(['successor_shared?', 'stock_conversion_ratio?']);
    expect(together('200', 'bob')).toContain('successor_shared?');
  });
});

describe('several certificates', () => {
  const reissue = (id: string, from: string, to: string) =>
    tx('TX_STOCK_REISSUANCE', id, { security_id: from, resulting_security_ids: [to] });

  it('may be reissued as one', () => {
    const joined = [stock('s'), stock('t'), reissue('x', 's', 'u'), reissue('y', 't', 'u')];
    expect(findings([...joined, stock('u', { date: D, quantity: '200' })])).toEqual(['successor_shared?']);
  });

  it('may not be reissued into what a balance is, or a consolidation makes', () => {
    const mixed = (other: OcfJson) =>
      findings([stock('s'), stock('t'), reissue('x', 's', 'u'), other, stock('u', { date: D, quantity: '200' })]);
    const consolidation = tx('TX_STOCK_CONSOLIDATION', 'y', { security_ids: ['t'], resulting_security_id: 'u' });
    expect(mixed(consolidation)).toContain('successor_claimed_twice');
    expect(mixed(stockCancellation('y', 't', '50', { balance_security_id: 'u' }))).toContain('successor_claimed_twice');
  });
});

describe('several sellers', () => {
  const sale = (quantity: string, second = D) =>
    findings([
      stock('s'),
      stock('t', { stakeholder_id: 'carol' }),
      stakeholder('carol'),
      stockTransfer('x', 's', '100', ['u']),
      stockTransfer('y', 't', '100', ['u'], { date: second }),
      stock('u', { stakeholder_id: 'bob', date: D, quantity }),
    ]);

  it('may deliver one certificate to a buyer, which holds what they sold', () => {
    expect(sale('200')).toEqual(['successor_shared?']);
    expect(sale('199')).toEqual(['successor_claimed_twice']);
    expect(sale('100')).toEqual(['successor_claimed_twice']);
  });

  it('may do so together with an exercise of the buyer', () => {
    const history = (quantity: string) =>
      findings([
        stock('s'),
        option('o', { stakeholder_id: 'bob' }),
        stockTransfer('x', 's', '100', ['u']),
        optionExercise('y', 'o', '100', ['u']),
        stock('u', { stakeholder_id: 'bob', date: D, quantity }),
      ]);
    expect(history('200')).toEqual(['successor_shared?']);
    expect(history('99')).toEqual(['successor_claimed_twice']);
  });

  /** Two holders sell their 100 to one buyer, who gets one instrument for both. */
  const joined = (
    type: 'CONVERTIBLE' | 'WARRANT',
    amounts: readonly [string, string],
    delivered: string,
    sold: OcfJson,
    bought = sold
  ) => {
    const issue = type === 'WARRANT' ? warrant : safe;
    const moved = (amount: string) => (type === 'WARRANT' ? { quantity: amount } : { amount: usd(amount) });
    return findings([
      stakeholder('carol'),
      issue('a', sold),
      issue('b', { ...sold, stakeholder_id: 'carol' }),
      ...['a', 'b'].map((id, index) =>
        tx(`TX_${type}_TRANSFER`, `x${id}`, {
          security_id: id,
          ...moved(amounts[index] ?? ''),
          resulting_security_ids: ['m'],
        })
      ),
      issue('m', {
        date: D,
        stakeholder_id: 'bob',
        ...(type === 'WARRANT' ? { quantity: delivered } : { investment_amount: usd(delivered) }),
        ...bought,
      }),
    ]);
  };

  it('may sell notes with their interest, which the new note counts or not', () => {
    const note = { convertible_type: 'NOTE' };
    expect(joined('CONVERTIBLE', ['100', '100'], '200', note)).toEqual(['successor_shared?']);
    expect(joined('CONVERTIBLE', ['100', '100'], '220', note)).toEqual(['successor_shared?']);
    const withInterest = joined('CONVERTIBLE', ['110', '105'], '200', note);
    expect(withInterest).toContain('successor_shared?');
    expect(withInterest.filter((rule) => !rule.endsWith('?'))).toEqual([]);
  });

  it('may sell warrants whose quantity the instrument does not fix', () => {
    const estimated = { quantity_source: 'HUMAN_ESTIMATED' };
    expect(joined('WARRANT', ['100', '100'], '250', estimated)).toEqual(['successor_shared?']);
    expect(joined('WARRANT', ['100', '100'], '250', estimated, { quantity_source: 'INSTRUMENT_FIXED' })).toEqual([
      'successor_shared?',
    ]);
  });

  it('may differ from the estimate of a single seller too, but not from a fixed quantity', () => {
    const sold = (source: string) =>
      findings([
        warrant('w', { quantity_source: source }),
        tx('TX_WARRANT_TRANSFER', 'x', { security_id: 'w', quantity: '100', resulting_security_ids: ['v'] }),
        warrant('v', { date: D, stakeholder_id: 'bob', quantity: '120' }),
      ]);
    expect(sold('HUMAN_ESTIMATED')).toEqual(['quantity_mismatch_uncertain?']);
    expect(sold('INSTRUMENT_FIXED')).toEqual(['transfer_results']);
  });

  it('get exactly what they sold of SAFEs and of warrants with a fixed quantity', () => {
    for (const type of ['CONVERTIBLE', 'WARRANT'] as const) {
      expect(joined(type, ['100', '100'], '200', {})).toEqual(['successor_shared?']);
      for (const wrong of ['199', '220']) {
        expect(joined(type, ['100', '100'], wrong, {})).toEqual(['successor_claimed_twice']);
      }
    }
  });

  interface Crossed {
    /** What happens before the certificates are issued. */
    readonly between?: OcfJson[];
    readonly date?: string;
    /** Further certificates of the second seller alone. */
    readonly to?: string[];
  }

  /** Two holders sell their 100 each and deliver the same certificates `u0` and `u1` together. */
  const crossed = (quantities: string[], { between = [], date = D, to = [] }: Crossed = {}) =>
    findings([
      stakeholder('carol'),
      stock('s'),
      stock('t', { stakeholder_id: 'carol' }),
      stockTransfer('x', 's', '100', ['u0', 'u1']),
      stockTransfer('y', 't', '100', ['u1', 'u0', ...to]),
      ...between,
      ...quantities.map((quantity, index) => stock(`u${index}`, { stakeholder_id: 'bob', date, quantity })),
    ]);
  const SHARED = ['successor_shared?', 'successor_shared?'];

  it('may deliver several certificates together, which hold what they sold', () => {
    expect(crossed(['150', '50'])).toEqual(SHARED);
    expect(crossed(['100', '100'])).toEqual(SHARED);
    expect(crossed(['150', '150'])).toEqual(['transfer_results', ...SHARED]);
    expect(crossed(['150', '49'])).toEqual(['transfer_results', ...SHARED]);
    // One certificate that is wrong by itself is named alone.
    expect(crossed(['250', '50'])).toEqual(['successor_claimed_twice', 'successor_shared?']);
  });

  it('may share only some of the certificates they deliver', () => {
    const chained = (quantities: string[], more: OcfJson[] = []) =>
      findings([
        stock('s'),
        stock('t'),
        stockTransfer('x', 's', '100', ['u0', 'u1']),
        stockTransfer('y', 't', '100', ['u1', 'u2']),
        ...more,
        ...quantities.map((quantity, index) => stock(`u${index}`, { stakeholder_id: 'bob', date: D, quantity })),
      ]);
    expect(chained(['60', '80', '60'])).toEqual(['successor_shared?']);
    expect(chained(['100', '100', '100'])).toEqual(['transfer_results', 'successor_shared?']);
    expect(chained(['60', '79', '60'])).toEqual(['transfer_results', 'successor_shared?']);
    // An exercise that delivers one of them too may explain the rest.
    const exercise = [option('o', { stakeholder_id: 'bob' }), optionExercise('z', 'o', '100', ['u2'])];
    expect(chained(['100', '100', '100'], exercise)).toEqual(['successor_shared?', 'successor_shared?']);
  });

  /** Two holders sell their 100 each. Both deliver `m`, the first also `n`, and the second also `o`. */
  const partly = (quantities: Record<'m' | 'n' | 'o', string>, split: OcfJson[] = []) =>
    findings([
      stock('s'),
      stock('t'),
      stockTransfer('x', 's', '100', ['m', 'n']),
      stockTransfer('y', 't', '100', ['m', 'o']),
      ...split,
      ...Object.entries(quantities).map(([id, quantity]) =>
        stock(id, { stakeholder_id: 'bob', date: split.length > 0 ? LATER : D, quantity })
      ),
    ]);

  it('may each deliver no more than they sold to certificates of their own', () => {
    expect(partly({ m: '50', n: '100', o: '50' })).toEqual(['successor_shared?']);
    expect(partly({ m: '50', n: '125', o: '25' })).toEqual(['transfer_results', 'successor_shared?']);
    expect(partly({ m: '50', n: '25', o: '125' })).toEqual(['transfer_results', 'successor_shared?']);
    // They are named once when together they deliver too much as well.
    expect(partly({ m: '50', n: '125', o: '50' })).toEqual(['transfer_results', 'successor_shared?']);
    // A certificate may be from after a split.
    const errors = (n: string, o: string) =>
      partly({ m: '100', n, o }, forward).filter((finding) => !finding.endsWith('?'));
    expect(errors('200', '100')).toEqual([]);
    expect(errors('250', '50')).toEqual(['transfer_results']);
  });

  it('may deliver those in the units after a split', () => {
    const late = { between: forward, date: LATER };
    const errors = (quantities: string[], options: Crossed) =>
      crossed(quantities, options).filter((rule) => !rule.endsWith('?'));
    expect(errors(['300', '100'], late)).toEqual([]);
    expect(errors(['150', '50'], late)).toEqual([]);
    expect(errors(['300', '101'], late)).toEqual(['transfer_results']);
    expect(errors(['150', '49'], late)).toEqual(['transfer_results']);
  });

  it('are not added up when more than these certificates and sales belong together', () => {
    expect(crossed(['100', '50', '50'], { to: ['u2'] })).toEqual(SHARED);
    const exercise = [option('o', { stakeholder_id: 'bob' }), optionExercise('z', 'o', '100', ['u0'])];
    expect(crossed(['200', '100'], { between: exercise })).toEqual(SHARED);
  });
});

describe('what the trigger of a warrant or convertible delivers', () => {
  const preferred = stockClass('preferred', { class_type: 'PREFERRED' });
  const [first, second] = [exerciseTrigger('t1'), exerciseTrigger('t2', 'preferred')];
  const exercised = (trigger: string, result: OcfJson) =>
    findings([
      preferred,
      warrant('w', { exercise_triggers: [first, second] }),
      tx('TX_WARRANT_EXERCISE', 'x', { security_id: 'w', trigger_id: trigger, resulting_security_ids: ['s'] }),
      stock('s', { date: D, ...result }),
    ]);
  const converted = (toClassId: string | undefined) =>
    findings([
      preferred,
      safe('c', { conversion_triggers: [safeTrigger('c1', toClassId)] }),
      tx('TX_CONVERTIBLE_CONVERSION', 'x', {
        security_id: 'c',
        trigger_id: 'c1',
        reason_text: 'Round',
        resulting_security_ids: ['s'],
      }),
      stock('s', { date: D }),
    ]);

  it('is stock of the class that the trigger names', () => {
    expect(exercised('t1', {})).toEqual([]);
    expect(exercised('t2', { stock_class_id: 'preferred' })).toEqual([]);
    expect(exercised('t2', {})).toEqual(['output_other_class?']);
    expect(converted('common')).toEqual([]);
    expect(converted(undefined)).toEqual([]);
    expect(converted('preferred')).toEqual(['output_other_class?']);
  });

  it('belongs to the holder', () => {
    expect(exercised('t1', { stakeholder_id: 'bob' })).toEqual(['output_other_holder?']);
  });
});

describe('warrants', () => {
  const exercised = (delivered: string, fields: OcfJson = {}, between: OcfJson[] = []) =>
    findings([
      warrant('w', fields),
      ...between,
      tx('TX_WARRANT_EXERCISE', 'x', {
        security_id: 'w',
        trigger_id: 't1',
        resulting_security_ids: ['s'],
        date: LATER,
      }),
      stock('s', { date: LATER, quantity: delivered }),
    ]);

  it('deliver no more than a fixed quantity, scaled by splits', () => {
    expect(exercised('200', {}, forward)).toEqual([]);
    expect(exercised('201', {}, forward)).toEqual(['warrant_results_exceed']);
    expect(exercised('500', { quantity_source: 'MACHINE_ESTIMATED' })).toEqual([]);
    expect(exercised('500', { quantity: undefined, quantity_source: undefined })).toEqual([]);
  });

  it('compare the day of an exercise only with a trigger that has dates', () => {
    const inRange = { ...exerciseTrigger('t1'), type: 'ELECTIVE_IN_RANGE', start_date: D, end_date: LATER };
    expect(exercised('100', { exercise_triggers: [inRange] })).toEqual([]);
    expect(exercised('100', { exercise_triggers: [{ ...inRange, end_date: '2021-12-31' }] })).toEqual([
      'trigger_outside_range',
    ]);
  });
});

describe('expiration', () => {
  const leave = (id: string, status: string, date: string) =>
    tx('CE_STAKEHOLDER_STATUS', id, { stakeholder_id: 'alice', new_status: status, date });
  const window = (period: number, unit = 'MONTHS', reason = 'VOLUNTARY_OTHER') => ({
    reason,
    period,
    period_type: unit,
  });
  const exercisedAfter = (windows: OcfJson[], statuses: OcfJson[]) =>
    findings([
      option('o', { termination_exercise_windows: windows }),
      ...statuses,
      optionExercise('x', 'o', '100', ['s'], { date: '2021-03-01' }),
      stock('s', { date: '2021-03-01' }),
    ]);

  it('counts a window from the termination, to the last day of a shorter month', () => {
    expect(addPeriod('2020-11-30', 3, 'MONTHS')).toBe('2021-02-28');
    expect(addPeriod('2020-02-29', 1, 'YEARS')).toBe('2021-02-28');
    expect(addPeriod('2020-12-31', 60, 'DAYS')).toBe('2021-03-01');
    const left = [leave('a', 'TERMINATION_VOLUNTARY_OTHER', '2020-11-30')];
    expect(exercisedAfter([window(3)], left)).toEqual(['exercise_after_termination_window?']);
    expect(exercisedAfter([window(91, 'DAYS')], left)).toEqual([]);
    expect(exercisedAfter([window(1), window(4)], left)).toEqual([]);
    expect(exercisedAfter([window(1, 'MONTHS', 'INVOLUNTARY_DEATH')], left)).toEqual([]);
  });

  it('derives no window from a period that is no number', () => {
    const left = [leave('a', 'TERMINATION_VOLUNTARY_OTHER', '2020-11-30')];
    for (const period of [null, '3', [3], {}]) {
      expect(exercisedAfter([{ ...window(3), period }], left)).toEqual(['schema_violation']);
    }
  });

  it('forgets a termination when the holder returns', () => {
    const left = leave('a', 'TERMINATION_VOLUNTARY_OTHER', '2020-02-01');
    expect(exercisedAfter([window(3)], [left, leave('b', 'ACTIVE', '2020-04-01')])).toEqual([]);
  });

  it('has no window from a day with two statuses, whatever their ids', () => {
    for (const [a, b] of ['ab', 'ba']) {
      const statuses = [leave(a!, 'TERMINATION_VOLUNTARY_OTHER', '2020-02-01'), leave(b!, 'ACTIVE', '2020-02-01')];
      expect(exercisedAfter([window(3)], statuses)).toEqual(['status_conflict?']);
    }
  });

  it('has no window from before the grant, unless the grant is the balance of an earlier one', () => {
    const windows = { termination_exercise_windows: [window(1)] };
    const left = leave('a', 'TERMINATION_VOLUNTARY_OTHER', '2020-02-01');
    const exercised = (id: string, quantity: string) => [
      optionExercise('x', id, quantity, ['s'], { date: '2021-03-01' }),
      stock('s', { date: '2021-03-01', quantity }),
    ];
    expect(findings([left, option('o', { ...windows, date: '2020-06-01' }), ...exercised('o', '100')])).toEqual([]);
    expect(
      findings([
        option('o', windows),
        left,
        optionCancellation('c', 'o', '40', { date: '2020-02-05', balance_security_id: 'p' }),
        option('p', { ...windows, date: '2020-02-05', quantity: '60' }),
        ...exercised('p', '60'),
      ])
    ).toEqual(['exercise_after_termination_window?']);
  });

  it('is only checked for remainders on a given day', () => {
    const history = [option('o', { expiration_date: D }), warrant('w', { warrant_expiration_date: D })];
    expect(findings(history)).toEqual([]);
    expect(findings(history, { asOf: D })).toEqual([]);
    expect(findings(history, { asOf: '2021-01-02' })).toEqual(['expired_outstanding?', 'expired_outstanding?']);
    expect(
      findings([option('o', { expiration_date: D }), optionCancellation('x', 'o', '100')], { asOf: LATER })
    ).toEqual([]);
  });

  it('is not met by a warrant exercise after the given day', () => {
    const exercised = (date: string, asOf: string) =>
      findings(
        [
          warrant('w', { warrant_expiration_date: D }),
          tx('TX_WARRANT_EXERCISE', 'x', {
            security_id: 'w',
            trigger_id: 't1',
            resulting_security_ids: ['s'],
            date,
          }),
          stock('s', { date }),
        ],
        { asOf }
      );
    const late = ['exercise_after_expiration?'];
    const future = ['transaction_after_as_of?', 'transaction_after_as_of?'];
    expect(exercised(LATER, '2021-12-31').sort()).toEqual([...late, 'expired_outstanding?', ...future].sort());
    // Nobody can tell what these leave.
    expect(exercised(LATER, LATER)).toEqual(late);
    expect(exercised(D, LATER)).toEqual([]);
  });

  it('may already have passed for a transferred security', () => {
    expect(
      findings([
        warrant('w', { warrant_expiration_date: D }),
        tx('TX_WARRANT_TRANSFER', 'x', {
          security_id: 'w',
          quantity: '100',
          resulting_security_ids: ['v'],
          date: LATER,
        }),
        warrant('v', { date: LATER, stakeholder_id: 'bob', warrant_expiration_date: D }),
      ])
    ).toEqual([]);
  });
});

describe('a custom id', () => {
  const again = (
    family: (id: string, fields: OcfJson) => OcfJson,
    first: OcfJson[],
    date: string,
    fields: OcfJson = {}
  ) => findings([family('a', { custom_id: 'N', ...fields }), ...first, family('b', { custom_id: 'N', date })]);
  const exercise = (id: string, quantity: string, date: string) => [
    optionExercise(id, 'a', quantity, [`s-${id}`], { date }),
    stock(`s-${id}`, { date, quantity }),
  ];
  const DUPLICATE = ['duplicate_custom_id?'];

  it('may be used again once its grant is exercised in full, even on that day', () => {
    const full = [...exercise('x', '40', '2020-06-01'), ...exercise('y', '60', D)];
    expect(again(option, full, '2020-12-31')).toEqual(DUPLICATE);
    expect(again(option, full, D)).toEqual([]);
    expect(again(option, full, LATER)).toEqual([]);
    expect(again(option, exercise('x', '99', D), LATER)).toEqual(DUPLICATE);
    expect(again(option, [], LATER)).toEqual(DUPLICATE);
  });

  it('may be used again once its units are released in full', () => {
    const release = (quantity: string) => [
      tx('TX_EQUITY_COMPENSATION_RELEASE', 'x', {
        security_id: 'a',
        quantity,
        release_price: usd('1'),
        settlement_date: D,
        resulting_security_ids: ['s'],
      }),
      stock('s', { date: D, quantity }),
    ];
    const units = { compensation_type: 'RSU', exercise_price: undefined };
    expect(again(option, release('100'), D, units)).toEqual([]);
    expect(again(option, release('60'), LATER, units)).toEqual(DUPLICATE);
  });

  it('is in use as long as what splits have made of its grant', () => {
    const split = [stockSplit('split', '2', '1', { date: '2020-12-01' }), authorize('auth', '20000000')];
    expect(again(option, [...split, ...exercise('x', '200', D)], D)).toEqual([]);
    expect(again(option, [...split, ...exercise('x', '100', D)], D)).toEqual(DUPLICATE);
    // 101 shares become 50.5, which were rounded.
    const reverse = [stockSplit('split', '1', '2', { date: '2020-06-01' })];
    expect(again(option, [...reverse, ...exercise('x', '50', D)], D, { quantity: '101' })).not.toContain(DUPLICATE[0]);
  });

  it('may be used again after a warrant exercise, which can have taken all of it', () => {
    const exercised = [
      tx('TX_WARRANT_EXERCISE', 'x', { security_id: 'a', trigger_id: 't1', resulting_security_ids: ['s'] }),
      stock('s', { date: D }),
    ];
    expect(again(warrant, exercised, D)).toEqual([]);
    expect(again(warrant, exercised, '2020-12-31')).toEqual(DUPLICATE);
    const rest = tx('TX_WARRANT_CANCELLATION', 'y', {
      security_id: 'a',
      quantity: '10',
      reason_text: 'Lapsed',
      date: LATER,
    });
    expect(again(warrant, [...exercised, rest], D)).toEqual([...DUPLICATE, 'warrant_used_after_full_exercise?']);
  });

  it('may pass on within a day, whatever the names of the securities', () => {
    for (const [first, second] of [
      ['a', 'b'],
      ['b', 'a'],
    ] as const) {
      const issued = [first, second].map((id) => stock(id, { date: D, custom_id: 'N' }));
      const reissued = tx('TX_STOCK_REISSUANCE', 'x', { security_id: first, resulting_security_ids: [second] });
      expect(findings([...issued, reissued])).toEqual(['probable_duplicate_record?']);
    }
  });
});

describe('share numbers', () => {
  const numbers = (...ranges: Array<[start: number, end: number]>): OcfJson => ({
    quantity: `${ranges.reduce((sum, [start, end]) => sum + end - start + 1, 0)}`,
    share_numbers_issued: ranges.map(([start, end]) => ({
      starting_share_number: `${start}`,
      ending_share_number: `${end}`,
    })),
  });

  it('may be used again once their lot has ended, even on that day', () => {
    const history = (date: string) =>
      findings([
        stock('s', numbers([1, 100])),
        tx('TX_STOCK_CANCELLATION', 'x', { security_id: 's', quantity: '100', reason_text: 'Void' }),
        stock('t', { ...numbers([1, 100]), date }),
      ]);
    expect(history(D)).toEqual([]);
    expect(history('2020-12-31')).toEqual(['share_numbers_reused?']);
  });

  it('are new after a split, for the lot and for its successors', () => {
    expect(
      findings([
        stock('s', numbers([1, 100])),
        ...forward,
        stock('t', { ...numbers([1, 100]), date: LATER }),
        stockTransfer('x', 's', '200', ['u'], { date: LATER }),
        stock('u', { ...numbers([1001, 1200]), date: LATER, stakeholder_id: 'bob' }),
      ])
    ).toEqual([]);
  });

  it('of successors may lie across adjacent ranges of the source', () => {
    expect(
      findings([
        stock('s', numbers([1, 50], [51, 100])),
        stockTransfer('x', 's', '20', ['t'], { balance_security_id: 'b' }),
        stock('t', { ...numbers([41, 60]), date: D, stakeholder_id: 'bob' }),
        stock('b', { ...numbers([1, 40], [61, 100]), date: D }),
      ])
    ).toEqual([]);
  });

  it('are compared with a lot that has a finding itself, as long as that is outstanding', () => {
    const history = (endOfT: string) =>
      validateOcfBook([
        ...definitions(),
        stock('s', numbers([1, 100])),
        stock('t', { ...numbers([51, 150]), date: '2020-02-01' }),
        stockCancellation('x', 's', '100', { date: '2020-03-01' }),
        stockCancellation('y', 't', '100', { date: endOfT }),
        stock('u', { ...numbers([120, 150]), date: '2020-04-01' }),
      ]).violations.map(({ rule, securityIds }) => [rule, ...securityIds]);
    expect(history('2020-04-01')).toEqual([['share_numbers_reused', 't', 's']]);
    expect(history('2020-04-02')).toEqual([
      ['share_numbers_reused', 't', 's'],
      ['share_numbers_reused', 'u', 't'],
    ]);
  });

  describe('of one certificate for several transfers', () => {
    const joined = (result: OcfJson, others: OcfJson[] = []) =>
      findings([
        stock('s', numbers([1, 100])),
        stockTransfer('x', 's', '100', ['m']),
        stock('m', { date: D, stakeholder_id: 'bob', ...result }),
        ...(others.length > 0 ? others : [stock('t', numbers([101, 200])), stockTransfer('y', 't', '100', ['m'])]),
      ]).filter((rule) => rule !== 'successor_shared?');

    it('come from all the sources together', () => {
      expect(joined(numbers([1, 200]))).toEqual([]);
      expect(joined(numbers([1, 100], [101, 200]))).toEqual([]);
      expect(joined(numbers([2, 201]))).toEqual(['successor_share_numbers?', 'successor_share_numbers?']);
      expect(joined({ quantity: '200' })).toEqual(['share_numbers_lost?', 'share_numbers_lost?']);
    });

    it('may be new when a source has none, another event had a part in it or a split came between', () => {
      const all = numbers([1, 200]);
      expect(joined(all, [stock('t'), stockTransfer('y', 't', '100', ['m'])])).toEqual([]);
      expect(joined(all, [option('t'), optionExercise('y', 't', '100', ['m'], { date: D })])).not.toContain(
        'successor_share_numbers?'
      );
      expect(
        joined({ ...numbers([1, 100], [1001, 1050]) }, [
          stock('t', { ...numbers([101, 200]), date: '2019-01-01' }),
          stockSplit('split', '1', '2', { date: '2019-06-01' }),
          stockTransfer('y', 't', '50', ['m']),
        ])
      ).toEqual([]);
    });

    it('do not excuse a balance, which has only its own source', () => {
      expect(
        joined(numbers([1, 160]), [
          stock('t', numbers([101, 200])),
          stockTransfer('y', 't', '60', ['m'], { balance_security_id: 'b' }),
          stock('b', { ...numbers([61, 100]), date: D }),
        ])
      ).toEqual(expect.arrayContaining(['successor_share_numbers?']));
    });
  });

  it('are compared between all lots of a class as a direct comparison would', () => {
    // A fixed linear congruential generator, so that every run has the same lots.
    let seed = 7;
    const random = (limit: number): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return Math.floor((seed / 2_147_483_648) * limit);
    };
    const day = (index: number) => `2020-01-${`${index + 1}`.padStart(2, '0')}`;
    for (let round = 0; round < 40; round += 1) {
      const lots = Array.from({ length: 25 }, (_, index) => {
        const [start, from] = [1 + random(200), random(28)];
        return { id: `s${index}`, start, end: start + random(20), from, to: from + 1 + random(20) };
      });
      const history = lots.flatMap(({ id, start, end, from, to }) => [
        stock(id, { ...numbers([start, end]), date: day(from) }),
        ...(to > 27
          ? []
          : [
              tx('TX_STOCK_CANCELLATION', `x-${id}`, {
                security_id: id,
                quantity: `${end - start + 1}`,
                reason_text: 'Void',
                date: day(to),
              }),
            ]),
      ]);
      const reused = validateOcfBook([...history], { scope: 'partial' }).violations.filter(
        ({ rule }) => rule === 'share_numbers_reused'
      );
      const together = (a: (typeof lots)[number], b: (typeof lots)[number]) =>
        a.id !== b.id && a.start <= b.end && b.start <= a.end && a.from < b.to && b.from < a.to;
      const isPair = ([a, b]: readonly string[]) => {
        const [first, second] = [lots.find(({ id }) => id === a), lots.find(({ id }) => id === b)];
        return first !== undefined && second !== undefined && together(first, second);
      };
      // Every finding is a true overlap, and with the lots found taken away none is left.
      expect(reused.every(({ securityIds }) => isPair(securityIds))).toBe(true);
      const found = new Set(reused.map(({ securityIds }) => securityIds[0]));
      const rest = lots.filter(({ id }) => !found.has(id));
      expect(rest.some((a) => rest.some((b) => together(a, b)))).toBe(false);
      // A lot is found whenever an earlier one still has a number of it, whether that one is found too or not.
      const missed = lots.filter((a) => !found.has(a.id) && lots.some((b) => b.from < a.from && together(a, b)));
      expect(missed).toEqual([]);
    }
  });
});

describe('currencies', () => {
  it('may differ between securities, and for the par value', () => {
    const lots = Array.from({ length: 10 }, (_, index) => stock(`s${index}`));
    const [, ...others] = lots;
    expect(findings([...lots, stock('t', { share_price: eur('1') }), stock('u', { share_price: eur('1') })])).toEqual(
      []
    );
    expect(findings([...lots, stockClass('b', { par_value: eur('0.01') })])).toEqual([]);
    expect(findings([...lots, stock('t', { share_price: eur('1') })])).toEqual(['book_currency_outlier?']);
    // With few priced records one of its own currency says nothing.
    expect(findings([...others.slice(1), stock('t', { share_price: eur('1') })])).toEqual([]);
  });
});

describe('dates', () => {
  it('allow stockholders a year to approve what a plan granted', () => {
    const approved = (field: string, date: string) => findings([option('o', { [field]: date })]);
    expect(approved('stockholder_approval_date', '2021-01-01')).toEqual([]);
    expect(approved('stockholder_approval_date', '2021-01-02')).toEqual(['approval_after_transaction?']);
    expect(approved('board_approval_date', '2020-01-02')).toEqual(['approval_after_transaction?']);
  });

  it('are compared with a given day, which must be a date', () => {
    const history = [stock('s', { date: LATER, vestings: [{ date: '2030-01-01', amount: '100' }] })];
    expect(findings(history, { asOf: LATER })).toEqual([]);
    expect(findings(history, { asOf: '2021-12-31' })).toEqual(['transaction_after_as_of?']);
    for (const asOf of ['today', '2021-02-30', '']) {
      expect(() => validateOcfBook([], { asOf })).toThrow(OcpValidationError);
    }
  });

  it('may be old for the formation of the issuer only', () => {
    const dated = (date: string) => findings([stockClass('b', { board_approval_date: date })]);
    expect(dated('1900-01-01')).toEqual([]);
    expect(dated('1899-12-31')).toEqual(['implausible_year?']);
    const [first, ...others] = [
      {
        object_type: 'ISSUER',
        id: 'issuer',
        legal_name: 'Old Inc.',
        formation_date: '1850-01-01',
        country_of_formation: 'US',
      },
      stakeholder('alice'),
    ];
    expect(validateOcfBook([first, ...others]).violations).toEqual([]);
  });
});

describe('what the ledger does not keep', () => {
  it.each<[string, OcfJson, string, RegExp]>([
    [
      'an empty comment',
      stock('s', { comments: ['', 'Paid', ''] }),
      'TX_STOCK_ISSUANCE:iss-s/comments[0,2]',
      /empty text in comments\[0,2\]$/,
    ],
    [
      'an empty optional text',
      stakeholder('carol', { name: { legal_name: 'Carol', first_name: '' } }),
      'STAKEHOLDER:carol/name.first_name',
      /empty text in name.first_name$/,
    ],
    [
      'an empty optional reference, which counts as none',
      stock('s', { vesting_terms_id: '' }),
      'TX_STOCK_ISSUANCE:iss-s/vesting_terms_id',
      /ledger does not keep/,
    ],
  ])('is reported: %s', (_name, record, subject, message) => {
    expect(validateOcfBook([...definitions(), record]).violations).toMatchObject([
      { severity: 'warning', subject, message: expect.stringMatching(message) },
    ]);
  });

  it.each<[string, OcfJson, OcfBookRuleId]>([
    [
      'an international option',
      option('o', { option_grant_type: 'INTL', compensation_type: 'OPTION_NSO' }),
      'option_grant_type_conflict',
    ],
    [
      'a vesting of zero',
      stock('s', {
        vestings: [
          { date: D, amount: '100' },
          { date: D, amount: '0' },
        ],
      }),
      'zero_vesting_amount',
    ],
  ])('is not %s: that is reported without a word about the ledger', (_name, record, rule) => {
    const { violations } = validateOcfBook([...definitions(), record]);
    expect(violations).toMatchObject([{ severity: 'warning', rule }]);
    expect(violations[0]?.message).not.toMatch(/ledger/);
  });

  it('is not a relationship that its list lacks, which contradicts the list', () => {
    const beside = (current_relationships: string[]) =>
      validateOcfBook([
        ...definitions(),
        stakeholder('carol', { current_relationship: 'ADVISOR', current_relationships }),
      ]).violations;
    expect(beside([])).toMatchObject([
      { rule: 'relationship_conflict', severity: 'warning', message: expect.stringMatching(/ledger keeps ADVISOR$/) },
    ]);
    expect(beside(['FOUNDER'])).toMatchObject([
      { rule: 'relationship_conflict', severity: 'warning', message: expect.stringMatching(/ledger keeps both$/) },
    ]);
  });

  it('is not an empty text that OCF requires, which is reported all the same', () => {
    const right = {
      type: 'WARRANT_CONVERSION_RIGHT',
      conversion_mechanism: { type: 'CUSTOM_CONVERSION', custom_conversion_description: '' },
    };
    const warranted = {
      object_type: 'TX_WARRANT_ISSUANCE',
      id: 'iss-w',
      date: D,
      security_id: 'w',
      custom_id: 'W-1',
      stakeholder_id: 'alice',
      security_law_exemptions: [],
      purchase_price: { amount: '1', currency: 'USD' },
      exercise_triggers: [
        {
          type: 'ELECTIVE_ON_CONDITION',
          trigger_id: '',
          trigger_condition: '',
          trigger_description: '',
          conversion_right: right,
        },
      ],
    };
    const place = 'TX_WARRANT_ISSUANCE:iss-w has an empty text in exercise_triggers[0]';
    const { violations } = validateOcfBook([...definitions(), warranted]);
    expect(violations.map(({ rule }) => rule)).toEqual(violations.map(() => 'empty_text'));
    expect(violations.map(({ message }) => message).sort()).toEqual([
      `${place}.conversion_right.conversion_mechanism.custom_conversion_description`,
      `${place}.trigger_condition`,
      `${place}.trigger_description`,
      `${place}.trigger_id`,
    ]);
  });

  it('is not the empty name of a financing', () => {
    const nameless = { object_type: 'FINANCING', id: 'f', name: '', date: D, issuance_ids: ['iss-s'] };
    expect(findings([stock('s'), nameless])).toEqual([]);
  });

  it('is not what it does keep', () => {
    const kept = [
      stock('s', { comments: [' ', 'Paid'], vestings: [{ date: D, amount: '100' }] }),
      option('o', { option_grant_type: 'NSO' }),
      stakeholder('carol', { current_relationship: 'ADVISOR' }),
      stakeholder('dave', { current_relationship: 'ADVISOR', current_relationships: ['FOUNDER', 'ADVISOR'] }),
    ];
    expect(findings(kept)).toEqual([]);
  });
});

describe('contradicting fields', () => {
  it('accept every pair that agrees', () => {
    const grant = (fields: OcfJson) => findings([option('o', fields)]);
    expect(grant({ option_grant_type: 'ISO', compensation_type: 'OPTION_ISO' })).toEqual([]);
    expect(grant({ option_grant_type: 'INTL', compensation_type: 'OPTION' })).toEqual([]);
  });
});
