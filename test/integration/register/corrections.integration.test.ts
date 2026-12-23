/**
 * Integration tests for corrections of stock events, and for records entered late, on OpenCapTable-v36.
 *
 * What the SDK works out off the ledger (the states, the inputs, a split's settlement) is written to the real contracts,
 * which check it again. Covers:
 *
 * - An event deleted with its results, its source recreated and transferred again
 * - A lot that two reissuances share, with the one that wrote it deleted, and settled for a split after that
 * - A transfer entered late, dated before a split its lot has taken
 * - An acceleration entered late, before a split and another acceleration
 * - An acceleration and a vesting schedule corrected, with the lot they are on
 * - A split recorded late, settled as `planSettlement` plans it
 * - Corrections that need the epochs of other classes: a converted lot's issuance deleted, a consolidated one moved
 * - A conversion corrected after the issuance of its result went, and a source recreated after a hold
 *
 * Run with:
 *
 * ```bash
 * npm run test:integration -- test/integration/register/corrections
 * ```
 */

import { accelerationOperations, restateLotAfter, restateLotAt } from '../../../src/register/restate';
import { planSettlement } from '../../../src/register/settlement';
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
  generateDateString,
  generateTestId,
  placeHolds,
  readTestBook,
  recordSplit,
  setupStockSecurity,
  setupTestBook,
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

/** The state of a lot as its issuance describes it, recreated with a `seq` above those it used. */
const recreated = (issuance: ReturnType<typeof lotOf>, seq: number): UpdateOperation => ({
  kind: 'setState',
  state: {
    security_id: issuance.security_id,
    seq,
    issue_date: issuance.date,
    last_event_date: issuance.date,
    origin_transaction_id: issuance.id,
    quantity: issuance.quantity,
    stakeholder_id: issuance.stakeholder_id,
    stock_class_id: issuance.stock_class_id,
    vesting: { kind: 'none' },
    snapshot: null,
    accelerated_since_snapshot: null,
    derived_ids: false,
  },
});

const setupLot = async (book: TestBook, overrides: NonNullable<Parameters<typeof setupStockSecurity>[1]> = {}) =>
  setupStockSecurity(book, {
    ...overrides,
    issuanceOverrides: { quantity: '100', date: ISSUED, ...overrides.issuanceOverrides },
  });

createIntegrationTestSuite('Corrections of stock events', (getContext) => {
  test('deletes a transfer with its result, and transfers the recreated lot again', async () => {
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
    await applyOperations(book, [{ kind: 'stockTransfer', transfer: first, resulting: [wrong], balance: null }]);

    const correction: UpdateOperation[] = [
      { kind: 'delete', type: 'stockTransfer', objectId: first.id },
      recreated(lot.issuance, 1),
      { kind: 'endState', securityId: wrong.security_id },
      { kind: 'delete', type: 'stockIssuance', objectId: wrong.id },
      { kind: 'stockTransfer', transfer: transfer(right), resulting: [right], balance: null },
    ];
    // Without the source the correction is refused before it is submitted
    await expect(applyOperations(book, [correction[0] as UpdateOperation])).rejects.toMatchObject({
      classification: 'correction_incomplete',
    });
    expect(findUpdateWarnings(book.index, correction)).toEqual([]);
    await applyOperations(book, correction);

    const index = await readTestBook(book);
    expect(index.flags()).toEqual([]);
    expect(index.stateOf(lot.securityId)).toBeNull();
    expect(index.record('stockIssuance', wrong.id)).toBeNull();
    expect(index.stateOf(right.security_id)?.state).toMatchObject({ quantity: '100', last_event_date: LATE });
  });

  test('keeps a shared lot when the event that wrote it is deleted, and settles it for a split', async () => {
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
      { kind: 'record', type: 'stockIssuance', data: second },
      { kind: 'stockReissuance', reissuance: writer, resulting: [shared] },
      { kind: 'stockReissuance', reissuance: other, resulting: [] },
    ]);

    const undo: UpdateOperation[] = [
      { kind: 'delete', type: 'stockReissuance', objectId: writer.id },
      recreated(first.issuance, 1),
    ];
    expect(findUpdateWarnings(book.index, undo).map(({ kind }) => kind)).toEqual(['class_total']);
    const kept = { ...shared, quantity: '200' };
    const state = book.index.stateOf(shared.security_id)?.state;
    const corrected: UpdateOperation[] = [
      ...undo,
      { kind: 'edit', type: 'stockIssuance', data: kept },
      {
        kind: 'setState',
        state: { ...(recreated(kept, 0) as Extract<UpdateOperation, { kind: 'setState' }>).state, seq: undefined },
      },
    ];
    expect(state?.quantity).toBe('300');
    expect(findUpdateWarnings(book.index, corrected)).toEqual([]);
    await applyOperations(book, corrected);

    // The lot no longer has a writer: a split takes it as the start of a lineage
    const late = split(first, '3', '1');
    const { operations, problems } = planSettlement(book.index, late, { scaled: [shared.id] });
    expect(problems).toEqual([]);
    await recordSplit(book, late, operations);
    const index = await readTestBook(book);
    expect(index.flags()).toEqual([]);
    expect(index.stateOf(shared.security_id)?.state).toMatchObject({ quantity: '600', split_epoch: 1 });
    expect(index.currentQuantity(first.securityId, LATE)).toBe('300');
  });

  test('keeps a shared lot that a reissuance of the same update results in too', async () => {
    const book = await setupTestBook(getContext());
    const first = await setupLot(book);
    const second = lotOf(first, '200', ISSUED);
    const shared = lotOf(first, '100', LATE);
    const reissuance = (source: string): OcfStockReissuance => ({
      object_type: 'TX_STOCK_REISSUANCE',
      id: generateTestId('reissuance'),
      date: LATE,
      security_id: source,
      resulting_security_ids: [shared.security_id],
    });
    const [writer, other] = [reissuance(first.securityId), reissuance(second.security_id)];
    await applyOperations(book, [
      { kind: 'record', type: 'stockIssuance', data: second },
      { kind: 'stockReissuance', reissuance: writer, resulting: [shared] },
    ]);
    const kept: UpdateOperation = { kind: 'edit', type: 'stockIssuance', data: { ...shared, quantity: '200' } };
    const operations: UpdateOperation[] = [
      { kind: 'stockReissuance', reissuance: other, resulting: [] },
      { kind: 'delete', type: 'stockReissuance', objectId: writer.id },
      recreated(first.issuance, 1),
      kept,
    ];
    operations.push({ kind: 'setState', state: restateLotAfter(book.index, shared.security_id, operations) });
    expect(findUpdateWarnings(book.index, operations)).toEqual([]);
    await applyOperations(book, operations);

    const index = await readTestBook(book);
    expect(index.flags()).toEqual([]);
    expect(index.stateOf(shared.security_id)?.state.quantity).toBe('200');
    expect(index.stateOf(first.securityId)?.state.quantity).toBe('100');
    expect(index.stateOf(second.security_id)).toBeNull();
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
      { kind: 'record', type: 'stockClass', data: target },
      { kind: 'record', type: 'stockClass', data: other },
      { kind: 'record', type: 'stockIssuance', data: source },
      { kind: 'record', type: 'stockIssuance', data: second },
    ]);
    await applyOperations(book, [
      { kind: 'stockConversion', conversion, resulting: [result], balance: null },
      {
        kind: 'stockConsolidation',
        consolidation: {
          object_type: 'TX_STOCK_CONSOLIDATION',
          id: generateTestId('consolidation'),
          date: EARLY,
          security_ids: [source.security_id, second.security_id],
          resulting_security_id: merged.security_id,
        },
        resultingIssuance: merged,
      },
    ]);

    // The conversion stays, and its source's class must not be frozen
    await applyOperations(book, [
      { kind: 'endState', securityId: result.security_id },
      { kind: 'delete', type: 'stockIssuance', objectId: result.id },
    ]);
    // As must the class of what the consolidation made
    await applyOperations(book, [
      { kind: 'edit', type: 'stockIssuance', data: { ...source, stock_class_id: other.id } },
    ]);
    // The conversion corrected after the issuance of its result went
    await applyOperations(book, [
      { kind: 'delete', type: 'stockConversion', objectId: conversion.id },
      recreated(lot.issuance, 1),
    ]);

    const index = await readTestBook(book);
    expect(index.record('stockIssuance', result.id)).toBeNull();
    expect(index.record('stockIssuance', source.id)?.data).toMatchObject({ stock_class_id: other.id });
    expect(index.stateOf(lot.securityId)?.state).toMatchObject({ quantity: '100', stock_class_id: lot.stockClassId });
  });

  test('recreates a lot that was once on hold, as of its last hold event', async () => {
    const book = await setupTestBook(getContext());
    const lot = await setupLot(book);
    // A hold is dated on the day it is written
    const today = generateDateString(0);
    const [hold] = await placeHolds(book, {
      holdType: 'STOP_TRANSFER',
      reference: generateTestId('hold'),
      date: today,
      reasonText: 'Lost certificate',
      lots: [{ security_id: lot.securityId, quantity: null, origin_issuance: lot.stockIssuanceContractId }],
    });
    if (hold === undefined) throw new Error('no hold');
    await cancelHolds(book, {
      date: today,
      holds: [{ security_id: lot.securityId, hold_id: hold.hold_id, reason_text: 'Found' }],
    });
    const ended = (await readTestBook(book)).stateOf(lot.securityId)?.state;
    if (ended === undefined) throw new Error('no state');
    expect(ended).toMatchObject({ holds: [], hold_events_through: today });
    const result = lotOf(lot, '100', today);
    const transfer = createTestStockTransferData({
      security_id: lot.securityId,
      date: today,
      quantity: '100',
      resulting_security_ids: [result.security_id],
    });
    await applyOperations(book, [{ kind: 'stockTransfer', transfer, resulting: [result], balance: null }]);
    // One that was on hold is recreated with the `seq` after its last, and with the date of its hold events
    const { state } = recreated(lot.issuance, ended.seq + 1) as Extract<UpdateOperation, { kind: 'setState' }>;
    const undo = (hold_events_through: string | null): UpdateOperation[] => [
      { kind: 'delete', type: 'stockTransfer', objectId: transfer.id },
      { kind: 'setState', state: { ...state, last_event_date: today, hold_events_through, derived_ids: true } },
      { kind: 'endState', securityId: result.security_id },
      { kind: 'delete', type: 'stockIssuance', objectId: result.id },
    ];
    await expect(applyOperations(book, undo(null))).rejects.toThrow('hold_events_through');
    await applyOperations(book, undo(today));

    const index = await readTestBook(book);
    expect(index.flags()).toEqual([]);
    expect(index.stateOf(lot.securityId)?.state).toMatchObject({
      quantity: '100',
      holds: [],
      hold_events_through: today,
      derived_ids: true,
    });
  });

  test('writes a transfer entered late, dated before a split its lot has taken', async () => {
    const book = await setupTestBook(getContext());
    const lot = await setupLot(book);
    await recordSplit(book, split(lot, '2', '1'));
    const other = lotOf(lot, '50', ISSUED);
    // The lot as an event after the split leaves it
    await applyOperations(book, [{ kind: 'record', type: 'stockIssuance', data: other }]);
    await applyOperations(book, [
      {
        kind: 'setState',
        state: {
          ...(recreated(other, 0) as Extract<UpdateOperation, { kind: 'setState' }>).state,
          seq: undefined,
          last_event_date: LATE,
          quantity: '100',
        },
      },
    ]);
    expect(book.index.stateOf(other.security_id)?.state).toMatchObject({ quantity: '100', split_epoch: 1 });

    const result = lotOf(lot, '50', EARLY);
    const late: UpdateOperation = {
      kind: 'stockTransfer',
      transfer: createTestStockTransferData({
        security_id: other.security_id,
        date: EARLY,
        quantity: '50',
        resulting_security_ids: [result.security_id],
      }),
      resulting: [result],
      balance: null,
    };
    await expect(applyOperations(book, [late])).rejects.toThrow();
    await applyOperations(book, [
      { kind: 'setState', state: restateLotAt(book.index, other.security_id, EARLY) },
      late,
    ]);

    const index = await readTestBook(book);
    expect(index.flags()).toEqual([]);
    expect(index.stateOf(result.security_id)?.state).toMatchObject({ quantity: '50', split_epoch: 0 });
    expect(index.currentQuantity(result.security_id, LATE)).toBe('100');
  });

  test('writes an acceleration entered late as if it had come in order', async () => {
    const book = await setupTestBook(getContext());
    const vests = generateDateString(300);
    const lot = await setupLot(book, { issuanceOverrides: { vestings: [{ date: vests, amount: '100' }] } });
    await recordSplit(book, split(lot, '2', '1'));
    const accelerate = (date: string, quantity: string) =>
      createTestVestingAccelerationData({ security_id: lot.securityId, date, quantity });
    const inOrder = accelerationOperations(book.index, accelerate(LATE, '20'));
    expect(inOrder).toHaveLength(1);
    await applyOperations(book, inOrder);
    const late = accelerationOperations(book.index, accelerate(EARLY, '10'));
    expect(late).toHaveLength(2);
    await applyOperations(book, late);

    expect((await readTestBook(book)).stateOf(lot.securityId)?.state).toMatchObject({
      quantity: '200',
      split_epoch: 1,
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
    await applyOperations(book, accelerationOperations(book.index, wrong));

    const correct = async (operation: UpdateOperation) => {
      expect(findUpdateWarnings(book.index, [operation]).map(({ kind }) => kind)).toEqual(['vesting_differs']);
      const state = restateLotAfter(book.index, lot.securityId, [operation]);
      const corrected: UpdateOperation[] = [operation, { kind: 'setState', state }];
      expect(findUpdateWarnings(book.index, corrected)).toEqual([]);
      await applyOperations(book, corrected);
      return book.index.stateOf(lot.securityId)?.state.vesting;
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
    expect(() => restateLotAt(book.index, lot.securityId, EARLY)).toThrow(`as of ${LATE}`);
    const state = restateLotAt(book.index, lot.securityId, EARLY, { snapshot: null });
    await applyOperations(book, [{ kind: 'setState', state }]);
    expect(book.index.stateOf(lot.securityId)?.state).toMatchObject({ last_event_date: EARLY, snapshot: null });
  });

  test('records a split late, settled as planned from the book', async () => {
    const book = await setupTestBook(getContext());
    const before = await setupLot(book, { issuanceOverrides: { quantity: '101' } });
    const vestings = [
      { date: LATE, amount: '11' },
      { date: generateDateString(300), amount: '22' },
    ];
    const scaled = { ...lotOf(before, '33', LATE), vestings };
    const stated = lotOf(before, '45', LATE);
    const [part, rest, merged] = [lotOf(before, '61', LATE), lotOf(before, '40', LATE), lotOf(before, '61', LATE)];
    await applyOperations(book, [
      { kind: 'record', type: 'stockIssuance', data: scaled },
      { kind: 'record', type: 'stockIssuance', data: stated },
      {
        kind: 'stockTransfer',
        transfer: createTestStockTransferData({
          security_id: before.securityId,
          date: LATE,
          quantity: '61',
          resulting_security_ids: [part.security_id],
          balance_security_id: rest.security_id,
        }),
        resulting: [part],
        balance: rest,
      },
      {
        kind: 'stockConsolidation',
        consolidation: {
          object_type: 'TX_STOCK_CONSOLIDATION',
          id: generateTestId('consolidation'),
          date: LATE,
          security_ids: [part.security_id],
          resulting_security_id: merged.security_id,
        },
        resultingIssuance: merged,
      },
    ]);

    const late = split(before, '3', '2');
    const { operations, problems } = planSettlement(book.index, late, { scaled: [scaled.id] });
    expect(problems).toEqual([]);
    await recordSplit(book, late, operations);

    const index = await readTestBook(book);
    expect(index.flags()).toEqual([]);
    const quantityOf = (securityId: string) => index.stateOf(securityId)?.state.quantity;
    expect(quantityOf(merged.security_id)).toBe('91.5');
    expect(quantityOf(rest.security_id)).toBe('60');
    expect(quantityOf(scaled.security_id)).toBe('49.5');
    expect(quantityOf(stated.security_id)).toBe('45');
  });

  test('settles a lot whose vesting schedule the split rounds to nothing', async () => {
    const book = await setupTestBook(getContext());
    const before = await setupLot(book);
    const dust = { ...lotOf(before, '100', LATE), vestings: [{ date: LATE, amount: '0.0000000005' }] };
    await applyOperations(book, [{ kind: 'record', type: 'stockIssuance', data: dust }]);

    const late = split(before, '1', '10');
    const { operations, problems } = planSettlement(book.index, late, { scaled: [dust.id] });
    expect(problems).toEqual([]);
    await recordSplit(book, late, operations);

    const index = await readTestBook(book);
    expect(index.flags()).toEqual([]);
    expect(index.stateOf(dust.security_id)?.state).toMatchObject({
      quantity: '10',
      vesting: { kind: 'tranches', tranches: [] },
    });
  });
});
