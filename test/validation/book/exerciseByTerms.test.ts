import { validateOcfBook } from '../../../src';
import type { OcfJson } from './bookFixtures';
import {
  acceleration,
  condition,
  definitions,
  monthsAfter,
  ON_EVENT,
  ON_START,
  option,
  optionExercise,
  stock,
  stockSplit,
  vestingEvent,
  vestingStart,
  vestingTerms,
} from './bookFixtures';

const findings = (objects: OcfJson[]): string[] =>
  validateOcfBook([...definitions(), ...objects]).violations.map(({ rule, severity }) =>
    severity === 'error' ? rule : `${rule}?`
  );
const UNVESTED = 'exercise_unvested?';
const none = { portion: undefined, quantity: '0' };
const part = (denominator: string, remainder = false) => ({ portion: { numerator: '1', denominator, remainder } });

/** 25% after a year, then the rest monthly over 36 months: the schedule of OCF's options tutorial. */
const FOUR_YEARS = vestingTerms('vt', [
  condition('start', ON_START, ['cliff'], none),
  condition('cliff', monthsAfter('start', 12), ['monthly'], part('4')),
  condition('monthly', monthsAfter('cliff', 1, 36), [], part('48')),
]);
const exercised = (terms: OcfJson, date: string, quantity: string, records: OcfJson[] = [], grant: OcfJson = {}) =>
  findings([
    terms,
    option('o', { quantity: '4800', vesting_terms_id: 'vt', ...grant }),
    ...records,
    optionExercise('x', 'o', quantity, ['s'], { date }),
    stock('s', { date, quantity }),
  ]);
const started = [vestingStart('vs', 'o', { date: '2020-01-01' })];

describe('exercises against vesting terms', () => {
  it('may take what the terms have vested', () => {
    expect(exercised(FOUR_YEARS, '2021-01-01', '1200', started)).not.toContain(UNVESTED);
    expect(exercised(FOUR_YEARS, '2022-01-01', '2400', started)).not.toContain(UNVESTED);
    expect(exercised(FOUR_YEARS, '2024-01-01', '4800', started)).not.toContain(UNVESTED);
  });

  it('may not take more, or anything before the cliff', () => {
    expect(
      exercised(
        FOUR_YEARS,
        '2020-12-15',
        '1200',
        [...started].map((s) => ({ ...s, date: '2020-01-20' }))
      )
    ).toContain(UNVESTED);
    expect(exercised(FOUR_YEARS, '2020-06-01', '1200', started)).toContain(UNVESTED);
    expect(exercised(FOUR_YEARS, '2022-01-01', '3000', started)).toContain(UNVESTED);
  });

  it('are free where the grant is early_exercisable', () => {
    expect(exercised(FOUR_YEARS, '2020-06-01', '4800', started, { early_exercisable: true })).not.toContain(UNVESTED);
    expect(exercised(FOUR_YEARS, '2020-06-01', '4800', started, { early_exercisable: false })).toContain(UNVESTED);
  });

  it('wait for an event until it is recorded', () => {
    const terms = vestingTerms('vt', [condition('sale', ON_EVENT, [])]);
    expect(exercised(terms, '2021-01-01', '100')).toContain(UNVESTED);
    expect(
      exercised(terms, '2021-01-01', '4800', [vestingEvent('ve', 'o', 'sale', { date: '2021-01-01' })])
    ).not.toContain(UNVESTED);
    expect(exercised(terms, '2021-01-01', '100', [vestingEvent('ve', 'o', 'sale', { date: '2021-01-02' })])).toContain(
      UNVESTED
    );
  });

  it('may take what was accelerated', () => {
    const records = [...started, acceleration('a', 'o', '1000', { date: '2020-05-01' })];
    expect(exercised(FOUR_YEARS, '2020-06-01', '1000', records)).not.toContain(UNVESTED);
    expect(exercised(FOUR_YEARS, '2020-06-01', '1001', records)).toContain(UNVESTED);
  });

  it('read an absolute date, a cliff installment and a portion of the remainder in favour of the holder', () => {
    const absolute = vestingTerms('vt', [
      condition('day', { type: 'VESTING_SCHEDULE_ABSOLUTE', date: '2021-01-01' }, []),
    ]);
    expect(exercised(absolute, '2021-01-01', '4800')).not.toContain(UNVESTED);
    expect(exercised(absolute, '2020-12-31', '4800')).toContain(UNVESTED);
    const monthly = monthsAfter('start', 1, 48);
    const cliff = vestingTerms('vt', [
      condition('start', ON_START, ['m'], none),
      condition('m', { ...monthly, period: { ...(monthly.period as OcfJson), cliff_installment: 12 } }, [], part('48')),
    ]);
    expect(exercised(cliff, '2020-11-30', '100', started)).toContain(UNVESTED);
    expect(exercised(cliff, '2021-01-01', '1200', started)).not.toContain(UNVESTED);
    const remainder = vestingTerms('vt', [
      condition('start', ON_START, ['a'], part('2')),
      condition('a', monthsAfter('start', 12), [], part('2', true)),
    ]);
    expect(exercised(remainder, '2021-01-01', '3600', started)).not.toContain(UNVESTED);
    expect(exercised(remainder, '2020-06-01', '3600', started)).toContain(UNVESTED);
  });

  it('count a record of a condition that counts from another', () => {
    const met = vestingEvent('ve', 'o', 'cliff', { date: '2020-05-01' });
    expect(exercised(FOUR_YEARS, '2020-05-01', '1200', [...started, met])).not.toContain(UNVESTED);
  });

  it('follow a split', () => {
    const records = [...started, stockSplit('sp', '2', '1', { date: '2020-12-01' })];
    expect(exercised(FOUR_YEARS, '2021-01-01', '2400', records)).not.toContain(UNVESTED);
  });
});

describe('an exercise that also names the grant for its remainder', () => {
  const partly = (delivered: string) =>
    findings([
      option('o'),
      optionExercise('x', 'o', '25', ['a', 'rest'], { date: '2021-01-01' }),
      stock('a', { date: '2021-01-01', quantity: delivered }),
      option('rest', { date: '2021-01-01', quantity: '75' }),
    ]);

  it('still delivers no more stock than it takes', () => {
    expect(partly('25')).toEqual(['result_not_stock?']);
    expect(partly('20')).toEqual(['result_not_stock?']);
    expect(partly('90')).toEqual(['exercise_output_exceeds', 'result_not_stock?']);
  });
});
