import type { NonStockSecurityState, RecordedSplit, RegisterContext, StockLotState } from '../../src/types/register';

export const CONTEXT: RegisterContext = {
  cap_table_id: 'test-1',
  issuer: 'issuer::1220',
  system_operator: 'system-operator::1220',
  transfer_agent: 'transfer-agent::1220',
};

/** An outstanding, fully vested lot in class CLS-A with no holds; override any field. */
export function stockLot(overrides: Partial<StockLotState> = {}): StockLotState {
  return {
    context: CONTEXT,
    security_id: 'S-A1',
    issuance_id: 'ISS-A1',
    written_by: null,
    stakeholder_id: 'SH-A',
    stock_class_id: 'CLS-A',
    quantity: '600',
    vesting: { kind: 'none' },
    snapshot: null,
    last_event_date: '2024-01-01',
    splits_applied: [],
    holds: [],
    hold_events_through: null,
    settlement_history: false,
    delivery: null,
    seq: 0,
    references: 0,
    also_from: [],
    ended: null,
    ...overrides,
  };
}

/** An outstanding warrant S-W1 of issuance WAR; override any field. */
export function nonStockSecurity(overrides: Partial<NonStockSecurityState> = {}): NonStockSecurityState {
  return {
    context: CONTEXT,
    security_id: 'S-W1',
    issuance: { objectType: 'TX_WARRANT_ISSUANCE', objectId: 'WAR' },
    stakeholder_id: 'SH-A',
    written_by: null,
    ended: null,
    references: 0,
    ...overrides,
  };
}

export function split(split_id: string, date: string, numerator: string, denominator: string): RecordedSplit {
  return { split_id, date, ratio: { numerator, denominator } };
}
