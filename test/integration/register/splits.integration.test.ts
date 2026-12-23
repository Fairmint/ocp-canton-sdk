/**
 * Integration tests for stock class splits on OpenCapTable-v36.
 *
 * One update freezes the class, records the split, settles what was written before the split and is dated on or after
 * it, and unfreezes. Lots last moved before the split keep their quantities and apply it at their next event, with the
 * floor function the ledger shares with the SDK. Covers:
 *
 * - A split applied to a lot at its next event, and scaled on read
 * - A settlement hold placed before a split, voided from the split's date
 * - A split recorded at a past date, with the records and states written since settled in its units
 * - A class kept frozen until its split is settled
 * - A split refused on a class that is not frozen
 *
 * Run with:
 *
 * ```bash
 * npm run test:integration -- test/integration/register/splits
 * ```
 */

import { planDraw } from '../../../src/register/draw';
import { createIntegrationTestSuite } from '../setup';
import {
  applyOperations,
  cancelHolds,
  createTestStockIssuanceData,
  createTestStockTransferData,
  generateDateString,
  generateTestId,
  placeHolds,
  readTestBook,
  recordSplit,
  setupStakeholder,
  setupStockSecurity,
  setupTestBook,
} from '../utils';

createIntegrationTestSuite('Stock class splits', (getContext) => {
  test('applies a split to a lot at its next event, and scales reads before it', async () => {
    const ctx = getContext();
    const book = await setupTestBook(ctx);
    const today = generateDateString(0);

    const lot = await setupStockSecurity(book, { issuanceOverrides: { quantity: '1000' } });
    const buyer = await setupStakeholder(book);
    await recordSplit(book, {
      object_type: 'TX_STOCK_CLASS_SPLIT',
      id: generateTestId('split'),
      date: today,
      stock_class_id: lot.stockClassId,
      split_ratio: { numerator: '3', denominator: '2' },
    });

    // The lot keeps its quantity, in the units of its last event; reads scale it to the date asked
    let index = await readTestBook(book);
    expect(index.stateOf(lot.securityId)?.state.quantity).toBe('1000');
    expect(index.currentQuantity(lot.securityId, today)).toBe('1500');

    // A transfer dated on the split's day is in post-split units: the ledger applies the split to the source first,
    // so the lot of 1,000 is 1,500 shares, 500 of which move to the buyer
    const transferData = createTestStockTransferData({
      security_id: lot.securityId,
      date: today,
      quantity: '500',
      resulting_security_ids: [generateTestId('result')],
      balance_security_id: generateTestId('balance'),
    });
    const output = (securityId: string, stakeholderId: string, quantity: string) =>
      createTestStockIssuanceData({
        stakeholder_id: stakeholderId,
        stock_class_id: lot.stockClassId,
        security_id: securityId,
        quantity,
        date: today,
      });
    await applyOperations(book, [
      {
        kind: 'stockTransfer',
        transfer: transferData,
        resulting: [output(transferData.resulting_security_ids[0] ?? '', buyer, '500')],
        balance: output(transferData.balance_security_id ?? '', lot.stakeholderId, '1000'),
      },
    ]);

    index = await readTestBook(book);
    expect(index.stateOf(lot.securityId)).toBeNull();
    expect(index.stateOf(transferData.resulting_security_ids[0] ?? '')?.state).toMatchObject({
      quantity: '500',
      split_epoch: 1,
    });
    expect(index.stateOf(transferData.balance_security_id ?? '')?.state).toMatchObject({
      quantity: '1000',
      split_epoch: 1,
    });
  });

  /**
   * A settlement hold placed before a split can never be drawn on or after the split's date: the trade's quantity and
   * price per share no longer match the class. Draws are dated on the ledger date, so the split here is dated the day
   * after the hold; the hold stays good for today and is void from the split's date.
   */
  test('a split voids a settlement hold from its date, and the hold can then only be canceled', async () => {
    const ctx = getContext();
    const book = await setupTestBook(ctx);
    const today = generateDateString(0);
    const splitDate = generateDateString(1);

    const lot = await setupStockSecurity(book, {
      issuanceOverrides: { quantity: '1000', cost_basis: { amount: '1000.00', currency: 'USD' } },
    });
    const settlementId = generateTestId('trade');
    const [hold] = await placeHolds(book, {
      holdType: 'REGISTER_SETTLEMENT',
      reference: settlementId,
      date: today,
      reasonText: 'Trade placed for settlement',
      lots: [{ security_id: lot.securityId, quantity: '1000', origin_issuance: lot.stockIssuanceContractId }],
    });
    const holdId = hold?.hold_id ?? '';

    // The split is dated after every record of the class, the hold's included
    await recordSplit(book, {
      object_type: 'TX_STOCK_CLASS_SPLIT',
      id: generateTestId('split'),
      date: splitDate,
      stock_class_id: lot.stockClassId,
      split_ratio: { numerator: '2', denominator: '1' },
    });

    // Placed before the split: good for the day it was placed, void from the split's date
    const index = await readTestBook(book);
    expect(index.openHolds(lot.securityId, today)).toMatchObject([{ hold_id: holdId, voided: false }]);
    expect(index.openHolds(lot.securityId, splitDate)).toMatchObject([{ hold_id: holdId, voided: true }]);

    // A draw dated on the split's date is refused, as the ledger refuses it
    const state = index.stateOf(lot.securityId);
    const epoch = index.epochOf(lot.stockClassId);
    expect(() =>
      planDraw({
        state: state?.state ?? (undefined as never),
        epochSplits: epoch?.epoch.splits ?? [],
        settlementId,
        holdId,
        quantity: '500',
        sharePrice: { amount: '2.00', currency: 'USD' },
        customId: 'BUY-1',
        originIssuance: { contractId: lot.stockIssuanceContractId, data: lot.issuance },
        date: splitDate,
        capTableId: book.context.cap_table_id,
      })
    ).toThrow(/split/);

    // The TA cancels it, naming the split; the hold occupied the lot's settlement-hold slot until then
    const canceled = await cancelHolds(book, {
      date: today,
      holds: [{ security_id: lot.securityId, hold_id: holdId, reason_text: 'Voided by the split of the class' }],
    });
    expect(canceled.canceled).toHaveLength(1);
    expect((await readTestBook(book)).openHolds(lot.securityId, today)).toEqual([]);
  });

  /**
   * A split may be recorded after records dated on or after it. Those hold pre-split figures, so the update that
   * records the split settles each of them, and the live states, before it unfreezes the class.
   */
  test('records a split at a past date and settles what was written since', async () => {
    const ctx = getContext();
    const book = await setupTestBook(ctx);
    const splitDate = generateDateString(-10);
    const later = generateDateString(-5);

    const lot = await setupStockSecurity(book, { issuanceOverrides: { quantity: '1000', date: later } });
    const buyer = await setupStakeholder(book);
    const [resultId, balanceId] = [generateTestId('result'), generateTestId('balance')];
    const output = (securityId: string, stakeholderId: string, quantity: string) =>
      createTestStockIssuanceData({
        stakeholder_id: stakeholderId,
        stock_class_id: lot.stockClassId,
        security_id: securityId,
        quantity,
        date: later,
      });
    const resulting = output(resultId, buyer, '400');
    const balance = output(balanceId, lot.stakeholderId, '600');
    const transfer = createTestStockTransferData({
      security_id: lot.securityId,
      date: later,
      quantity: '400',
      resulting_security_ids: [resultId],
      balance_security_id: balanceId,
    });
    await applyOperations(book, [{ kind: 'stockTransfer', transfer, resulting: [resulting], balance }]);

    const splitId = generateTestId('split');
    await recordSplit(
      book,
      {
        object_type: 'TX_STOCK_CLASS_SPLIT',
        id: splitId,
        date: splitDate,
        stock_class_id: lot.stockClassId,
        split_ratio: { numerator: '3', denominator: '1' },
      },
      [
        { kind: 'splitUnitsIssuance', splitId, issuanceId: lot.stockIssuanceId, mode: 'scaled' },
        {
          kind: 'splitUnitsEvent',
          splitId,
          event: { objectType: 'TX_STOCK_TRANSFER', objectId: transfer.id },
          originIssuanceIds: [lot.stockIssuanceId],
          originOffsets: ['0'],
          outputIssuanceIds: [resulting.id, balance.id],
        },
        { kind: 'splitUnitsState', splitId, securityId: resultId, offset: '0' },
        { kind: 'splitUnitsState', splitId, securityId: balanceId, offset: '400' },
      ]
    );

    // Every record and state dated since is in post-split units, and the class is open again
    const index = await readTestBook(book);
    expect(index.epochOf(lot.stockClassId)?.epoch).toMatchObject({ frozen: false, splits: [{ date: splitDate }] });
    const quantityOf = (issuanceId: string) => index.record('stockIssuance', issuanceId)?.data;
    expect(quantityOf(lot.stockIssuanceId)).toMatchObject({ quantity: '3000' });
    expect(quantityOf(resulting.id)).toMatchObject({ quantity: '1200' });
    expect(quantityOf(balance.id)).toMatchObject({ quantity: '1800' });
    expect(index.stateOf(resultId)?.state).toMatchObject({ quantity: '1200', split_epoch: 1 });
    expect(index.stateOf(balanceId)?.state).toMatchObject({ quantity: '1800', split_epoch: 1 });
  });

  /**
   * The ledger lets a class be unfrozen with records left in the units from before the split: the SDK refuses it. Over
   * several updates the index shows the lots that are left.
   */
  test('does not unfreeze a class before its split is settled', async () => {
    const ctx = getContext();
    const book = await setupTestBook(ctx);
    const splitId = generateTestId('split');
    const lot = await setupStockSecurity(book, {
      issuanceOverrides: { quantity: '1000', date: generateDateString(-5) },
    });
    const split = {
      object_type: 'TX_STOCK_CLASS_SPLIT' as const,
      id: splitId,
      date: generateDateString(-10),
      stock_class_id: lot.stockClassId,
      split_ratio: { numerator: '3', denominator: '1' },
    };
    await expect(recordSplit(book, split)).rejects.toMatchObject({ classification: 'split_not_settled' });

    await applyOperations(book, [
      { kind: 'freezeClass', stockClassId: lot.stockClassId },
      { kind: 'record', type: 'stockClassSplit', data: split },
      { kind: 'splitUnitsIssuance', splitId, issuanceId: lot.stockIssuanceId, mode: 'scaled' },
    ]);
    const unfreeze = { kind: 'unfreezeClass' as const, stockClassId: lot.stockClassId };
    expect((await readTestBook(book)).flags()).toMatchObject([
      { kind: 'stale_split_epoch', securityId: lot.securityId, splitEpoch: 0, expectedSplitEpoch: 1 },
    ]);
    // The marks of the ledger show that the issuance is settled: only the lot is left
    await expect(applyOperations(book, [unfreeze])).rejects.toMatchObject({
      classification: 'split_not_settled',
      context: expect.objectContaining({ unsettled: 1 }),
    });

    await applyOperations(book, [{ kind: 'splitUnitsState', splitId, securityId: lot.securityId, offset: '0' }]);
    await applyOperations(book, [unfreeze]);
    const index = await readTestBook(book);
    expect(index.flags()).toEqual([]);
    expect(index.epochOf(lot.stockClassId)?.epoch.frozen).toBe(false);
    expect(index.stateOf(lot.securityId)?.state).toMatchObject({ quantity: '3000', split_epoch: 1 });
  });

  test('refuses to record a split on a class that is not frozen', async () => {
    const ctx = getContext();
    const book = await setupTestBook(ctx);
    const lot = await setupStockSecurity(book);

    await expect(
      applyOperations(book, [
        {
          kind: 'record',
          type: 'stockClassSplit',
          data: {
            object_type: 'TX_STOCK_CLASS_SPLIT',
            id: generateTestId('split'),
            date: generateDateString(0),
            stock_class_id: lot.stockClassId,
            split_ratio: { numerator: '2', denominator: '1' },
          },
        },
      ])
    ).rejects.toThrow(/frozen/);
    expect((await readTestBook(book)).epochOf(lot.stockClassId)?.epoch.splits).toEqual([]);
  });
});
