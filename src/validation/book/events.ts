import { objectOf, textOf, textsOf, unitsOf, type BookRecord } from './records';
import { ONE, type Units } from './units';

export type SecurityFamily = 'stock' | 'equity_compensation' | 'warrant' | 'convertible';

export const ISSUANCE_FAMILIES: ReadonlyMap<string, SecurityFamily> = new Map([
  ['TX_STOCK_ISSUANCE', 'stock'],
  ['TX_EQUITY_COMPENSATION_ISSUANCE', 'equity_compensation'],
  ['TX_WARRANT_ISSUANCE', 'warrant'],
  ['TX_CONVERTIBLE_ISSUANCE', 'convertible'],
]);

export type EventAction =
  | 'acceptance'
  | 'vesting_start'
  | 'vesting_event'
  | 'vesting_acceleration'
  | 'repricing'
  | 'exercise'
  | 'release'
  | 'cancellation'
  | 'transfer'
  | 'repurchase'
  | 'conversion'
  | 'reissuance'
  | 'consolidation'
  | 'retraction'
  | 'return_to_pool';

interface EventKind {
  readonly action: EventAction;
  /** The instruments whose securities the event can act on. */
  readonly families: readonly SecurityFamily[];
}

const STOCK: readonly SecurityFamily[] = ['stock'];
const EQUITY: readonly SecurityFamily[] = ['equity_compensation'];
const WARRANT: readonly SecurityFamily[] = ['warrant'];
const CONVERTIBLE: readonly SecurityFamily[] = ['convertible'];
const VESTING: readonly SecurityFamily[] = ['stock', 'equity_compensation', 'warrant'];

const EVENT_KINDS: ReadonlyMap<string, EventKind> = new Map<string, EventKind>([
  ['TX_STOCK_ACCEPTANCE', { action: 'acceptance', families: STOCK }],
  ['TX_EQUITY_COMPENSATION_ACCEPTANCE', { action: 'acceptance', families: EQUITY }],
  ['TX_WARRANT_ACCEPTANCE', { action: 'acceptance', families: WARRANT }],
  ['TX_CONVERTIBLE_ACCEPTANCE', { action: 'acceptance', families: CONVERTIBLE }],
  ['TX_VESTING_START', { action: 'vesting_start', families: VESTING }],
  ['TX_VESTING_EVENT', { action: 'vesting_event', families: VESTING }],
  ['TX_VESTING_ACCELERATION', { action: 'vesting_acceleration', families: VESTING }],
  ['TX_EQUITY_COMPENSATION_REPRICING', { action: 'repricing', families: EQUITY }],
  ['TX_EQUITY_COMPENSATION_EXERCISE', { action: 'exercise', families: EQUITY }],
  ['TX_WARRANT_EXERCISE', { action: 'exercise', families: WARRANT }],
  ['TX_EQUITY_COMPENSATION_RELEASE', { action: 'release', families: EQUITY }],
  ['TX_STOCK_CANCELLATION', { action: 'cancellation', families: STOCK }],
  ['TX_EQUITY_COMPENSATION_CANCELLATION', { action: 'cancellation', families: EQUITY }],
  ['TX_WARRANT_CANCELLATION', { action: 'cancellation', families: WARRANT }],
  ['TX_CONVERTIBLE_CANCELLATION', { action: 'cancellation', families: CONVERTIBLE }],
  ['TX_STOCK_TRANSFER', { action: 'transfer', families: STOCK }],
  ['TX_EQUITY_COMPENSATION_TRANSFER', { action: 'transfer', families: EQUITY }],
  ['TX_WARRANT_TRANSFER', { action: 'transfer', families: WARRANT }],
  ['TX_CONVERTIBLE_TRANSFER', { action: 'transfer', families: CONVERTIBLE }],
  ['TX_STOCK_REPURCHASE', { action: 'repurchase', families: STOCK }],
  ['TX_STOCK_CONVERSION', { action: 'conversion', families: STOCK }],
  ['TX_CONVERTIBLE_CONVERSION', { action: 'conversion', families: CONVERTIBLE }],
  ['TX_STOCK_REISSUANCE', { action: 'reissuance', families: STOCK }],
  ['TX_STOCK_CONSOLIDATION', { action: 'consolidation', families: STOCK }],
  ['TX_STOCK_RETRACTION', { action: 'retraction', families: STOCK }],
  ['TX_EQUITY_COMPENSATION_RETRACTION', { action: 'retraction', families: EQUITY }],
  ['TX_WARRANT_RETRACTION', { action: 'retraction', families: WARRANT }],
  ['TX_CONVERTIBLE_RETRACTION', { action: 'retraction', families: CONVERTIBLE }],
  [
    'TX_STOCK_PLAN_RETURN_TO_POOL',
    { action: 'return_to_pool', families: ['equity_compensation', 'stock', 'warrant', 'convertible'] },
  ],
]);

const TERMINAL_ACTIONS: ReadonlySet<EventAction> = new Set<EventAction>([
  'cancellation',
  'transfer',
  'repurchase',
  'conversion',
  'reissuance',
  'consolidation',
  'retraction',
]);

/**
 * Whether the event ends its security. OCF's explainer calls exercises and releases terminal too, but their schemas
 * have no field for a balance security, so a truthful partial exercise leaves the original in use.
 */
export function isTerminal(action: EventAction): boolean {
  return TERMINAL_ACTIONS.has(action);
}

/**
 * Whether what the event does not take stays in its security: it can take part of one, and names no other for the rest.
 * OCF does not require a balance on any such event. One that names its own source says the same.
 */
export function mayLeaveRest({ action, balanceId, sourceIds }: BookEvent): boolean {
  if (action === 'reissuance' || action === 'consolidation' || action === 'retraction') return false;
  return balanceId === undefined || sourceIds.includes(balanceId);
}

/** Whether the results of the event need not be of its own instrument. */
export function resultsMayChangeFamily(action: EventAction): boolean {
  return action === 'conversion' || action === 'exercise' || action === 'release' || action === 'reissuance';
}

/**
 * Whether the event ends a convertible, warrant or grant on the ledger. A transfer, conversion or retraction always does,
 * also when it takes only part and names no balance, and a cancellation when it names one.
 */
export function endsOnLedger({ action, balanceId }: BookEvent): boolean {
  return isTerminal(action) && (action !== 'cancellation' || balanceId !== undefined);
}

/**
 * Order of one security's events within a day: the day's paperwork first, then what draws on it, then what may take only
 * part of it, then its end. The quantity of a converted convertible need not say whether that was all, so it comes last
 * among those that may leave something.
 */
export function rankWithinDay(event: BookEvent): number {
  const { action, quantity } = event;
  if (action === 'return_to_pool') return 6;
  if (isTerminal(action)) {
    if (!mayLeaveRest(event) || quantity === undefined || isWholeNote(event)) return 5;
    return countsOtherUnits(event) ? 4 : 3;
  }
  if (action === 'exercise' || action === 'release') return 2;
  return action === 'repricing' ? 1 : 0;
}

/** Whether a converted quantity need not count the money that the convertible holds. */
export function countsOtherUnits({ action, families }: BookEvent): boolean {
  return action === 'conversion' && families.includes('convertible');
}

/** Whether the event converts one unit of a convertible and names no balance: that is the whole note. */
export function isWholeNote(event: BookEvent): boolean {
  return countsOtherUnits(event) && event.quantity?.units === ONE && event.balanceId === undefined;
}

/** A quantity of shares, or an amount of money for convertibles. */
export interface StatedQuantity {
  readonly field: string;
  readonly units: Units;
  /** Only for amounts of money. */
  readonly currency?: string;
}

/** One transaction that acts on securities, as its record states it. */
export interface BookEvent extends EventKind {
  readonly record: BookRecord;
  /** The securities acted on: several only for a consolidation. */
  readonly sourceIds: readonly string[];
  readonly balanceId: string | undefined;
  /** The resulting securities, each once. One that is also named as the balance is only that. */
  readonly resultIds: readonly string[];
  /** `undefined` when the record states none or an unreadable one. */
  readonly quantity: StatedQuantity | undefined;
}

function statedAmount(record: BookRecord, field: string): StatedQuantity | undefined {
  const money = objectOf(record.data, field);
  if (money === undefined) return undefined;
  const units = unitsOf(money, 'amount');
  const currency = textOf(money, 'currency');
  return units === undefined || currency === undefined ? undefined : { field, units, currency };
}

function statedNumber(record: BookRecord, field: string): StatedQuantity | undefined {
  const units = unitsOf(record.data, field);
  return units === undefined ? undefined : { field, units };
}

/** The quantity a transaction moves. Its sign is as stated: see `negative_quantity`. */
export function eventQuantity(record: BookRecord): StatedQuantity | undefined {
  return (
    statedNumber(record, 'quantity') ??
    statedNumber(record, 'quantity_converted') ??
    (record.type === 'TX_CONVERTIBLE_CANCELLATION' || record.type === 'TX_CONVERTIBLE_TRANSFER'
      ? statedAmount(record, 'amount')
      : undefined)
  );
}

/** What an issuance creates: shares, or for a convertible the amount invested. */
export function issuedQuantity(record: BookRecord): StatedQuantity | undefined {
  return record.type === 'TX_CONVERTIBLE_ISSUANCE'
    ? statedAmount(record, 'investment_amount')
    : statedNumber(record, 'quantity');
}

/** Reads a record as an event on securities, or returns `undefined` when its type is none. */
export function readEvent(record: BookRecord): BookEvent | undefined {
  const kind = EVENT_KINDS.get(record.type);
  if (kind === undefined) return undefined;
  const { data } = record;
  const consolidation = kind.action === 'consolidation';
  const sourceId = textOf(data, 'security_id');
  const consolidated = textOf(data, 'resulting_security_id');
  const balanceId = textOf(data, 'balance_security_id');
  return {
    ...kind,
    record,
    sourceIds: consolidation ? unique(textsOf(data, 'security_ids')) : sourceId === undefined ? [] : [sourceId],
    balanceId,
    resultIds: consolidation
      ? consolidated === undefined
        ? []
        : [consolidated]
      : unique(textsOf(data, 'resulting_security_ids')).filter((id) => id !== balanceId),
    quantity: eventQuantity(record),
  };
}

function unique(ids: readonly string[]): string[] {
  return ids.length < 2 ? [...ids] : [...new Set(ids)];
}

/** Tells the findings on the sources of a consolidation apart. Every other event has one source. */
export function sourcePath({ sourceIds }: BookEvent, securityId: string): string | undefined {
  return sourceIds.length > 1 ? securityId : undefined;
}

/**
 * The price that a repricing replaces. OCF gives an appreciation right a `base_price` and a repricing only a
 * `new_exercise_price`, which can then mean nothing else.
 */
export function repricedField({ data }: BookRecord): 'exercise_price' | 'base_price' {
  return objectOf(data, 'exercise_price') === undefined ? 'base_price' : 'exercise_price';
}
