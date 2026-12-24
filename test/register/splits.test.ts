import fc from 'fast-check';

import { OcpValidationError } from '../../src/errors';
import {
  applySplits,
  findHold,
  floorMulDiv,
  fromUnits,
  isCurrentLot,
  isStopped,
  scaleQuantityAcross,
  scaleTranches,
  settlementHolds,
  splitsDatedIn,
  splitsThrough,
  stopHolds,
  toUnits,
  vestedBy,
} from '../../src/register';
import type { Vesting } from '../../src/types/native';
import type { OpenHold, RegisterResult, StockLotState } from '../../src/types/register';
import { split, stockLot } from './registerFixtures';

const SPLIT_DAY = '2025-01-10';

function applied(result: RegisterResult<StockLotState>): StockLotState {
  if (!result.ok) throw new Error(`expected the splits to apply: ${result.message}`);
  return result.value;
}

function settlementHold(overrides: Partial<OpenHold> = {}): OpenHold {
  return {
    hold_id: 'HOLD-1',
    hold_type: 'REGISTER_SETTLEMENT',
    reference: 'T-1',
    date: '2025-01-05',
    quantity: '100',
    void: false,
    ...overrides,
  };
}

describe('the splits of a class', () => {
  const splits = [split('SPLIT-1', SPLIT_DAY, '2', '1'), split('SPLIT-2', '2025-02-01', '3', '1')];

  test('a record states its quantity in the units of the splits dated on or before it', () => {
    const through = (date: string): string[] => splitsThrough(splits, date).map(({ split_id }) => split_id);
    expect(through('2025-01-09')).toEqual([]);
    expect(through(SPLIT_DAY)).toEqual(['SPLIT-1']);
    expect(through('2025-01-31')).toEqual(['SPLIT-1']);
    expect(through('2025-02-01')).toEqual(['SPLIT-1', 'SPLIT-2']);
  });

  test('selects the splits dated after one date and on or before another', () => {
    expect(splitsDatedIn(splits, '2025-01-09', SPLIT_DAY).map((s) => s.split_id)).toEqual(['SPLIT-1']);
    expect(splitsDatedIn(splits, SPLIT_DAY, '2025-02-01').map((s) => s.split_id)).toEqual(['SPLIT-2']);
    expect(splitsDatedIn(splits, SPLIT_DAY, '2025-01-31')).toEqual([]);
  });

  test('rejects a date that is not an exact YYYY-MM-DD', () => {
    expect(() => splitsThrough(splits, '2025-01-10T00:00:00Z')).toThrow(OcpValidationError);
    expect(() => splitsThrough(splits, '2025-02-30')).toThrow(OcpValidationError);
  });

  test('rejects a date that is not a string at runtime', () => {
    for (const value of [null, undefined, 20250110]) {
      expect(() => splitsThrough(splits, value as never)).toThrow(OcpValidationError);
    }
  });
});

describe('applySplits', () => {
  test('a lot is stale once its class’s splits up to its last event are no longer those it applied', () => {
    const taken = split('SPLIT-1', SPLIT_DAY, '2', '1');
    const lot = stockLot({ last_event_date: SPLIT_DAY, splits_applied: [taken] });
    expect(isCurrentLot([taken], lot)).toBe(true);
    // Equal ratios written another way, and a split after the lot's last event, change nothing
    expect(isCurrentLot([split('SPLIT-1', SPLIT_DAY, '2.0', '1.00'), split('L', '2025-02-01', '2', '1')], lot)).toBe(
      true
    );
    expect(isCurrentLot([], lot)).toBe(false);
    expect(isCurrentLot([split('SPLIT-1', SPLIT_DAY, '3', '1')], lot)).toBe(false);
    expect(isCurrentLot([split('EARLY', '2024-06-01', '2', '1'), taken], lot)).toBe(false);
  });

  test('a stale lot fails closed', () => {
    const lot = stockLot({ last_event_date: SPLIT_DAY });
    expect(applySplits([split('SPLIT-1', SPLIT_DAY, '2', '1')], '2025-01-12', lot)).toEqual({
      ok: false,
      message:
        'security S-A1 is stale: its quantities reflect splits none and its class now has SPLIT-1 dated on or before ' +
        '2025-01-10; correct the lot with UpdateCorrectLot',
    });
  });

  test('is applied lazily: an event before the split leaves it unapplied, one on its day applies it', () => {
    const splits = [split('SPLIT-1', SPLIT_DAY, '2', '1')];
    const before = applied(applySplits(splits, '2025-01-09', stockLot()));
    expect([before.quantity, before.splits_applied.length, before.last_event_date]).toEqual(['600', 0, '2025-01-09']);
    const onDay = applied(applySplits(splits, SPLIT_DAY, before));
    expect([onDay.quantity, onDay.splits_applied.length, onDay.last_event_date]).toEqual(['1200', 1, SPLIT_DAY]);
    // A later event applies nothing again.
    const later = applied(applySplits(splits, '2025-03-01', onDay));
    expect([later.quantity, later.splits_applied.length]).toEqual(['1200', 1]);
  });

  test('steps through a 2:1 then a 3:1 split in date order', () => {
    const splits = [split('SPLIT-1', SPLIT_DAY, '2', '1'), split('SPLIT-2', '2025-01-11', '3', '1')];
    const both = applied(applySplits(splits, '2025-01-11', stockLot({ quantity: '100' })));
    expect([both.quantity, both.splits_applied.length]).toEqual(['600', 2]);
    const first = applied(applySplits(splits, SPLIT_DAY, stockLot({ quantity: '100' })));
    expect([first.quantity, first.splits_applied.length]).toEqual(['200', 1]);
    const second = applied(applySplits(splits, '2025-01-11', first));
    expect([second.quantity, second.splits_applied.length]).toEqual(['600', 2]);
  });

  test('floors step by step, never by the product of the ratios', () => {
    const splits = [split('SPLIT-1', SPLIT_DAY, '2', '3'), split('SPLIT-2', '2025-01-11', '3', '2')];
    const state = applied(applySplits(splits, '2025-01-11', stockLot({ quantity: '100' })));
    expect(state.quantity).toBe('99.9999999999');
    expect(scaleQuantityAcross('100', splits, '2024-01-01', '2025-01-11')).toBe('99.9999999999');
  });

  test('an issuance dated on the split’s day is already post-split', () => {
    const splits = [split('SPLIT-1', SPLIT_DAY, '2', '1')];
    const issued = stockLot({
      security_id: 'S-NEW',
      quantity: '10',
      last_event_date: SPLIT_DAY,
      splits_applied: splits,
    });
    expect(applied(applySplits(splits, '2025-01-15', issued)).quantity).toBe('10');
  });

  test('floors the quantity and the tranches cumulatively', () => {
    const tranches: Vesting[] = [
      { date: '2024-06-01', amount: '40' },
      { date: '2025-06-01', amount: '60' },
    ];
    const state = applied(
      applySplits([split('SPLIT-1', SPLIT_DAY, '2', '3')], SPLIT_DAY, {
        ...stockLot({ security_id: 'S-T', quantity: '100' }),
        vesting: { kind: 'tranches', tranches },
      })
    );
    // 100 × 2/3 floors to 66.6666666666; cumulative tranches 40 → 26.6666666666, 100 → 66.6666666666.
    expect(state.quantity).toBe('66.6666666666');
    expect(state.vesting).toEqual({
      kind: 'tranches',
      tranches: [
        { date: '2024-06-01', amount: '26.6666666666' },
        { date: '2025-06-01', amount: '40' },
      ],
    });
  });

  test('a split that floors the quantity to zero fails closed', () => {
    const state = stockLot({ security_id: 'S-TINY', quantity: '0.0000000001' });
    expect(applySplits([split('SPLIT-1', SPLIT_DAY, '1', '10')], SPLIT_DAY, state)).toEqual({
      ok: false,
      message: 'split SPLIT-1 floors security S-TINY to zero; retire the fraction with a record dated before the split',
    });
  });

  test('a split that floors every tranche to zero leaves a schedule that vests nothing', () => {
    const tiny = stockLot({
      security_id: 'S-T',
      quantity: '10',
      vesting: { kind: 'tranches', tranches: [{ date: '2024-06-01', amount: '0.0000000001' }] },
    });
    expect(applySplits([split('SPLIT-1', SPLIT_DAY, '1', '10')], SPLIT_DAY, tiny)).toMatchObject({
      ok: true,
      value: { quantity: '1', vesting: { kind: 'tranches', tranches: [] } },
    });
    expect(
      scaleTranches({ numerator: '1', denominator: '10' }, [
        { date: '2024-06-01', amount: '0.0000000005' },
        { date: '2024-07-01', amount: '0.0000000005' },
        { date: '2024-08-01', amount: '20' },
      ])
    ).toEqual([
      { date: '2024-07-01', amount: '0.0000000001' },
      { date: '2024-08-01', amount: '2' },
    ]);
  });

  test('scales the snapshot, and voids a settlement hold without scaling its quantity', () => {
    const hold = settlementHold({ quantity: '30' });
    const stop = settlementHold({ hold_id: 'HOLD-2', hold_type: 'STOP_TRANSFER', reference: 'CASE-1', quantity: null });
    const state = applied(
      applySplits(
        [split('SPLIT-1', SPLIT_DAY, '3', '2')],
        SPLIT_DAY,
        stockLot({
          quantity: '101',
          vesting: { kind: 'on_terms', vesting_terms_id: 'VT-1' },
          snapshot: { as_of: '2024-12-31', vested: '31' },
          holds: [hold, stop],
        })
      )
    );
    expect(state.quantity).toBe('151.5');
    expect(state.snapshot).toEqual({ as_of: '2024-12-31', vested: '46.5' });
    expect(state.holds).toEqual([{ ...hold, void: true }, stop]);
  });

  test('a backdated event keeps the lot’s last event date', () => {
    const splits = [split('SPLIT-1', SPLIT_DAY, '2', '1')];
    const state = stockLot({ last_event_date: '2025-03-01', splits_applied: splits });
    const result = applied(applySplits(splits, '2024-06-01', state));
    expect([result.last_event_date, result.splits_applied.length, result.quantity]).toEqual(['2025-03-01', 1, '600']);
  });

  test('cumulative tranche scaling never overstates vesting at any date (fast-check)', () => {
    const tranche = fc.record({
      day: fc.integer({ min: 0, max: 400 }),
      amount: fc.bigInt({ min: 1n, max: 10n ** 14n }),
    });
    const ratio = fc.record({
      numerator: fc.bigInt({ min: 1n, max: 10n ** 12n }),
      denominator: fc.bigInt({ min: 1n, max: 10n ** 12n }),
    });
    fc.assert(
      fc.property(fc.array(tranche, { minLength: 1, maxLength: 30 }), ratio, (generated, r) => {
        const tranches: Vesting[] = [...generated]
          .sort((a, b) => a.day - b.day)
          .map(({ day, amount }) => ({
            date: new Date(Date.UTC(2024, 0, 1 + day)).toISOString().slice(0, 10),
            amount: fromUnits(amount),
          }));
        const numerator = fromUnits(r.numerator);
        const denominator = fromUnits(r.denominator);
        const scaled = scaleTranches({ numerator, denominator }, tranches);
        expect(scaled.every((t) => toUnits(t.amount) > 0n)).toBe(true);
        for (const { date } of tranches) {
          const original = vestedBy(date, tranches);
          // Exactly the floor of the scaled cumulative amount, so never more than the exact product.
          expect(vestedBy(date, scaled)).toBe(floorMulDiv(original, numerator, denominator));
          expect(toUnits(vestedBy(date, scaled)) * toUnits(denominator)).toBeLessThanOrEqual(
            toUnits(original) * toUnits(numerator)
          );
        }
      }),
      { numRuns: 200 }
    );
  });
});

describe('reader-side scaling', () => {
  const splits = [split('SPLIT-1', SPLIT_DAY, '2', '1'), split('SPLIT-2', '2025-02-01', '3', '1')];

  test('brings an untouched lot’s quantity to the units of a later date', () => {
    expect(scaleQuantityAcross('600', splits, '2024-01-01', '2025-01-09')).toBe('600');
    expect(scaleQuantityAcross('600', splits, '2024-01-01', SPLIT_DAY)).toBe('1200');
    expect(scaleQuantityAcross('600', splits, '2024-01-01', '2025-03-01')).toBe('3600');
    // A quantity already in the first split's units takes only the second.
    expect(scaleQuantityAcross('1200', splits, SPLIT_DAY, '2025-03-01')).toBe('3600');
  });

  test('floors a reverse split, possibly to zero', () => {
    expect(scaleQuantityAcross('0.0000000001', [split('R', SPLIT_DAY, '1', '10')], '2024-01-01', SPLIT_DAY)).toBe('0');
  });
});

describe('holds on a lot', () => {
  test('the hold queries', () => {
    const hold = settlementHold();
    const stop = settlementHold({ hold_id: 'HOLD-2', hold_type: 'STOP_TRANSFER', reference: 'CASE-1', quantity: null });
    const state = stockLot({ holds: [hold, stop] });
    expect(settlementHolds(state)).toEqual([hold]);
    expect(stopHolds(state)).toEqual([stop]);
    expect(isStopped(state)).toBe(true);
    expect(isStopped(stockLot({ holds: [hold] }))).toBe(false);
    expect(findHold('HOLD-2', state)).toEqual(stop);
    expect(findHold('HOLD-3', state)).toBeNull();
  });
});
