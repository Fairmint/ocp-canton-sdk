import { dayNumber, parseDate } from '../../../src/validation/book/dates';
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
