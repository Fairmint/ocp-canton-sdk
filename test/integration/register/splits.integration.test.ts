/**
 * Integration tests for stock class splits on OpenCapTable-v36.
 *
 * A split is a plain record. A lot keeps its quantity and applies the split at its next event, with the floor function
 * the ledger shares with the SDK. A lot whose last event is dated on or after the split is stated again. Covers:
 *
 * - A split applied to a lot at its next event, and scaled on read
 * - A settlement hold placed before a split, voided from the split's date
 * - A split recorded at a past date, with the records written since corrected
 * - An update refused while it leaves a lot behind a split
 * - A split corrected and deleted
 *
 * Run with:
 *
 * ```bash
 * npm run test:integration -- test/integration/register/splits
 * ```
 */

import { planDraw } from '../../../src/register/draw';
import { recordsToReviewForSplit } from '../../../src/register/lateSplits';
import { correctLotAfter, withLotCorrections } from '../../../src/register/lotCorrections';
import { findUpdateWarnings } from '../../../src/register/warnings';
import type { UpdateOperation } from '../../../src/types/register';
import { createIntegrationTestSuite } from '../setup';
import {
  applyOperations,
  cancelHolds,
  createTestStockIssuanceData,
  createTestStockTransferData,
  createTestVestingAccelerationData,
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
    expect(index.lotOf(lot.securityId)?.lot.quantity).toBe('1000');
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
        kind: 'create',
        type: 'stockTransfer',
        data: transferData,
        outputs: [
          output(transferData.resulting_security_ids[0] ?? '', buyer, '500'),
          output(transferData.balance_security_id ?? '', lot.stakeholderId, '1000'),
        ],
      },
    ]);

    index = await readTestBook(book);
    expect(index.lotOf(lot.securityId)?.lot.ended).toMatchObject({ ended_by: { objectId: transferData.id } });
    expect(index.lotOf(transferData.resulting_security_ids[0] ?? '')?.lot).toMatchObject({
      quantity: '500',
      splits_applied: [{ ratio: { numerator: '3', denominator: '2' } }],
    });
    expect(index.lotOf(transferData.balance_security_id ?? '')?.lot).toMatchObject({
      quantity: '1000',
      splits_applied: [{ ratio: { numerator: '3', denominator: '2' } }],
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
      lots: [{ security_id: lot.securityId, quantity: '1000', issuance_cid: lot.stockIssuanceContractId }],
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
    expect(index.openHolds(lot.securityId, today)).toMatchObject([{ hold_id: holdId, void: false }]);
    expect(index.openHolds(lot.securityId, splitDate)).toMatchObject([{ hold_id: holdId, void: true }]);

    // A draw dated on the split's date is refused, as the ledger refuses it
    const held = index.lotOf(lot.securityId);
    const splits = index.classSplitsOf(lot.stockClassId);
    expect(() =>
      planDraw({
        lot: held?.lot ?? (undefined as never),
        splits: splits?.classSplits.splits ?? [],
        settlementId,
        holdId,
        quantity: '500',
        sharePrice: { amount: '2.00', currency: 'USD' },
        customId: 'BUY-1',
        issuance: { contractId: lot.stockIssuanceContractId, data: lot.issuance },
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
   * A split may be recorded after records dated on or after it. Those may hold figures from before the split, which only
   * the source data can tell: the update that records the split corrects them, and each lot follows its issuance.
   */
  test('records a split at a past date and corrects what was written since', async () => {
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
    await applyOperations(book, [
      { kind: 'create', type: 'stockTransfer', data: transfer, outputs: [resulting, balance] },
    ]);

    const split = {
      object_type: 'TX_STOCK_CLASS_SPLIT' as const,
      id: generateTestId('split'),
      date: splitDate,
      stock_class_id: lot.stockClassId,
      split_ratio: { numerator: '3', denominator: '1' },
    };
    const recorded: UpdateOperation = { kind: 'create', type: 'stockClassSplit', data: split };
    expect(
      recordsToReviewForSplit(book.index, lot.stockClassId, splitDate)
        .map(({ objectId }) => objectId)
        .sort()
    ).toEqual([lot.stockIssuanceId, resulting.id, balance.id, transfer.id].sort());
    expect(findUpdateWarnings(book.index, [recorded]).map(({ kind }) => kind)).toContain('split_behind_records');

    const corrected: UpdateOperation[] = [
      recorded,
      { kind: 'edit', type: 'stockIssuance', data: { ...lot.issuance, quantity: '3000' } },
      { kind: 'edit', type: 'stockTransfer', data: { ...transfer, quantity: '1200' } },
      { kind: 'edit', type: 'stockIssuance', data: { ...resulting, quantity: '1200' } },
      { kind: 'edit', type: 'stockIssuance', data: { ...balance, quantity: '1800' } },
    ];
    expect(findUpdateWarnings(book.index, corrected)).toEqual([]);
    await applyOperations(book, corrected);

    const index = await readTestBook(book);
    expect(index.flags()).toEqual([]);
    const applied = { splits_applied: [{ split_id: split.id }] };
    expect(index.lotOf(resultId)?.lot).toMatchObject({ quantity: '1200', ...applied });
    expect(index.lotOf(balanceId)?.lot).toMatchObject({ quantity: '1800', ...applied });
    expect(index.lotOf(lot.securityId)?.lot).toMatchObject({ quantity: '3000', ...applied });
  });

  test('refuses an update that leaves a lot behind a split, and takes it with the lot stated again', async () => {
    const ctx = getContext();
    const book = await setupTestBook(ctx);
    const [before, splitDate, later] = [generateDateString(-15), generateDateString(-10), generateDateString(-5)];
    const lot = await setupStockSecurity(book, {
      withVestingTerms: true,
      issuanceOverrides: { quantity: '1000', date: before },
    });
    // The snapshot is the lot's last event
    await applyOperations(book, [{ kind: 'vestingSnapshot', securityId: lot.securityId, asOf: later, vested: '100' }]);
    const recorded: UpdateOperation = {
      kind: 'create',
      type: 'stockClassSplit',
      data: {
        object_type: 'TX_STOCK_CLASS_SPLIT',
        id: generateTestId('split'),
        date: splitDate,
        stock_class_id: lot.stockClassId,
        split_ratio: { numerator: '3', denominator: '1' },
      },
    };
    await applyOperations(book, [recorded]);
    expect((await readTestBook(book)).flags()).toMatchObject([{ kind: 'stale_lot', securityId: lot.securityId }]);
    // Its next event is refused until the lot is stated again
    const snapshot: UpdateOperation = {
      kind: 'vestingSnapshot',
      securityId: lot.securityId,
      asOf: generateDateString(-1),
      vested: '600',
    };
    await expect(applyOperations(book, [snapshot])).rejects.toThrow();

    await applyOperations(book, [
      correctLotAfter(book.index, lot.securityId, [], { snapshot: { as_of: later, vested: '300' } }),
      snapshot,
    ]);
    const index = await readTestBook(book);
    expect(index.flags()).toEqual([]);
    expect(index.lotOf(lot.securityId)?.lot).toMatchObject({ quantity: '3000', snapshot: { vested: '600' } });
  });

  test('corrects and deletes a split with the lots that took it', async () => {
    const ctx = getContext();
    const book = await setupTestBook(ctx);
    const [splitDate, vests] = [generateDateString(-10), generateDateString(300)];
    const lot = await setupStockSecurity(book, {
      issuanceOverrides: {
        quantity: '1000',
        date: generateDateString(-15),
        vestings: [{ date: vests, amount: '1000' }],
      },
    });
    const split = {
      object_type: 'TX_STOCK_CLASS_SPLIT' as const,
      id: generateTestId('split'),
      date: splitDate,
      stock_class_id: lot.stockClassId,
      split_ratio: { numerator: '2', denominator: '1' },
    };
    await recordSplit(book, split);
    const accelerated = createTestVestingAccelerationData({
      security_id: lot.securityId,
      date: generateDateString(-5),
      quantity: '500',
    });
    await applyOperations(book, [{ kind: 'create', type: 'vestingAcceleration', data: accelerated }]);
    const held = () => book.index.lotOf(lot.securityId)?.lot;
    expect(held()).toMatchObject({ quantity: '2000', splits_applied: [{ split_id: split.id }] });

    const correct = async (operation: UpdateOperation) =>
      applyOperations(book, withLotCorrections(book.index, [operation]));
    const wider = { ...split, split_ratio: { numerator: '3', denominator: '1' } };
    await correct({ kind: 'edit', type: 'stockClassSplit', data: wider });
    const tranches = (rest: string) => ({
      kind: 'tranches',
      tranches: [
        { date: accelerated.date, amount: '500' },
        { date: vests, amount: rest },
      ],
    });
    expect(held()).toMatchObject({ quantity: '3000', vesting: tranches('2500') });
    await correct({ kind: 'delete', type: 'stockClassSplit', objectId: split.id });
    expect(held()).toMatchObject({ quantity: '1000', splits_applied: [], vesting: tranches('500') });
    expect((await readTestBook(book)).flags()).toEqual([]);
  });
});
