import { findings } from './bookFindings';
import {
  condition,
  monthsAfter,
  ON_EVENT,
  ON_START,
  option,
  vestingEvent,
  vestingStart,
  vestingTerms,
} from './bookFixtures';

/** The deadlines of OCF's vesting tutorial, example 2: a sale vests everything, unless a deadline passed before it. */

const NONE = { portion: undefined, quantity: '0' };
const TERMS = vestingTerms('vt', [
  condition('start', ON_START, ['relative', 'absolute', 'sale'], NONE),
  condition('relative', monthsAfter('start', 36), [], NONE),
  condition('absolute', { type: 'VESTING_SCHEDULE_ABSOLUTE', date: '2025-01-01' }, [], NONE),
  condition('sale', ON_EVENT, []),
]);

const soldOn = (date: string, startedOn = '2020-08-15'): string[] =>
  findings([
    TERMS,
    option('o', { vesting_terms_id: 'vt' }),
    vestingStart('vs', 'o', { date: startedOn }),
    vestingEvent('ve', 'o', 'sale', { date }),
  ]);

describe('a vesting event with deadlines beside it', () => {
  it('counts before every deadline', () => {
    expect(soldOn('2022-07-14')).toEqual([]);
  });

  it.each(['2024-01-01', '2024-06-01', '2030-01-01'])('is off the path after one: %s', (date) => {
    expect(soldOn(date)).toHaveLength(1);
    expect(soldOn(date).every((rule) => rule.endsWith('?'))).toBe(true);
  });

  it('may be either of two events that start the terms', () => {
    const terms = vestingTerms('vt', [condition('one', ON_EVENT, []), condition('two', ON_EVENT, [])]);
    const met = (id: string) => findings([terms, option('o', { vesting_terms_id: 'vt' }), vestingEvent('ve', 'o', id)]);
    expect(met('one')).toEqual([]);
    expect(met('two')).toEqual([]);
  });
});
