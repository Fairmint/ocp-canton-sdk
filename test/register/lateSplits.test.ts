/** The records to review when a split is recorded behind them. */

import { recordsToReviewForSplit } from '../../src/register/lateSplits';
import { stockAcceptance, stockClass, stockIssuance, stockLot, stockTransfer, TestBook } from './bookFixtures';

describe('recordsToReviewForSplit', () => {
  it('lists what a class’s records state from the date on, in date order', () => {
    const index = new TestBook()
      .record('stockClass', stockClass('CLS-A'))
      .classSplits('CLS-A')
      .record('stockIssuance', stockIssuance())
      .lot(stockLot())
      .record('stockAcceptance', stockAcceptance('ACC', 'S-A1', '2024-07-01'))
      .record('stockTransfer', stockTransfer({ date: '2024-08-01' }))
      .record('stockIssuance', stockIssuance({ id: 'ISS-B1', security_id: 'S-B1', date: '2024-08-01' }))
      .lot(stockLot({ security_id: 'S-B1', issuance_id: 'ISS-B1' }))
      .record(
        'stockIssuance',
        stockIssuance({ id: 'ISS-X', security_id: 'S-X', stock_class_id: 'CLS-X', date: '2024-08-01' })
      )
      .lot(stockLot({ security_id: 'S-X', issuance_id: 'ISS-X', stock_class_id: 'CLS-X' }))
      .record('valuation', {
        object_type: 'VALUATION',
        id: 'VAL',
        stock_class_id: 'CLS-A',
        price_per_share: { amount: '1', currency: 'USD' },
        effective_date: '2024-06-01',
        valuation_type: '409A',
      })
      .index();
    const listed = (date: string) => recordsToReviewForSplit(index, 'CLS-A', date).map(({ objectId }) => objectId);
    expect(listed('2024-06-01')).toEqual(['VAL', 'ISS-B1', 'TR-1']);
    expect(listed('2024-06-02')).toEqual(['ISS-B1', 'TR-1']);
    expect(listed('2024-08-02')).toEqual([]);
    expect(listed('2024-01-01')[0]).toBe('ISS-A1');
  });
});
