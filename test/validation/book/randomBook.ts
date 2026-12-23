import {
  authorize,
  definitions,
  option,
  optionCancellation,
  optionExercise,
  stock,
  stockCancellation,
  stockSplit,
  stockTransfer,
  tx,
  usd,
  type OcfJson,
} from './bookFixtures';
import { day } from './largeBook';

/** Numbers that only depend on a seed (mulberry32), so that a failing book can be made again. */
export class Random {
  constructor(private state: number) {}

  /** From 0 up to, but not including, 1. */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  }

  /** A whole number between two others, both included. */
  between(least: number, most: number): number {
    return least + Math.floor(this.next() * (most - least + 1));
  }

  chance(probability: number): boolean {
    return this.next() < probability;
  }

  pick<T>(values: readonly T[]): T | undefined {
    return values[this.between(0, values.length - 1)];
  }
}

export function shuffled<T>(values: readonly T[], random: Random): T[] {
  return values
    .map((value) => ({ value, key: random.next() }))
    .sort((a, b) => a.key - b.key)
    .map(({ value }) => value);
}

/** Gives the transactions other ids, because nothing but the ids orders the records of one day. */
export function renamed(book: readonly OcfJson[], random: Random): OcfJson[] {
  const numbers = shuffled([...book.keys()], random);
  const idOf = new Map(book.map(({ id }, index) => [id, `t${numbers[index]}`]));
  return book.map((object) => {
    if (!String(object.object_type).startsWith('TX_')) return object;
    const { split_transaction_id: split } = object;
    return {
      ...object,
      id: idOf.get(object.id),
      ...(split === undefined ? {} : { split_transaction_id: idOf.get(split) }),
    };
  });
}

export interface RandomBookOptions {
  /** Splits, some of them reverse, with records in the units of either side on their days. */
  readonly splits: boolean;
  /** Stock units that pay out more or less than their target, and grants that no split adjusts. */
  readonly oddGrants: boolean;
  /** Events that take part of a security and name no balance, so that the rest stays in it. */
  readonly inPlace?: boolean;
}

/** Something a person or company holds, in the units its next record is written in. */
interface Lot {
  readonly id: string;
  readonly kind: 'stock' | 'option' | 'units';
  readonly holder: string;
  quantity: number;
  /** For a grant that splits do not adjust: how many shares one share of it stands for now. */
  shares: number | undefined;
}

const HOLDERS = ['alice', 'bob'];
const PERIODS = 8;

/**
 * A legal history made at random: lots and grants that are issued, exercised, released, transferred, consolidated,
 * reissued, cancelled in part or in full, and split, with every quantity taken from what is really held. The class is
 * authorized for exactly what is outstanding at the end of each day.
 */
export function randomBook(seed: number, options: RandomBookOptions): OcfJson[] {
  return new RandomHistory(new Random(seed), options).run();
}

class RandomHistory {
  private readonly out: OcfJson[] = definitions().map((object) =>
    object.object_type === 'STOCK_CLASS' ? { ...object, initial_shares_authorized: '0' } : object
  );
  private lots: Lot[] = [];
  /** Balances whose certificates are only made on the next day of the history. */
  private readonly late: Lot[] = [];
  private date = '';
  private count = 0;

  constructor(
    private readonly random: Random,
    private readonly options: RandomBookOptions
  ) {}

  run(): OcfJson[] {
    for (let period = 0; period < PERIODS; period += 1) {
      this.date = day(period * 10);
      if (period > 0 && this.options.splits && this.random.chance(0.4)) {
        // Before the split on its day, and so in the old units.
        if (this.random.chance(0.4)) this.act(this.random.between(1, 3));
        this.split();
      }
      for (const lot of this.late.splice(0)) this.issue(lot);
      this.act(this.random.between(0, 4));
      const outstanding = [...this.lots, ...this.late]
        .filter(({ kind }) => kind === 'stock')
        .reduce((sum, lot) => sum + lot.quantity, 0);
      this.out.push(authorize(`auth-${period}`, `${outstanding}`, { date: this.date }));
    }
    for (const lot of this.late.splice(0)) this.issue(lot);
    return this.out;
  }

  private name(prefix: string): string {
    this.count += 1;
    return `${prefix}${this.count}`;
  }

  private lot(kind: Lot['kind'], holder: string, quantity: number, shares?: number): Lot {
    return { id: this.name(kind), kind, holder, quantity, shares };
  }

  private issue(lot: Lot): string {
    const { id, kind, holder, quantity } = lot;
    if (quantity === 0) return id;
    const fields = { date: this.date, quantity: `${quantity}`, stakeholder_id: holder };
    const units = { compensation_type: 'RSU', exercise_price: undefined };
    this.out.push(kind === 'stock' ? stock(id, fields) : option(id, { ...fields, ...(kind === 'units' ? units : {}) }));
    this.lots.push(lot);
    return id;
  }

  private event(type: string, fields: OcfJson): void {
    this.out.push(tx(type, this.name('event'), { ...fields, date: this.date }));
  }

  private act(times: number): void {
    for (let index = 0; index < times; index += 1) {
      const lot = this.random.pick(this.lots);
      if (lot === undefined || this.random.chance(0.3)) this.grant();
      else if (lot.kind === 'stock') this.useStock(lot);
      else if (this.random.chance(0.6)) this.deliver(lot);
      else this.cancel(lot);
      this.lots = this.lots.filter(({ quantity }) => quantity > 0);
    }
  }

  private grant(): void {
    const kind = this.random.pick(['stock', 'option', 'units'] as const) ?? 'stock';
    const isFixed = kind === 'option' && this.options.oddGrants && this.random.chance(0.4);
    this.issue(this.lot(kind, this.holder(), this.random.between(1, 300), isFixed ? 1 : undefined));
  }

  private holder(): string {
    return this.random.pick(HOLDERS) ?? 'alice';
  }

  private part(quantity: number): number {
    return quantity > 1 && this.random.chance(0.6) ? this.random.between(1, quantity - 1) : quantity;
  }

  private useStock(lot: Lot): void {
    const lots = this.lots.filter(({ kind, holder }) => kind === 'stock' && holder === lot.holder);
    const choice = this.random.next();
    if (choice < 0.2 && lots.length > 1) this.consolidate(lots);
    else if (choice < 0.35) this.reissue(lot);
    else if (choice < 0.7) this.sell(this.random.chance(0.4) ? lots.slice(0, 3) : [lot]);
    else this.cancel(lot);
  }

  private consolidate(lots: readonly Lot[]): void {
    const [first] = lots;
    if (first === undefined) return;
    const merged = this.lot(
      'stock',
      first.holder,
      lots.reduce((sum, { quantity }) => sum + quantity, 0)
    );
    this.event('TX_STOCK_CONSOLIDATION', {
      security_ids: lots.map(({ id }) => id),
      resulting_security_id: merged.id,
    });
    for (const lot of lots) lot.quantity = 0;
    this.issue(merged);
  }

  private reissue(lot: Lot): void {
    const part = this.part(lot.quantity);
    const results = [part, lot.quantity - part].filter((quantity) => quantity > 0);
    this.event('TX_STOCK_REISSUANCE', {
      security_id: lot.id,
      resulting_security_ids: results.map((quantity) => this.issue(this.lot('stock', lot.holder, quantity))),
    });
    lot.quantity = 0;
  }

  /** Takes part of a lot, or all of it. The rest stays in the lot or gets a certificate, which may come late. */
  private takePart(lot: Lot): { quantity: number; fields: OcfJson } {
    const quantity = this.part(lot.quantity);
    if (this.options.inPlace === true && this.random.chance(0.6)) {
      lot.quantity -= quantity;
      return { quantity, fields: { date: this.date } };
    }
    const balance = this.lot(lot.kind, lot.holder, lot.quantity - quantity, lot.shares);
    lot.quantity = 0;
    if (balance.quantity === 0) return { quantity, fields: { date: this.date } };
    if (this.random.chance(0.1)) this.late.push(balance);
    else this.issue(balance);
    return { quantity, fields: { date: this.date, balance_security_id: balance.id } };
  }

  /** Sells lots to the other holder, all into one certificate. */
  private sell(lots: readonly Lot[]): void {
    const [first] = lots;
    if (first === undefined) return;
    const bought = this.lot('stock', first.holder === 'alice' ? 'bob' : 'alice', 0);
    for (const lot of lots) {
      const { quantity, fields } = this.takePart(lot);
      bought.quantity += quantity;
      this.out.push(stockTransfer(this.name('sale'), lot.id, `${quantity}`, [bought.id], fields));
    }
    this.issue(bought);
  }

  private cancel(lot: Lot): void {
    const { quantity, fields } = this.takePart(lot);
    const cancellation = lot.kind === 'stock' ? stockCancellation : optionCancellation;
    this.out.push(cancellation(this.name('cancel'), lot.id, `${quantity}`, fields));
  }

  /** Exercises or releases grants of one holder, several of them into one certificate. */
  private deliver(grant: Lot): void {
    const others = this.lots.filter(({ kind, holder }) => kind === grant.kind && holder === grant.holder);
    const grants = this.random.chance(0.3) ? others.slice(0, 3) : [grant];
    const certificate = this.lot('stock', grant.holder, 0);
    for (const lot of grants) {
      const quantity = this.part(lot.quantity);
      lot.quantity -= quantity;
      if (lot.kind === 'option') {
        // Of a grant that no split adjusted, the holder gets more or fewer shares than the grant says.
        const shares = Math.max(1, Math.round(quantity * (lot.shares ?? 1)));
        certificate.quantity += shares;
        const id = this.name('exercise');
        this.out.push(optionExercise(id, lot.id, `${quantity}`, [certificate.id], { date: this.date }));
        continue;
      }
      const payout = this.options.oddGrants && this.random.chance(0.5) ? this.random.between(1, 8) / 4 : 1;
      const paid = Math.max(1, Math.round(quantity * payout));
      certificate.quantity += paid;
      this.event('TX_EQUITY_COMPENSATION_RELEASE', {
        security_id: lot.id,
        quantity: `${paid}`,
        release_price: usd('1'),
        settlement_date: this.date,
        resulting_security_ids: [certificate.id],
      });
    }
    this.issue(certificate);
  }

  private split(): void {
    const factor = this.random.between(2, 5);
    const [numerator, denominator] = this.random.chance(0.3) ? [1, factor] : [factor, 1];
    const split = stockSplit(this.name('split'), `${numerator}`, `${denominator}`, { date: this.date });
    this.out.push(split);
    const round = this.random.pick([Math.floor, Math.ceil, Math.round]) ?? Math.round;
    for (const lot of [...this.lots, ...this.late]) {
      if (lot.shares !== undefined) {
        lot.shares = (lot.shares * numerator) / denominator;
        continue;
      }
      const quantity = Math.max(this.late.includes(lot) ? 1 : 0, round((lot.quantity * numerator) / denominator));
      // Some companies print a new certificate for the split, and others let the old one count for more.
      if (lot.kind === 'stock' && quantity > 0 && !this.late.includes(lot) && this.random.chance(0.2)) {
        const result = this.issue(this.lot('stock', lot.holder, quantity));
        this.event('TX_STOCK_REISSUANCE', {
          security_id: lot.id,
          resulting_security_ids: [result],
          split_transaction_id: split.id,
        });
        lot.quantity = 0;
      } else lot.quantity = quantity;
    }
    this.lots = this.lots.filter(({ quantity }) => quantity > 0);
  }
}

export type Mistake = 'wrong balance' | 'over-draw' | 'over-authorized';

/** Writes one mistake into a history, somewhere at random. Returns `undefined` when it has no place for it. */
export function withMistake(book: readonly OcfJson[], mistake: Mistake, random: Random): OcfJson[] | undefined {
  const quantityOf = (object: OcfJson | undefined): number => Number(object?.quantity ?? 0);
  const issuances = new Map<unknown, OcfJson>();
  for (const object of book) {
    if (String(object.object_type).endsWith('_ISSUANCE')) issuances.set(object.security_id, object);
  }
  const more = (quantity: number): string => `${quantity + Math.max(2, Math.ceil(quantity / 10))}`;

  let target: OcfJson | undefined;
  let change: OcfJson = {};
  if (mistake === 'over-authorized') {
    // One share of the difference may be the rounding of a split.
    target = random.pick(book.filter((object) => Number(object.new_shares_authorized ?? 0) > 2));
    change = { new_shares_authorized: `${Number(target?.new_shares_authorized) - 2}` };
  } else if (mistake === 'wrong balance') {
    const balanceId = random.pick(
      book.filter((object) => object.balance_security_id !== undefined)
    )?.balance_security_id;
    target = issuances.get(balanceId);
    change = { quantity: more(quantityOf(target)) };
  } else {
    // An event that ends its security without a balance takes all of it.
    target = random.pick(
      book.filter(
        ({ object_type: type, balance_security_id: balance, quantity }) =>
          quantity !== undefined && balance === undefined && /_(TRANSFER|CANCELLATION)$/.test(String(type))
      )
    );
    change = { quantity: more(quantityOf(target)) };
  }
  return target && book.map((object) => (object === target ? { ...object, ...change } : object));
}
