import { validateOcfBook } from '../../../src';
import { largeBook } from './largeBook';

describe('a large legal book', () => {
  // About twenty seconds on a busy four-core machine. The bound only has to catch work that grows with the square.
  const LIMIT_MS = 120_000;

  it(
    'of 200,000 objects gives no finding, in time that grows with its size',
    () => {
      const book = largeBook(8_000);
      const start = performance.now();
      const report = validateOcfBook(book, { asOf: '2024-01-01' });
      const elapsed = performance.now() - start;

      expect(report.violations.slice(0, 5)).toEqual([]);
      expect(report.ok).toBe(true);
      expect(report.counts.objects).toBeGreaterThan(200_000);
      expect(elapsed).toBeLessThan(LIMIT_MS);
    },
    LIMIT_MS * 2
  );

  it('with one fault among many objects gives only the findings that follow from it', () => {
    const book = largeBook(200).map((object) =>
      object.id === 'forfeit-150' ? { ...object, quantity: '490' } : object
    );
    expect(validateOcfBook(book).violations).toMatchObject([
      {
        rule: 'partial_without_balance',
        subject: 'TX_EQUITY_COMPENSATION_CANCELLATION:forfeit-150',
        details: { expected: '500', actual: '490', remainder: '10' },
      },
      {
        rule: 'return_quantity_uncertain',
        subject: 'TX_STOCK_PLAN_RETURN_TO_POOL:returned-150',
        details: { returned: '500', released: '490' },
        causedBy: { rule: 'partial_without_balance' },
      },
    ]);
  });

  it('with a few shares too many exceeds every limit it counts against', () => {
    const book = largeBook(200).map((object) =>
      object.id === 'iss-called-7' ? { ...object, quantity: '110' } : object
    );
    expect(validateOcfBook(book).violations.map(({ rule }) => rule)).toEqual([
      'warrant_results_exceed',
      'class_over_authorized',
      'issuer_over_authorized',
    ]);
  });
});
