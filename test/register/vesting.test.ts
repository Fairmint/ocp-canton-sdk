import {
  accelerateTranches,
  clampSchedule,
  drawTranches,
  fullyCovered,
  sortTranches,
  trancheTotal,
  vestedAt,
  vestedBy,
} from '../../src/register';
import type { Vesting } from '../../src/types/native';
import type { StockSecurityState } from '../../src/types/register';
import { stockState } from './registerFixtures';

function tranche(amount: string, date: string): Vesting {
  return { amount, date };
}

function withTranches(security_id: string, quantity: string, tranches: Vesting[]): StockSecurityState {
  return stockState({ security_id, quantity, vesting: { kind: 'tranches', tranches } });
}

function onTerms(security_id: string, quantity: string, vested: string | null): StockSecurityState {
  return stockState({
    security_id,
    quantity,
    vesting: { kind: 'on_terms', vesting_terms_id: 'VT-4Y' },
    snapshot: vested === null ? null : { as_of: '2025-03-01', vested },
  });
}

describe('vesting queries', () => {
  const tranches = [tranche('50', '2024-02-01'), tranche('50', '2025-02-01')];

  test('vested shares at a date', () => {
    expect(vestedAt(stockState({ quantity: '600' }), '2020-01-01')).toBe('600');
    const lot = withTranches('S-V', '100', tranches);
    expect(vestedAt(lot, '2024-01-31')).toBe('0');
    expect(vestedAt(lot, '2024-02-01')).toBe('50');
    expect(vestedAt(lot, '2030-01-01')).toBe('100');
    expect(vestedAt(onTerms('S-V1', '100', '40'), '2020-01-01')).toBe('40');
    expect(vestedAt(onTerms('S-V1', '100', null), '2030-01-01')).toBe('0');
    expect(vestedBy('2024-12-31', tranches)).toBe('50');
    expect(trancheTotal(tranches)).toBe('100');
  });

  test('tranche cover', () => {
    expect(fullyCovered(withTranches('S-V', '100', tranches))).toBe(true);
    expect(fullyCovered(withTranches('S-V', '101', tranches))).toBe(false);
    expect(fullyCovered(stockState())).toBe(true);
    expect(fullyCovered(onTerms('S-V1', '100', null))).toBe(true);
  });

  test('sorts tranches by date, keeping the order of tranches on one date', () => {
    expect(sortTranches([tranche('1', '2025-01-01'), tranche('2', '2024-01-01'), tranche('3', '2025-01-01')])).toEqual([
      tranche('2', '2024-01-01'),
      tranche('1', '2025-01-01'),
      tranche('3', '2025-01-01'),
    ]);
  });
});

describe('drawTranches', () => {
  const tranches = [tranche('50', '2025-01-01'), tranche('50', '2024-01-01')];

  test('takes from the earliest tranches first, dropping emptied ones', () => {
    expect(drawTranches('30', tranches)).toEqual([tranche('20', '2024-01-01'), tranche('50', '2025-01-01')]);
    expect(drawTranches('50', tranches)).toEqual([tranche('50', '2025-01-01')]);
    expect(drawTranches('60', tranches)).toEqual([tranche('40', '2025-01-01')]);
    expect(drawTranches('100', tranches)).toEqual([]);
    expect(drawTranches('150', tranches)).toEqual([]);
    expect(drawTranches('0', tranches)).toEqual([tranche('50', '2024-01-01'), tranche('50', '2025-01-01')]);
  });

  test('a partial settlement draw leaves the balance the later tranches', () => {
    expect(drawTranches('0.0000000001', [tranche('0.5', '2024-01-01')])).toEqual([
      tranche('0.4999999999', '2024-01-01'),
    ]);
  });
});

describe('the schedule a lot vests by', () => {
  const [first, second, third] = ['2024-01-01', '2025-01-01', '2026-01-01'] as const;

  test('keeps a plain schedule, in date order, and drops empty tranches', () => {
    expect(clampSchedule('100', [tranche('60', second), tranche('0', third), tranche('40', first)])).toEqual([
      tranche('40', first),
      tranche('60', second),
    ]);
    expect(clampSchedule('100', [])).toEqual([]);
  });

  test('vests no more than the quantity', () => {
    expect(clampSchedule('100', [tranche('80', first), tranche('80', second), tranche('5', third)])).toEqual([
      tranche('80', first),
      tranche('20', second),
    ]);
  });

  test('never vests shares that a negative tranche takes back later', () => {
    expect(clampSchedule('100', [tranche('80', first), tranche('-30', second), tranche('50', third)])).toEqual([
      tranche('50', first),
      tranche('50', third),
    ]);
    // Of one day, only the total counts when a tranche is negative
    expect(clampSchedule('100', [tranche('80', first), tranche('-30', first), tranche('50', third)])).toEqual([
      tranche('50', first),
      tranche('50', third),
    ]);
    expect(clampSchedule('100', [tranche('-10', first)])).toEqual([]);
  });

  test('accelerates from the earliest tranches after the date, then from shares without one', () => {
    const tranches = [tranche('20', first), tranche('30', second), tranche('30', third)];
    expect(accelerateTranches('2024-06-01', '40', '100', tranches)).toEqual([
      tranche('20', first),
      tranche('40', '2024-06-01'),
      tranche('20', third),
    ]);
    // At most the 80 unvested shares, 20 of which no tranche covers, and on a tranche's date in with it
    expect(accelerateTranches(first, '1000', '100', tranches)).toEqual([tranche('100', first)]);
    expect(accelerateTranches('2024-06-01', '0', '100', tranches)).toEqual(tranches);
    expect(accelerateTranches('2024-06-01', '-5', '100', tranches)).toEqual(tranches);
  });
});
