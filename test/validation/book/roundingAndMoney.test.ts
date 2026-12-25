import { findings } from './bookFindings';
import { ratioMechanism, ratioRight, safe, stock, stockClass, tx, usd, type OcfJson } from './bookFixtures';

/** What a conversion may give when the class rounds one way, and what is left of a convertible. */

const D = '2021-01-01';
const LATER = '2022-01-01';

describe('a conversion at a ratio that rounds one way', () => {
  const converted = (rounding: string, result: string): string[] =>
    findings([
      stockClass('preferred', {
        class_type: 'PREFERRED',
        default_id_prefix: 'PS-',
        conversion_rights: [
          {
            ...ratioRight('common'),
            conversion_mechanism: {
              ...ratioMechanism({ numerator: '1', denominator: '2' }),
              rounding_type: rounding,
            },
          },
        ],
      }),
      stock('s', { stock_class_id: 'preferred', quantity: '101' }),
      tx('TX_STOCK_CONVERSION', 'x', {
        security_id: 's',
        quantity_converted: '101',
        resulting_security_ids: ['r'],
        date: D,
      }),
      stock('r', { date: D, quantity: result }),
    ]).filter((rule) => rule === 'stock_conversion_ratio?');

  it.each([
    ['FLOOR', '50', '51'],
    ['CEILING', '51', '50'],
  ])('takes only the side it rounds to: %s', (rounding, right, wrong) => {
    expect(converted(rounding, right)).toEqual([]);
    expect(converted(rounding, wrong)).not.toEqual([]);
  });

  it('takes either side otherwise, within one share for each certificate', () => {
    expect(converted('NORMAL', '51')).toEqual([]);
    expect(converted('NORMAL', '48')).not.toEqual([]);
  });
});

describe('the balance of a convertible', () => {
  const left = (balance: string, conversion: OcfJson = {}): string[] =>
    findings([
      safe('s', { investment_amount: usd('100') }),
      tx('TX_CONVERTIBLE_CONVERSION', 'x', {
        security_id: 's',
        reason_text: 'Round',
        trigger_id: 'c1',
        resulting_security_ids: ['r'],
        balance_security_id: 'b',
        date: LATER,
        ...conversion,
      }),
      stock('r', { date: LATER, quantity: '10' }),
      safe('b', { date: LATER, investment_amount: usd(balance) }),
    ]);

  it('is less than what was invested', () => {
    expect(left('60')).toEqual([]);
    expect(left('500')).not.toEqual([]);
  });
});
