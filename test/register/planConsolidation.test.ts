import { validateOcfBook } from '../../src';
import { planBook } from '../../src/register/plan';
import { definitions, stock, stockClass, stockSplit, tx } from '../validation/book/bookFixtures';

const lots = [stock('a'), stock('b'), stock('c')];
const split = stockSplit('sp', '1', '3', { date: '2020-06-01' });
const consolidation = tx('TX_STOCK_CONSOLIDATION', 'x', { security_ids: ['a', 'b', 'c'], resulting_security_id: 'u' });
const result = (quantity: string, fields = {}) => stock('u', { date: '2021-01-01', quantity, ...fields });
const unplanned = (history: object[]) =>
  planBook([...definitions(), ...history]).unplanned.map(({ objectId }) => objectId);

describe('a consolidation in the plan', () => {
  it.each([
    ['the sum', [], '300', []],
    ['one share short', [], '299', ['x', 'iss-u']],
    ['the sum after a split', [split], '99.9999999999', []],
    ['the whole shares after a split that leaves fractions', [split], '100', ['x', 'iss-u']],
  ])('%s', (_name, splits, quantity, left) => {
    expect(unplanned([...lots, ...splits, consolidation, result(quantity)])).toEqual(left);
  });

  it('into another class is not summed', () => {
    const history = [...lots, stockClass('d'), consolidation, result('7', { stock_class_id: 'd' })];
    expect(unplanned(history)).toEqual([]);
    expect(validateOcfBook([...definitions(), ...history]).violations.map(({ rule }) => rule)).toEqual([
      'consolidation_mixed_classes',
    ]);
  });
});
