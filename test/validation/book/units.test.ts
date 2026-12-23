import { dayNumber, parseDate } from '../../../src/validation/book/dates';
import type { BookRecord } from '../../../src/validation/book/records';
import { indexSplits } from '../../../src/validation/book/splits';
import { formatUnits, parseUnits, scaleUnits } from '../../../src/validation/book/units';

const units = (text: string): bigint => {
  const parsed = parseUnits(text);
  if (parsed === undefined) throw new Error(`Not a number: ${text}`);
  return parsed;
};

describe('units', () => {
  it.each([
    ['+007.50', '7.5'],
    ['-0.0000000001', '-0.0000000001'],
    ['-0', '0'],
    [`${'9'.repeat(60)}.1`, `${'9'.repeat(60)}.1`],
  ])('reads the OCF Numeric %s', (text, canonical) => {
    expect(formatUnits(units(text))).toBe(canonical);
  });

  it.each(['', '.5', '5.', '1e3', '1,000', ' 1', '0.00000000001', 5, null, undefined])('refuses %p', (value) => {
    expect(parseUnits(value)).toBeUndefined();
  });

  // The floor function the ledger shares with its readers: the same inputs must give the same result here.
  it.each([
    ['1000', '250', '1000', '250'],
    ['2', '1', '3', '0.6666666666'],
    ['12345678901234.5678901234', '999999999.9999999999', '1000000000', '12345678901234.5678888888'],
    ['999.9999999999', '1', '2', '499.9999999999'],
    ['0.0000000001', '1', '3', '0'],
    ['99999999999999.9999999999', '99999999999.9999999999', '100000000000', '99999999999999.9999998999'],
  ])('scales %s by %s / %s, rounding down', (quantity, numerator, denominator, result) => {
    expect(formatUnits(scaleUnits(units(quantity), units(numerator), units(denominator)))).toBe(result);
  });
});

describe('splits of one day', () => {
  const split = (id: string, numerator: string, denominator: string): BookRecord =>
    ({
      id,
      type: 'TX_STOCK_CLASS_SPLIT',
      subject: `TX_STOCK_CLASS_SPLIT:${id}`,
      date: '2024-05-01',
      data: { stock_class_id: 'c', split_ratio: { numerator, denominator } },
    }) as unknown as BookRecord;

  // The order planBook writes them in, and so the one the ledger applies
  it('are applied in the order of their ids, which changes what rounding leaves', () => {
    const left = (splits: BookRecord[]): string => {
      const ofClass = indexSplits(splits).get('c');
      return formatUnits(ofClass?.scaleBetween(units('100'), '2024-01-01', '2024-05-01') ?? 0n);
    };
    const [up, down] = [split('a', '3', '1'), split('b', '1', '3')];
    expect([left([up, down]), left([down, up])]).toEqual(['100', '100']);
    const [first, second] = [split('a', '1', '3'), split('b', '3', '1')];
    expect([left([first, second]), left([second, first])]).toEqual(['99.9999999999', '99.9999999999']);
  });
});

describe('dates', () => {
  it.each(['2020-02-29', '2000-02-29', '0001-01-01', '9999-12-31'])('reads %s', (date) => {
    expect(parseDate(date)).toBe(date);
  });

  it.each([
    '2021-02-29',
    '1900-02-29',
    '2020-13-01',
    '2020-00-10',
    '2020-04-31',
    '2020-1-1',
    '2020-01-01T00:00:00Z',
    5,
  ])('refuses %p', (value) => {
    expect(parseDate(value)).toBeUndefined();
  });

  it.each([
    ['2020-02-28', '2020-03-01', 2],
    ['2021-02-28', '2021-03-01', 1],
    ['1999-12-31', '2000-01-01', 1],
    ['1900-01-01', '2020-01-01', 43_829],
  ])('counts the days from %s to %s', (from, to, days) => {
    expect(dayNumber(to) - dayNumber(from)).toBe(days);
  });
});
