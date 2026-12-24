import { validateOcfBook } from '../../../src';
import type { OcfJson } from './bookFixtures';
import { Random, randomBook, renamed, shuffled, withMistake, type Mistake } from './randomBook';

const SEEDS = Array.from({ length: 150 }, (_, index) => index + 1);
const KINDS = [
  { splits: false, oddGrants: false },
  { splits: true, oddGrants: false },
  { splits: false, oddGrants: true },
  { splits: true, oddGrants: true },
];
/** The same, where what an event leaves often stays in its security. */
const IN_PLACE = KINDS.map((options) => ({ ...options, inPlace: true }));

/** The errors of a book against OCF. That the register needs a balance for what is left of a lot is not among them. */
const errorsIn = (book: OcfJson[]): string[] =>
  validateOcfBook(book)
    .violations.filter(({ severity, rule }) => severity === 'error' && rule !== 'stock_partial_without_balance')
    .map(({ message }) => message);

describe('books made at random', () => {
  it.each([...KINDS, ...IN_PLACE])('have no error when they are legal: %o', (options) => {
    const errors = SEEDS.flatMap((seed) => errorsIn(randomBook(seed, options)).map((message) => `${seed}: ${message}`));
    expect(errors).toEqual([]);
  });

  const MISTAKES: readonly Mistake[] = ['wrong balance', 'over-draw', 'over-authorized'];

  it.each([...KINDS, ...IN_PLACE])('have the same report in any order, legal or not: %o', (options) => {
    for (const seed of SEEDS) {
      const random = new Random(seed);
      const legal = randomBook(seed, options);
      for (const book of [legal, ...MISTAKES.flatMap((mistake) => [withMistake(legal, mistake, random) ?? []])]) {
        expect(validateOcfBook(shuffled(book, random))).toEqual(validateOcfBook(book));
      }
    }
  });

  it.each([...KINDS, ...IN_PLACE])('have no error when the ids give another order within each day: %o', (options) => {
    const errors = SEEDS.flatMap((seed) =>
      errorsIn(renamed(randomBook(seed, options), new Random(seed))).map((message) => `${seed}: ${message}`)
    );
    expect(errors).toEqual([]);
  });

  // Without its source, a balance that was never adjusted for a split does look wrong, so odd grants are left out.
  it.each([...KINDS, ...IN_PLACE].filter(({ splits, oddGrants }) => !(splits && oddGrants)))(
    'have no error when events do not name the balances that were issued: %o',
    (options) => {
      const errors = SEEDS.flatMap((seed) => {
        const book = randomBook(seed, options).map(({ balance_security_id: _, ...object }) => object);
        return errorsIn(book).map((message) => `${seed}: ${message}`);
      });
      expect(errors).toEqual([]);
    }
  );

  /** How a mistake shows in each book that has a place for it. */
  const outcomes = (mistake: Mistake, options: (typeof KINDS)[number]): string[] =>
    SEEDS.flatMap((seed) => {
      const findingsOf = (book: OcfJson[]) =>
        new Map(validateOcfBook(book).violations.map((found) => [`${found.rule} ${found.subject}`, found]));
      const legal = randomBook(seed, options);
      const wrong = withMistake(legal, mistake, new Random(seed));
      if (wrong === undefined) return [];
      const before = findingsOf(legal);
      const changed = [...findingsOf(wrong)].filter(([key, { message }]) => before.get(key)?.message !== message);
      if (mistake === 'over-authorized')
        return changed.some(([, { rule }]) => rule === 'class_over_authorized') ? ['warning'] : ['missed'];
      if (changed.length === 0) return ['missed'];
      if (changed.some(([, { severity }]) => severity === 'error')) return ['error'];
      return changed.some(([, { rule }]) => rule === 'partial_without_balance') ? ['partial'] : ['warning'];
    });
  const share = (found: string[], outcome: string): number =>
    found.filter((other) => other === outcome).length / found.length;

  it.each(KINDS)('show a wrong balance and an over-draw, nearly always as errors: %o', (options) => {
    for (const mistake of ['wrong balance', 'over-draw'] as const) {
      const found = outcomes(mistake, options);
      expect(found.length).toBeGreaterThan(100);
      // On the day of a split, taking too much can also be taking a part in the units from before it.
      const partial = share(found, 'partial');
      expect(partial).toBeLessThan(options.splits && mistake === 'over-draw' ? 0.3 : 0.03);
      expect(share(found, 'error')).toBeGreaterThan(0.7);
      expect(share(found, 'error') + partial).toBeGreaterThan(0.9);
      // Rounding after a split and performance units leave a few that a truthful history explains just as well.
      expect(share(found, 'missed')).toBeLessThan(0.03);
    }
  });

  it('show shares above the authorized number', () => {
    const [withoutSplits, withSplits] = KINDS.map((options) => outcomes('over-authorized', options));
    // A balance whose certificate comes later is not outstanding meanwhile, and splits round.
    expect(share(withoutSplits ?? [], 'warning')).toBeGreaterThan(0.9);
    expect(share(withSplits ?? [], 'warning')).toBeGreaterThan(0.7);
  });
});
