import { validateOcfBook } from '../../../src';
import { findings } from './bookFindings';
import {
  definitions,
  option,
  optionCancellation,
  optionExercise,
  poolReturn,
  safe,
  safeTrigger,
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
  type OcfJson,
} from './bookFixtures';

const D = '2021-01-01';
const NEXT = '2021-06-01';
const LATER = '2022-01-01';
const LAST = '2023-01-01';
const PARTIAL = 'partial_without_balance?';
/** The same for a lot of stock, which the register ends with its event. */
const STOCK_PARTIAL = 'stock_partial_without_balance';

const of300 = { quantity: '300' };
const cancelWarrant = (id: string, from: string, quantity: string, fields: OcfJson = {}): OcfJson =>
  tx('TX_WARRANT_CANCELLATION', id, { security_id: from, quantity, reason_text: 'Lapsed', ...fields });
const cancelSafe = (id: string, from: string, amount: string, fields: OcfJson = {}): OcfJson =>
  tx('TX_CONVERTIBLE_CANCELLATION', id, { security_id: from, amount: usd(amount), reason_text: 'Repaid', ...fields });
const repurchase = (id: string, from: string, quantity: string, fields: OcfJson = {}): OcfJson =>
  tx('TX_STOCK_REPURCHASE', id, { security_id: from, quantity, price: usd('1'), ...fields });
const release = (id: string, from: string, quantity: string, to: string, fields: OcfJson = {}): OcfJson =>
  tx('TX_EQUITY_COMPENSATION_RELEASE', id, {
    settlement_date: fields.date ?? D,
    security_id: from,
    quantity,
    resulting_security_ids: [to],
    release_price: usd('1'),
    ...fields,
  });

describe('an event that takes part of a security and names no balance', () => {
  type Take = (id: string, quantity: string, date: string) => OcfJson[];
  const bob = { stakeholder_id: 'bob' };
  const preferred = stockClass('preferred', { class_type: 'PREFERRED' });

  it.each<[string, OcfJson[], Take]>([
    [
      'stock cancellation',
      [stock('s', of300)],
      (id, quantity, date) => [stockCancellation(id, 's', quantity, { date })],
    ],
    ['repurchase', [stock('s', of300)], (id, quantity, date) => [repurchase(id, 's', quantity, { date })]],
    [
      'stock transfer',
      [stock('s', of300)],
      (id, quantity, date) => [
        stockTransfer(id, 's', quantity, [`to-${id}`], { date }),
        stock(`to-${id}`, { ...bob, date, quantity }),
      ],
    ],
    [
      'stock conversion',
      [preferred, stock('s', { ...of300, stock_class_id: 'preferred' })],
      (id, quantity, date) => [
        tx('TX_STOCK_CONVERSION', id, {
          security_id: 's',
          quantity_converted: quantity,
          resulting_security_ids: [`to-${id}`],
          date,
        }),
        stock(`to-${id}`, { date, quantity }),
      ],
    ],
    [
      'equity compensation cancellation',
      [option('s', of300)],
      (id, quantity, date) => [optionCancellation(id, 's', quantity, { date })],
    ],
    [
      'warrant cancellation',
      [warrant('s', of300)],
      (id, quantity, date) => [cancelWarrant(id, 's', quantity, { date })],
    ],
    [
      'convertible cancellation',
      [safe('s', { investment_amount: usd('300') })],
      (id, quantity, date) => [cancelSafe(id, 's', quantity, { date })],
    ],
  ])('leaves the rest in the same security: %s', (name, issued, take) => {
    // Only what is said of the source counts here.
    const left = (...events: OcfJson[][]) =>
      findings([...issued, ...events.flat()]).filter(
        (rule) => !rule.startsWith('stock_class_conversion') && !rule.startsWith('class_not_convertible')
      );
    // As before, more than a warrant holds may come from its terms.
    const tooMany = name.startsWith('warrant') ? 'quantity_mismatch_uncertain?' : 'overdraw';
    const first = take('x', '100', D);
    const partial = issued.some(({ object_type: type }) => type === 'TX_STOCK_ISSUANCE') ? STOCK_PARTIAL : PARTIAL;
    expect(left(first)).toContain(partial);
    expect(left(first).filter((rule) => rule !== partial && !rule.endsWith('?'))).toEqual(
      left(take('x', '300', D)).filter((rule) => !rule.endsWith('?'))
    );

    const errors = (...events: OcfJson[][]) => {
      const known = new Set(left(first));
      return left(...events).filter((rule) => !known.has(rule));
    };
    expect(errors(first, take('y', '200', NEXT))).toEqual([]);
    expect(errors(first, take('y', '50', NEXT), take('z', '150', LATER))).toEqual([]);
    expect(errors(first, take('y', '201', NEXT))).toEqual([tooMany]);
    expect(errors(first, take('y', '50', NEXT), take('z', '151', LATER))).toEqual([tooMany]);
    expect(errors(first, take('y', '200', NEXT), take('z', '1', LATER))).toEqual(['two_terminal_events']);
  });

  it('says how much is left', () => {
    const { violations, ok } = validateOcfBook([
      ...definitions(),
      stock('s', of300),
      stockCancellation('x', 's', '100'),
      stockCancellation('y', 's', '250', { date: LATER }),
    ]);
    expect(ok).toBe(false);
    expect(violations).toMatchObject([
      {
        rule: 'stock_partial_without_balance',
        severity: 'error',
        recordIds: ['x'],
        details: { expected: '300', actual: '100', remainder: '200' },
        message: expect.stringContaining('no balance security for the other 200') as unknown,
      },
      { rule: 'overdraw', recordIds: ['y'], details: { expected: '200', actual: '250' } },
    ]);
    expect(violations[1]?.causedBy?.rule).toBe(STOCK_PARTIAL);
  });

  it('may be on the same day as others, in any order', () => {
    const events = [stockCancellation('x', 's', '100'), stockCancellation('y', 's', '150')];
    const named = [
      stockCancellation('z', 's', '20', { balance_security_id: 'b' }),
      stock('b', { date: D, quantity: '30' }),
    ];
    for (const day of [events, [...events].reverse()]) {
      expect(findings([stock('s', of300), ...day])).toEqual([STOCK_PARTIAL, STOCK_PARTIAL]);
      expect(findings([stock('s', of300), ...named, ...day])).toEqual([STOCK_PARTIAL, STOCK_PARTIAL]);
      expect(findings([stock('s', { quantity: '249' }), ...day])).toEqual([STOCK_PARTIAL, 'overdraw']);
    }
    // What takes the rest without saying how much comes last.
    const reissued = [
      tx('TX_STOCK_REISSUANCE', 'a', { security_id: 's', resulting_security_ids: ['r'] }),
      stock('r', { date: D, quantity: '50' }),
    ];
    expect(findings([stock('s', of300), ...reissued, ...events])).toEqual([STOCK_PARTIAL, STOCK_PARTIAL]);
    expect(findings([stock('s', { quantity: '301' }), ...reissued, ...events])).toEqual([
      STOCK_PARTIAL,
      STOCK_PARTIAL,
      'reissuance_sum',
    ]);
  });

  it('leaves its rest to the splits that follow', () => {
    const history = (taken: string) =>
      findings([
        option('o', of300),
        optionCancellation('x', 'o', '100'),
        stockSplit('split', '2', '1', { date: NEXT }),
        optionCancellation('y', 'o', '50', { date: LATER }),
        optionCancellation('z', 'o', taken, { date: LAST }),
      ]).filter((rule) => !rule.startsWith('split_without'));
    expect(history('350')).toEqual([PARTIAL, PARTIAL]);
    expect(history('351')).toEqual(['overdraw', PARTIAL, PARTIAL]);
  });

  it('may be mixed with exercises and releases', () => {
    const exercise = (id: string, quantity: string, date: string) => [
      optionExercise(id, 'o', quantity, [`s-${id}`], { date }),
      stock(`s-${id}`, { date, quantity }),
    ];
    const history = (last: string) =>
      findings([
        option('o', of300),
        ...exercise('x', '50', D),
        optionCancellation('y', 'o', '100', { date: D }),
        ...exercise('z', last, LATER),
      ]);
    expect(history('150')).toEqual([PARTIAL]);
    expect(history('151')).toEqual(['overdraw', PARTIAL]);
    expect(findings([option('o'), optionCancellation('x', 'o', '100'), ...exercise('y', '1', LATER)])).toEqual([
      'event_after_end',
    ]);

    // Performance units may pay out any number, but no more can be cancelled than their target.
    const units = (cancelled: string) =>
      findings([
        option('o', { ...of300, compensation_type: 'RSU', exercise_price: undefined }),
        optionCancellation('c', 'o', '100'),
        release('r', 'o', '50', 's', { date: NEXT }),
        stock('s', { date: NEXT, quantity: '50' }),
        optionCancellation('y', 'o', cancelled, { date: LATER }),
      ]).filter((rule) => rule !== PARTIAL);
    expect(units('150')).toEqual([]);
    expect(units('200')).toEqual(['quantity_mismatch_uncertain?']);
    expect(units('201')).toEqual(['overdraw']);
  });

  it('leaves the principal of a note, to which interest may be added', () => {
    const note = safe('n', {
      investment_amount: usd('300'),
      convertible_type: 'NOTE',
      conversion_triggers: [safeTrigger('c1')],
    });
    const history = (...amounts: string[]) =>
      findings([
        note,
        ...amounts.map((amount, index) => cancelSafe(`x${index}`, 'n', amount, { date: `202${index + 1}-01-01` })),
      ]).filter((rule) => rule !== PARTIAL);
    expect(history('100', '200')).toEqual([]);
    expect(history('100', '220')).toEqual(['quantity_mismatch_uncertain?']);
    // Interest may be left after the principal is gone, so this is no error.
    expect(history('100', '200', '10')).toEqual(['quantity_mismatch_uncertain?']);
  });

  it('may be a conversion, which never says how much money is left', () => {
    const safe300 = safe('s', { investment_amount: usd('300') });
    const convert = (id: string, date: string, fields: OcfJson = {}) => [
      tx('TX_CONVERTIBLE_CONVERSION', id, {
        security_id: 's',
        reason_text: 'Round',
        trigger_id: 'c1',
        quantity_converted: '500',
        resulting_security_ids: [`to-${id}`],
        date,
        ...fields,
      }),
      stock(`to-${id}`, { date, quantity: '500' }),
    ];
    const errors = (...history: OcfJson[][]) =>
      findings([safe300, ...history.flat()]).filter((rule) => !rule.endsWith('?'));
    expect(errors(convert('x', D), convert('y', NEXT), [cancelSafe('z', 's', '300', { date: LATER })])).toEqual([]);
    // But no more than the security ever held.
    expect(errors(convert('x', D), [cancelSafe('z', 's', '301', { date: LATER })])).toEqual(['two_terminal_events']);
    expect(
      errors([cancelSafe('w', 's', '100')], convert('x', NEXT), [cancelSafe('z', 's', '201', { date: LATER })])
    ).toEqual(['two_terminal_events']);

    // On one day it comes before what ends the security, whatever the ids say.
    const named = { balance_security_id: 'b' };
    const balance = safe('b', { date: D, investment_amount: usd('50') });
    for (const [first, second] of [
      ['x', 'y'],
      ['y', 'x'],
    ] as const) {
      expect(errors(convert(first, D), [cancelSafe(second, 's', '100', named), balance])).toEqual([]);
      expect(errors(convert(first, D), convert(second, D, named), [balance])).toEqual([]);
      expect(errors(convert(first, D), convert(second, D, { quantity_converted: undefined }))).toEqual([]);
    }
  });

  it('is not excused by the interest of a balance', () => {
    const note = safe('b', { date: D, investment_amount: usd('10'), convertible_type: 'NOTE' });
    const history = [safe('s'), note, cancelSafe('x', 's', '101', { balance_security_id: 'b' })];
    expect(findings(history)).toContain('overdraw');
  });

  it('left something when the security is repriced afterwards', () => {
    const reprice = tx('TX_EQUITY_COMPENSATION_REPRICING', 'z', {
      security_id: 'o',
      new_exercise_price: usd('2'),
      date: LAST,
    });
    // One share is a third of the grant after the split, or all of a grant that the split did not adjust.
    const history = (taken: string) =>
      findings([
        option('o', { quantity: '1' }),
        stockSplit('split', '3', '1', { date: NEXT }),
        optionCancellation('x', 'o', taken, { date: LATER }),
        reprice,
      ]).filter((rule) => !rule.endsWith('?'));
    expect(history('1')).toEqual([]);
    expect(history('3')).toEqual(['event_after_end']);
  });

  it('may name its own security, which is wrong but says the same', () => {
    const own = { balance_security_id: 's' };
    const rest = findings([
      stock('s', of300),
      stockCancellation('x', 's', '100', own),
      stockCancellation('y', 's', '200', { date: LATER }),
    ]);
    expect(rest).toContain('successor_is_source');
    expect(rest).not.toContain('two_terminal_events');
  });

  it('that takes nothing, or everything, is as before', () => {
    expect(findings([stock('s'), stockCancellation('x', 's', '100')])).toEqual([]);
    const again = stockCancellation('y', 's', '100', { date: LATER });
    expect(findings([stock('s'), stockCancellation('x', 's', '100'), again])).toEqual(['two_terminal_events']);
  });
});

describe('what stays in a security', () => {
  const small = (shares: string) => stockClass('b', { initial_shares_authorized: shares });
  const lot = (id: string, fields: OcfJson = {}) => stock(id, { stock_class_id: 'b', ...fields });
  const over = (history: OcfJson[]) => findings(history).filter((rule) => /over_|return_exceeds/.test(rule));

  it('counts against the authorized shares', () => {
    const history = (other: string) => [
      small('500'),
      lot('s', of300),
      stockCancellation('x', 's', '100'),
      lot('t', { quantity: other, date: LATER, stakeholder_id: 'bob' }),
    ];
    expect(over(history('300'))).toEqual([]);
    expect(over(history('301'))).toEqual(['class_over_authorized?']);
  });

  it('is counted once when an issuance looks like the balance', () => {
    const history = (authorized: string, more: OcfJson[] = []) => [
      small(authorized),
      lot('s', of300),
      stockCancellation('x', 's', '100'),
      lot('b1', { quantity: '200', date: D }),
      ...more,
    ];
    expect(findings(history('300'))).toEqual([STOCK_PARTIAL, 'unlinked_successor?']);
    const other = (quantity: string) => lot('t', { quantity, date: LATER, stakeholder_id: 'bob' });
    expect(over(history('300', [other('100')]))).toEqual([]);
    expect(over(history('300', [other('101')]))).toEqual(['class_over_authorized?']);
    // Either of the two may be the one that is used.
    for (const id of ['s', 'b1']) {
      const used = stockCancellation('y', id, '200', { date: NEXT });
      expect(findings(history('300', [used]))).toEqual([STOCK_PARTIAL, 'unlinked_successor?']);
      expect(over(history('300', [used, other('101')]))).toEqual(id === 's' ? ['class_over_authorized?'] : []);
    }
  });

  it('is rather replaced by an issuance when nothing else happens to the security', () => {
    // Both leave 200 on one day. The rest of `s` is used later, so the issuance is what stayed in `t`.
    const history = [
      small('600'),
      lot('s', of300),
      lot('t', of300),
      stockCancellation('x', 's', '100'),
      stockCancellation('y', 't', '100'),
      lot('u', { quantity: '200', date: D }),
      tx('TX_STOCK_REISSUANCE', 'z', { security_id: 's', resulting_security_ids: ['r'], date: NEXT }),
      lot('r', { quantity: '200', date: NEXT }),
      tx('TX_STOCK_CLASS_AUTHORIZED_SHARES_ADJUSTMENT', 'a', {
        stock_class_id: 'b',
        new_shares_authorized: '400',
        date: NEXT,
      }),
    ];
    const { violations } = validateOcfBook([...definitions(), ...history]);
    expect(violations.filter(({ rule }) => rule === 'class_over_authorized')).toEqual([]);
    expect(violations.filter(({ rule }) => rule === 'unlinked_successor')).toMatchObject([
      { recordIds: ['iss-u', 'y'] },
    ]);
  });

  const plan = (reserved: string) => stockPlan('small', { initial_shares_reserved: reserved });
  const grant = (id: string, fields: OcfJson = {}) => option(id, { stock_plan_id: 'small', ...fields });
  const back = (id: string, from: string, quantity: string, date = D) =>
    poolReturn(id, from, quantity, { stock_plan_id: 'small', date });

  it('counts against the plan, and what was cancelled can return', () => {
    const history = (returned: string, other: string) => [
      plan('300'),
      grant('o', of300),
      optionCancellation('x', 'o', '100'),
      back('r', 'o', returned),
      grant('p', { quantity: other, date: LATER, stakeholder_id: 'bob' }),
    ];
    expect(over(history('100', '100'))).toEqual([]);
    expect(over(history('100', '101'))).toEqual(['plan_over_reserved?']);
    // The rest is still outstanding, as with a balance that is named.
    expect(findings(history('101', '100'))).toContain('return_without_cancellation?');
    expect(over(history('301', '100'))).toEqual(['return_exceeds_released']);
  });

  it('counts against the plan once when a grant looks like the balance', () => {
    const history = (other: string, more: OcfJson[] = []) => [
      plan('300'),
      grant('o', of300),
      optionCancellation('x', 'o', '100'),
      back('r', 'o', '100'),
      grant('b', { quantity: '200', date: D }),
      grant('p', { quantity: other, date: LATER, stakeholder_id: 'bob' }),
      ...more,
    ];
    expect(over(history('100'))).toEqual([]);
    expect(over(history('101'))).toEqual(['plan_over_reserved?']);
    const returned = (id: string) => [optionCancellation('y', id, '200', { date: NEXT }), back('q', id, '200', NEXT)];
    expect(over(history('300', returned('b')))).toEqual([]);
    expect(over(history('301', returned('b')))).toEqual(['plan_over_reserved?']);
    for (const id of ['o', 'b']) expect(over(history('100', returned(id)))).toEqual([]);
  });

  it('is gone when the issuance is retracted', () => {
    const history = (other: string) => [
      plan('300'),
      stock('s', { ...of300, stock_plan_id: 'small' }),
      stockCancellation('x', 's', '100'),
      back('r', 's', '100'),
      stockRetraction('y', 's', { date: NEXT }),
      back('q', 's', '200', NEXT),
      grant('p', { quantity: other, date: LATER }),
    ];
    expect(over(history('300'))).toEqual([]);
    expect(over(history('301'))).toEqual(['plan_over_reserved?']);
  });

  it('can return after a retraction, in the units of either side of a split', () => {
    // Issued before the split of its day: 300 are 900 after it, and 450 after the second one.
    const history = (returned: string) => [
      stock('s', { quantity: '300', date: D, stock_plan_id: 'plan' }),
      stockSplit('split-1', '3', '1', { date: D }),
      stockSplit('split-2', '1', '2', { date: NEXT }),
      stockRetraction('y', 's', { date: NEXT }),
      poolReturn('r', 's', returned, { date: NEXT }),
    ];
    expect(over(history('450'))).toEqual([]);
    expect(over(history('2000'))).toEqual(['return_exceeds_released']);
  });
});
