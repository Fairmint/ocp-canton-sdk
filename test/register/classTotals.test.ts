/** Whether a book's classes hold the shares that the records of a source give. */

import { compareClassTotals } from '../../src/register/classTotals';
import type { OcfStockIssuance } from '../../src/types/native';
import type { StockLotState } from '../../src/types/register';
import { stockClass, stockClassSplit, stockIssuance, stockLot, stockTransfer, TestBook } from './bookFixtures';
import { split } from './registerFixtures';

const issued = (letter: string, quantity: string): OcfStockIssuance =>
  stockIssuance({ id: `ISS-${letter}`, security_id: `S-${letter}`, quantity });
const held = (letter: string, quantity: string, overrides: Partial<StockLotState> = {}): StockLotState =>
  stockLot({ security_id: `S-${letter}`, issuance_id: `ISS-${letter}`, quantity, ...overrides });
const TWO_FOR_ONE = split('SPLIT', '2024-06-01', '2', '1');

describe('compareClassTotals', () => {
  const source = [
    issued('A', '1000'),
    stockTransfer({ security_id: 'S-A', resulting_security_ids: ['S-B', 'S-C'], quantity: '1000' }),
    issued('B', '600'),
    issued('C', '400'),
    stockClassSplit('SPLIT', 'CLS-A', '2024-06-01'),
  ];
  const book = (): TestBook => new TestBook().record('stockClass', stockClass('CLS-A'));

  it('compares a book with the lots its source leaves outstanding, through the splits of each', () => {
    const ended_by = { objectType: 'TX_STOCK_TRANSFER', objectId: 'TR-1' } as const;
    const matching = (): TestBook =>
      book()
        .classSplits('CLS-A', [TWO_FOR_ONE])
        .lot(
          held('A', '1000', {
            ended: { ended_by, wrote: ['S-B', 'S-C'], accelerated_since: false },
          })
        )
        .lot(held('B', '600'));
    const taken = { last_event_date: '2024-07-01', splits_applied: [TWO_FOR_ONE] };
    expect(
      compareClassTotals(
        matching()
          .lot(held('C', '800', taken))
          .index(),
        source
      )
    ).toEqual([]);
    expect(compareClassTotals(matching().index(), source)).toEqual([
      { stockClassId: 'CLS-A', expected: '2000', actual: '1200' },
    ]);
  });

  it('allows for what rounding at a split may have moved', () => {
    const third = split('SPLIT', '2024-06-01', '1', '3');
    const shares = { ...stockClassSplit('SPLIT', 'CLS-A', '2024-06-01'), split_ratio: third.ratio };
    const lots = book()
      .classSplits('CLS-A', [third])
      .lot(held('A', '3.3333333333', { last_event_date: '2024-07-01', splits_applied: [third] }));
    expect(compareClassTotals(lots.index(), [issued('A', '10'), shares])).toEqual([]);
  });

  it('lists a class that only one of the two has shares in', () => {
    expect(compareClassTotals(book().classSplits('CLS-A').index(), source)).toEqual([
      { stockClassId: 'CLS-A', expected: '2000', actual: '0' },
    ]);
    expect(compareClassTotals(book().classSplits('CLS-A').lot(held('A', '5')).index(), [])).toEqual([
      { stockClassId: 'CLS-A', expected: '0', actual: '5' },
    ]);
  });
});
