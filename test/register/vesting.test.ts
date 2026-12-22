import { drawTranches, fullyCovered, sortTranches, trancheTotal, vestedAt, vestedBy } from '../../src/register';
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
