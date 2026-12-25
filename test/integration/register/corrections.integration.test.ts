/**
 * Integration tests for corrections of stock events, and for records entered late, on OpenCapTable-v36.
 *
 * What the SDK works out off the ledger (the lots' corrections, the inputs) is written to the real contracts, which check
 * it again. Covers:
 *
 * - An event deleted with its result, and its source transferred again
 * - A lot that two reissuances share, with the one that wrote it deleted
 * - A lot that transfers share, which one joins and the one that wrote it leaves
 * - Issuances corrected around events that cross classes
 * - An event deleted from a lot that was once on hold
 * - A transfer entered late, dated before a split its lot has taken
 * - An acceleration entered late, before a split and another acceleration
 * - An acceleration and a vesting schedule corrected, with the lot they are on
 * - A lot set back before its snapshot
 * - A warrant whose transfer is deleted
 *
 * Run with:
 *
 * ```bash
 * npm run test:integration -- test/integration/register/corrections
 * ```
 */

import { correctLotAfter, withLotCorrections } from '../../../src/register/lotCorrections';
import { findUpdateWarnings } from '../../../src/register/warnings';
import type { OcfStockClassSplit, OcfStockReissuance } from '../../../src/types/native';
import type { UpdateOperation } from '../../../src/types/register';
import { createIntegrationTestSuite } from '../setup';
import {
  applyOperations,
  cancelHolds,
  createTestStockClassData,
  createTestStockConversionData,
  createTestStockIssuanceData,
  createTestStockTransferData,
  createTestVestingAccelerationData,
  createTestWarrantTransferData,
  generateDateString,
  generateTestId,
  placeHolds,
  readTestBook,
  recordSplit,
  setupStockSecurity,
  setupTestBook,
  setupWarrantSecurity,
  type TestBook,
} from '../utils';

const ISSUED = generateDateString(-40);
const EARLY = generateDateString(-30);
const SPLIT_DATE = generateDateString(-20);
const LATE = generateDateString(-10);

type Lot = Awaited<ReturnType<typeof setupStockSecurity>>;

const split = (lot: Lot, numerator: string, denominator: string): OcfStockClassSplit => ({
  object_type: 'TX_STOCK_CLASS_SPLIT',
  id: generateTestId('split'),
  date: SPLIT_DATE,
  stock_class_id: lot.stockClassId,
  split_ratio: { numerator, denominator },
});

const lotOf = (lot: Lot, quantity: string, date: string) =>
  createTestStockIssuanceData({
    id: generateTestId('issuance'),
    security_id: generateTestId('lot'),
    stakeholder_id: lot.stakeholderId,
    stock_class_id: lot.stockClassId,
    quantity,
    date,
  });

const setupLot = async (book: TestBook, overrides: NonNullable<Parameters<typeof setupStockSecurity>[1]> = {}) =>
  setupStockSecurity(book, {
    ...overrides,
    issuanceOverrides: { quantity: '100', date: ISSUED, ...overrides.issuanceOverrides },
  });

createIntegrationTestSuite('Corrections of stock events', (getContext) => {
  test('deletes a transfer with its result, and transfers the lot again', async () => {
    const book = await setupTestBook(getContext());
    const lot = await setupLot(book);
    const [wrong, right] = [lotOf(lot, '100', EARLY), lotOf(lot, '100', LATE)];
    const transfer = (result: typeof wrong) =>
      createTestStockTransferData({
        security_id: lot.securityId,
        date: result.date,
        quantity: '100',
        resulting_security_ids: [result.security_id],
      });
    const first = transfer(wrong);
    await applyOperations(book, [{ kind: 'create', type: 'stockTransfer', data: first, outputs: [wrong] }]);
    expect(book.index.lotOf(lot.securityId)?.lot.ended).not.toBeNull();

    const correction: UpdateOperation[] = [
      { kind: 'delete', type: 'stockTransfer', objectId: first.id },
      { kind: 'delete', type: 'stockIssuance', objectId: wrong.id },
      { kind: 'create', type: 'stockTransfer', data: transfer(right), outputs: [right] },
    ];
    // The issuance of a transfer that stays is not deleted
    await expect(applyOperations(book, [correction[1] as UpdateOperation])).rejects.toThrow();
    expect(findUpdateWarnings(book.index, correction)).toEqual([]);
    await applyOperations(book, correction);

    const index = await readTestBook(book);
    expect(index.flags()).toEqual([]);
    expect(index.lotOf(lot.securityId)?.lot).toMatchObject({
      quantity: '100',
      ended: { wrote: [right.security_id] },
    });
    expect(index.record('stockIssuance', wrong.id)).toBeNull();
    expect(index.lotOf(wrong.security_id)).toBeNull();
    expect(index.lotOf(right.security_id)?.lot).toMatchObject({ quantity: '100', last_event_date: LATE });
  });

  test('keeps a shared lot when the event that wrote it is deleted', async () => {
    const book = await setupTestBook(getContext());
    const first = await setupLot(book);
    const second = lotOf(first, '200', ISSUED);
    const shared = lotOf(first, '300', LATE);
    const reissuance = (source: string): OcfStockReissuance => ({
      object_type: 'TX_STOCK_REISSUANCE',
      id: generateTestId('reissuance'),
      date: LATE,
      security_id: source,
      resulting_security_ids: [shared.security_id],
    });
    const [writer, other] = [reissuance(first.securityId), reissuance(second.security_id)];
    await applyOperations(book, [
      { kind: 'create', type: 'stockIssuance', data: second },
      { kind: 'create', type: 'stockReissuance', data: writer, outputs: [shared] },
      { kind: 'create', type: 'stockReissuance', data: other },
    ]);

    const undo: UpdateOperation = { kind: 'delete', type: 'stockReissuance', objectId: writer.id };
    expect(findUpdateWarnings(book.index, [undo]).map(({ kind }) => kind)).toEqual(['shared_lot']);
    const corrected: UpdateOperation[] = [
      undo,
      { kind: 'edit', type: 'stockIssuance', data: { ...shared, quantity: '200' } },
    ];
    expect(findUpdateWarnings(book.index, corrected)).toEqual([]);
    await applyOperations(book, corrected);

    const index = await readTestBook(book);
    expect(index.flags()).toEqual([]);
    expect(index.lotOf(shared.security_id)?.lot).toMatchObject({
      quantity: '200',
      // The event that stays and names it
      written_by: { objectId: other.id },
    });
    expect(index.lotOf(first.securityId)?.lot).toMatchObject({ quantity: '100', ended: null });
    expect(index.lotOf(second.security_id)?.lot.ended).not.toBeNull();
  });

  test('adds up the transfers that share a lot, also as one joins and one goes', async () => {
    const book = await setupTestBook(getContext());
    const first = await setupLot(book);
    const [second, third] = [lotOf(first, '200', ISSUED), lotOf(first, '50', ISSUED)];
    const shared = lotOf(first, '300', LATE);
    const transfer = (source: string, quantity: string) =>
      createTestStockTransferData({
        security_id: source,
        date: LATE,
        quantity,
        resulting_security_ids: [shared.security_id],
      });
    const [writer, other, late] = [
      transfer(first.securityId, '100'),
      transfer(second.security_id, '200'),
      transfer(third.security_id, '50'),
    ];
    const holding = (quantity: string): UpdateOperation => ({
      kind: 'edit',
      type: 'stockIssuance',
      data: { ...shared, quantity },
    });
    await applyOperations(book, [
      { kind: 'create', type: 'stockIssuance', data: second },
      { kind: 'create', type: 'stockIssuance', data: third },
      { kind: 'create', type: 'stockTransfer', data: other },
      { kind: 'create', type: 'stockTransfer', data: writer, outputs: [shared] },
    ]);
    expect(book.index.lotOf(shared.security_id)?.lot).toMatchObject({
      written_by: { objectId: writer.id },
      also_from: [{ objectId: other.id }],
    });

    const join: UpdateOperation = { kind: 'create', type: 'stockTransfer', data: late };
    await expect(applyOperations(book, [join])).rejects.toThrow('must hold exactly');
    await applyOperations(book, [join, holding('350')]);

    const undo: UpdateOperation = { kind: 'delete', type: 'stockTransfer', objectId: writer.id };
    await expect(applyOperations(book, [undo])).rejects.toThrow('must hold exactly');
    await applyOperations(book, [undo, holding('250')]);

    const index = await readTestBook(book);
    expect(index.flags()).toEqual([]);
    expect(index.lotOf(shared.security_id)?.lot).toMatchObject({ quantity: '250', references: 1 });
    expect(index.lotOf(first.securityId)?.lot).toMatchObject({ quantity: '100', ended: null });
  });

  test('adds a transfer to the lot of a conversion, but not to its balance', async () => {
    const book = await setupTestBook(getContext());
    const first = await setupLot(book);
    const second = lotOf(first, '200', ISSUED);
    const [converted, balance] = [lotOf(first, '40', LATE), lotOf(first, '60', LATE)];
    const conversion = createTestStockConversionData({
      security_id: first.securityId,
      quantity_converted: '40',
      date: LATE,
      resulting_security_ids: [converted.security_id],
      balance_security_id: balance.security_id,
    });
    await applyOperations(book, [
      { kind: 'create', type: 'stockIssuance', data: second },
      { kind: 'create', type: 'stockConversion', data: conversion, outputs: [converted, balance] },
    ]);

    const into = (securityId: string): UpdateOperation => ({
      kind: 'create',
      type: 'stockTransfer',
      data: createTestStockTransferData({
        security_id: second.security_id,
        date: LATE,
        quantity: '200',
        resulting_security_ids: [securityId],
      }),
    });
    await expect(applyOperations(book, [into(balance.security_id)])).rejects.toThrow('must hold exactly');
    await expect(applyOperations(book, [into(converted.security_id)])).rejects.toThrow('must hold at least');
    await applyOperations(book, [
      into(converted.security_id),
      { kind: 'edit', type: 'stockIssuance', data: { ...converted, quantity: '240' } },
    ]);
    const index = await readTestBook(book);
    expect(index.flags()).toEqual([]);
    expect(index.lotOf(converted.security_id)?.lot).toMatchObject({ quantity: '240', references: 1 });
  });

  test('corrects issuances around events that cross classes', async () => {
    const book = await setupTestBook(getContext());
    const lot = await setupLot(book);
    const [target, other] = [createTestStockClassData(), createTestStockClassData()];
    const inClass = (stockClassId: string, quantity: string, date: string) => ({
      ...lotOf(lot, quantity, date),
      stock_class_id: stockClassId,
    });
    const [source, second] = [inClass(target.id, '100', ISSUED), inClass(target.id, '100', ISSUED)];
    const [result, merged] = [inClass(target.id, '100', EARLY), inClass(target.id, '200', EARLY)];
    const conversion = createTestStockConversionData({
      security_id: lot.securityId,
      quantity_converted: '100',
      date: EARLY,
      resulting_security_ids: [result.security_id],
    });
    await applyOperations(book, [
      { kind: 'create', type: 'stockClass', data: target },
      { kind: 'create', type: 'stockClass', data: other },
      { kind: 'create', type: 'stockIssuance', data: source },
      { kind: 'create', type: 'stockIssuance', data: second },
    ]);
    await applyOperations(book, [
      { kind: 'create', type: 'stockConversion', data: conversion, outputs: [result] },
      {
        kind: 'create',
        type: 'stockConsolidation',
        data: {
          object_type: 'TX_STOCK_CONSOLIDATION',
          id: generateTestId('consolidation'),
          date: EARLY,
          security_ids: [source.security_id, second.security_id],
          resulting_security_id: merged.security_id,
        },
        outputs: [merged],
      },
    ]);

    // The result of a conversion may be in another class, corrected with its quantity
    await applyOperations(book, [
      { kind: 'edit', type: 'stockIssuance', data: { ...result, stock_class_id: other.id, quantity: '150' } },
    ]);
    expect(book.index.lotOf(result.security_id)?.lot).toMatchObject({ quantity: '150', stock_class_id: other.id });
    // Within one class the sum of a consolidation holds, so the wrong quantity is refused; across two it is the writer's
    const moved = (data: typeof source): UpdateOperation => ({
      kind: 'edit',
      type: 'stockIssuance',
      data: { ...data, stock_class_id: other.id },
    });
    await expect(
      applyOperations(book, [{ kind: 'edit', type: 'stockIssuance', data: { ...merged, quantity: '150' } }])
    ).rejects.toThrow('TX_STOCK_CONSOLIDATION');
    await applyOperations(book, [moved(source)]);
    await applyOperations(book, [second, merged].map(moved));
    // The conversion goes, with the issuance of its result
    await applyOperations(book, [
      { kind: 'delete', type: 'stockConversion', objectId: conversion.id },
      { kind: 'delete', type: 'stockIssuance', objectId: result.id },
    ]);

    const index = await readTestBook(book);
    expect(index.flags()).toEqual([]);
    expect(index.record('stockIssuance', result.id)).toBeNull();
    expect(index.lotOf(merged.security_id)?.lot.stock_class_id).toBe(other.id);
    expect(index.lotOf(lot.securityId)?.lot).toMatchObject({
      quantity: '100',
      stock_class_id: lot.stockClassId,
      ended: null,
    });
  });

  test('reopens a lot that was once on hold, with its hold history', async () => {
    const book = await setupTestBook(getContext());
    const lot = await setupLot(book);
    // A hold is dated on the day it is written
    const today = generateDateString(0);
    const [hold] = await placeHolds(book, {
      holdType: 'STOP_TRANSFER',
      reference: generateTestId('hold'),
      date: today,
      reasonText: 'Lost certificate',
      lots: [{ security_id: lot.securityId, quantity: null, issuance_cid: lot.stockIssuanceContractId }],
    });
    if (hold === undefined) throw new Error('no hold');
    await cancelHolds(book, {
      date: today,
      holds: [{ security_id: lot.securityId, hold_id: hold.hold_id, reason_text: 'Found' }],
    });
    const before = (await readTestBook(book)).lotOf(lot.securityId)?.lot;
    if (before === undefined) throw new Error('no lot');
    expect(before).toMatchObject({ holds: [], hold_events_through: today });
    const result = lotOf(lot, '100', today);
    const transfer = createTestStockTransferData({
      security_id: lot.securityId,
      date: today,
      quantity: '100',
      resulting_security_ids: [result.security_id],
    });
    await applyOperations(book, [{ kind: 'create', type: 'stockTransfer', data: transfer, outputs: [result] }]);
    await applyOperations(book, [
      { kind: 'delete', type: 'stockTransfer', objectId: transfer.id },
      { kind: 'delete', type: 'stockIssuance', objectId: result.id },
    ]);

    const index = await readTestBook(book);
    expect(index.flags()).toEqual([]);
    const after = index.lotOf(lot.securityId)?.lot;
    expect(after).toMatchObject({ quantity: '100', holds: [], hold_events_through: today, ended: null });
    // No hold derives its ID from a number that one before it used
    expect(after?.seq).toBeGreaterThan(before.seq);
  });

  test('writes a transfer entered late, dated before a split its lot has taken', async () => {
    const book = await setupTestBook(getContext());
    const vests = generateDateString(300);
    const lot = await setupLot(book, { issuanceOverrides: { vestings: [{ date: vests, amount: '50' }] } });
    await recordSplit(book, split(lot, '2', '1'));
    // The acceleration brings the lot through the split
    const accelerated = createTestVestingAccelerationData({ security_id: lot.securityId, date: LATE, quantity: '10' });
    await applyOperations(book, [{ kind: 'create', type: 'vestingAcceleration', data: accelerated }]);
    expect(book.index.lotOf(lot.securityId)?.lot).toMatchObject({ quantity: '200', last_event_date: LATE });

    const [result, balance] = [
      lotOf(lot, '50', EARLY),
      { ...lotOf(lot, '50', EARLY), vestings: lot.issuance.vestings },
    ];
    const late: UpdateOperation = {
      kind: 'create',
      type: 'stockTransfer',
      data: createTestStockTransferData({
        security_id: lot.securityId,
        date: EARLY,
        quantity: '50',
        resulting_security_ids: [result.security_id],
        balance_security_id: balance.security_id,
      }),
      outputs: [result, balance],
    };
    await expect(applyOperations(book, [late])).rejects.toThrow();
    await applyOperations(book, [correctLotAfter(book.index, lot.securityId, [], { date: EARLY }), late]);

    const index = await readTestBook(book);
    expect(index.flags()).toEqual([]);
    expect(index.lotOf(result.security_id)?.lot).toMatchObject({ quantity: '50', splits_applied: [] });
    expect(index.currentQuantity(result.security_id, LATE)).toBe('100');
  });

  test('writes an acceleration entered late as if it had come in order', async () => {
    const book = await setupTestBook(getContext());
    const vests = generateDateString(300);
    const lot = await setupLot(book, { issuanceOverrides: { vestings: [{ date: vests, amount: '100' }] } });
    await recordSplit(book, split(lot, '2', '1'));
    const accelerate = (date: string, quantity: string): UpdateOperation[] =>
      withLotCorrections(book.index, [
        {
          kind: 'create',
          type: 'vestingAcceleration',
          data: createTestVestingAccelerationData({ security_id: lot.securityId, date, quantity }),
        },
      ]);
    const inOrder = accelerate(LATE, '20');
    expect(inOrder).toHaveLength(1);
    await applyOperations(book, inOrder);
    const late = accelerate(EARLY, '10');
    expect(late).toHaveLength(2);
    await applyOperations(book, late);

    expect((await readTestBook(book)).lotOf(lot.securityId)?.lot).toMatchObject({
      quantity: '200',
      vesting: {
        kind: 'tranches',
        tranches: [
          { date: EARLY, amount: '20' },
          { date: LATE, amount: '20' },
          { date: vests, amount: '160' },
        ],
      },
    });
  });

  test('states a lot again after a corrected acceleration and schedule', async () => {
    const book = await setupTestBook(getContext());
    const [first, last] = [generateDateString(300), generateDateString(600)];
    const lot = await setupLot(book, {
      issuanceOverrides: {
        vestings: [
          { date: first, amount: '50' },
          { date: last, amount: '50' },
        ],
      },
    });
    const wrong = createTestVestingAccelerationData({ security_id: lot.securityId, date: EARLY, quantity: '60' });
    await applyOperations(book, [{ kind: 'create', type: 'vestingAcceleration', data: wrong }]);

    const correct = async (operation: UpdateOperation) => {
      expect(findUpdateWarnings(book.index, [operation]).map(({ kind }) => kind)).toEqual(['lot_to_correct']);
      // The ledger refuses a lot left behind its records
      await expect(applyOperations(book, [operation])).rejects.toThrow();
      const corrected = withLotCorrections(book.index, [operation]);
      expect(findUpdateWarnings(book.index, corrected)).toEqual([]);
      await applyOperations(book, corrected);
      return book.index.lotOf(lot.securityId)?.lot.vesting;
    };
    expect(await correct({ kind: 'edit', type: 'vestingAcceleration', data: { ...wrong, quantity: '6' } })).toEqual({
      kind: 'tranches',
      tranches: [
        { date: EARLY, amount: '6' },
        { date: first, amount: '44' },
        { date: last, amount: '50' },
      ],
    });
    const vestings = [{ date: last, amount: '100' }];
    expect(await correct({ kind: 'edit', type: 'stockIssuance', data: { ...lot.issuance, vestings } })).toEqual({
      kind: 'tranches',
      tranches: [
        { date: EARLY, amount: '6' },
        { date: last, amount: '94' },
      ],
    });
    expect(await correct({ kind: 'delete', type: 'vestingAcceleration', objectId: wrong.id })).toEqual({
      kind: 'tranches',
      tranches: vestings,
    });
    expect((await readTestBook(book)).flags()).toEqual([]);
  });

  test('sets a lot back before its snapshot only without it', async () => {
    const book = await setupTestBook(getContext());
    const lot = await setupLot(book, { withVestingTerms: true });
    await applyOperations(book, [{ kind: 'vestingSnapshot', securityId: lot.securityId, asOf: LATE, vested: '40' }]);
    expect(() => correctLotAfter(book.index, lot.securityId, [], { date: EARLY })).toThrow(`as of ${LATE}`);
    await applyOperations(book, [correctLotAfter(book.index, lot.securityId, [], { date: EARLY, snapshot: null })]);
    expect(book.index.lotOf(lot.securityId)?.lot).toMatchObject({ last_event_date: EARLY, snapshot: null });
  });

  test('ends a warrant with its transfer, once, and reopens it when the transfer is deleted', async () => {
    const book = await setupTestBook(getContext());
    const warrant = await setupWarrantSecurity(book, { warrantIssuanceOverrides: { date: ISSUED } });
    const result = {
      ...warrant.issuance,
      id: generateTestId('warrant'),
      security_id: generateTestId('warrant-lot'),
      date: LATE,
    };
    const transfer = (): UpdateOperation & { data: { id: string } } => ({
      kind: 'create',
      type: 'warrantTransfer',
      data: createTestWarrantTransferData({
        security_id: warrant.securityId,
        date: LATE,
        resulting_security_ids: [result.security_id],
      }),
    });
    const first = transfer();
    await applyOperations(book, [{ kind: 'create', type: 'warrantIssuance', data: result }, first]);
    const held = () => book.index.nonStockOf(warrant.securityId)?.security;
    expect(held()?.ended).toMatchObject({ ended_by: { objectId: first.data.id }, date: LATE });
    await expect(applyOperations(book, [transfer()])).rejects.toThrow();

    await applyOperations(book, [
      { kind: 'delete', type: 'warrantTransfer', objectId: first.data.id },
      { kind: 'delete', type: 'warrantIssuance', objectId: result.id },
    ]);
    expect(held()?.ended).toBeNull();
    expect((await readTestBook(book)).flags()).toEqual([]);
  });
});
