import { planBook } from '../../src/register/plan';
import { validateOcfBook } from '../../src/validation/book';
import {
  definitions,
  ratioRight,
  stock,
  stockCancellation,
  stockClass,
  stockSplit,
  tx,
  type OcfJson,
} from '../validation/book/bookFixtures';

const pref = stockClass('pref', { class_type: 'PREFERRED', conversion_rights: [ratioRight('common')] });
const source = stock('S', { stock_class_id: 'pref' });
const conversion = (fields: OcfJson): OcfJson =>
  tx('TX_STOCK_CONVERSION', 'CV', {
    security_id: 'S',
    quantity_converted: '100',
    resulting_security_ids: ['C'],
    ...fields,
  });
const split = (stockClassId: string): OcfJson =>
  stockSplit('SPL', '2', '1', { date: '2021-06-10', stock_class_id: stockClassId });
const refusals = (book: OcfJson[]): string[] =>
  planBook([...definitions(), pref, source, ...book]).unplanned.map(({ reason }) => reason);
const errors = (book: OcfJson[]): string[] =>
  validateOcfBook([...definitions(), pref, source, ...book])
    .violations.filter((v) => v.severity === 'error')
    .map((v) => v.rule);

describe('a conversion and its result on two sides of a split of the result class', () => {
  // The issuance states its own quantity in the units of its own date.
  const issuedAfter = [
    split('common'),
    conversion({ date: '2021-06-09' }),
    stock('C', { date: '2021-06-11', quantity: '200' }),
  ];
  const issuedBefore = [
    split('common'),
    conversion({ date: '2021-06-11' }),
    stock('C', { date: '2021-06-09', quantity: '100' }),
  ];

  it.each([
    ['after', issuedAfter],
    ['before', issuedBefore],
  ])('plans a result issued %s the split', (_, book) => {
    expect(errors(book)).toEqual([]);
    expect(refusals(book)).toEqual([]);
  });
  it.each([
    ['after', issuedAfter],
    ['before', issuedBefore],
  ])('holds 200 shares later when issued %s the split', (_, book) => {
    expect(errors([...book, stockCancellation('CX', 'C', '200', { date: '2021-06-30' })])).toEqual([]);
    expect(errors([...book, stockCancellation('CX', 'C', '201', { date: '2021-06-30' })])).toEqual(['overdraw']);
  });
  it('still refuses a balance on the other side of a split', () => {
    const book = [
      split('pref'),
      conversion({ date: '2021-06-09', quantity_converted: '60', balance_security_id: 'B' }),
      stock('C', { date: '2021-06-09', quantity: '60' }),
      stock('B', { stock_class_id: 'pref', date: '2021-06-11', quantity: '80' }),
    ];
    expect(refusals(book).join()).toContain('different units');
  });
});
