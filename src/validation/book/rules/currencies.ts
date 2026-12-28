import { isRecord } from '../../../utils/typeConversions';
import type { Book } from '../book';
import { pushTo } from '../collections';
import { repricedField, type BookEvent } from '../events';
import { forEachObject, objectOf, objectsOf, textOf, type BookRecord } from '../records';
import type { Reporter } from '../report';
import type { SecurityTimeline } from '../timeline';

/**
 * One security keeps one currency. Different securities may truthfully differ, and so may one security after its country
 * has changed currency, so everything here is a warning.
 */
export function checkCurrencies(book: Book, report: Reporter): void {
  for (const event of book.events) {
    const [effect] = book.effectsOf(event);
    if (effect === undefined) continue;
    const { security } = effect;
    if (security.family === 'convertible') checkConvertible(event, security, book, report);
    checkBalancePrices(event, security, book, report);
  }
  for (const security of book.securities.values()) {
    if (security.family === 'equity_compensation') checkRepricings(security, report);
  }
  checkConversionPrices(book, report);
  checkOutliers(book, report);
}

const currencyOf = ({ data }: BookRecord, field: string): string | undefined =>
  textOf(objectOf(data, field) ?? {}, 'currency');

function checkConvertible(event: BookEvent, source: SecurityTimeline, book: Book, report: Reporter): void {
  const { record, balanceId, resultIds } = event;
  const invested = currencyOf(source.issuance, 'investment_amount');
  if (invested === undefined) return;
  const others = new Map<string, string>();
  const compare = (name: string, currency: string | undefined): void => {
    if (currency !== undefined && currency !== invested) others.set(name, currency);
  };
  compare('amount', currencyOf(record, 'amount'));
  const successors = [
    ...(balanceId === undefined ? [] : [balanceId]),
    // What a conversion results in is another instrument.
    ...(event.action === 'transfer' ? resultIds : []),
  ];
  for (const id of successors) {
    const successor = book.securities.get(id);
    if (successor?.family === 'convertible') compare(id, currencyOf(successor.issuance, 'investment_amount'));
  }
  if (others.size === 0) return;
  report.add('convertible_currency_changed', {
    record,
    message: `${source.securityId} is in ${invested}, but ${record.subject} has ${[...others].map(([name, currency]) => `${name} in ${currency}`).join(', ')}`,
    securityIds: [source.securityId, ...successors],
    details: { invested, others: Object.fromEntries(others) },
  });
}

function checkBalancePrices(event: BookEvent, source: SecurityTimeline, book: Book, report: Reporter): void {
  const { record, balanceId } = event;
  const balance =
    balanceId === undefined || balanceId === source.securityId ? undefined : book.securities.get(balanceId);
  if (balance?.family !== source.family) return;
  const fields = ['share_price', 'cost_basis', 'exercise_price', 'base_price'].filter((field) => {
    const [before, after] = [currencyOf(source.issuance, field), currencyOf(balance.issuance, field)];
    return before !== undefined && after !== undefined && before !== after;
  });
  if (fields.length === 0) return;
  report.add('balance_price_currency', {
    record,
    path: fields.join(','),
    message: `${record.subject} leaves a balance ${balance.securityId} whose ${fields.join(' and ')} is in another currency than that of ${source.securityId}`,
    securityIds: [source.securityId, balance.securityId],
    details: { fields },
  });
}

function checkRepricings({ issuance, steps, securityId }: SecurityTimeline, report: Reporter): void {
  let current = currencyOf(issuance, repricedField(issuance));
  for (const { event } of steps) {
    if (event.action !== 'repricing') continue;
    const next = currencyOf(event.record, 'new_exercise_price');
    if (current !== undefined && next !== undefined && current !== next) {
      report.add('repricing_currency', {
        record: event.record,
        message: `${event.record.subject} reprices ${securityId} from ${current} to ${next}`,
        securityIds: [securityId],
        details: { from: current, to: next },
      });
    }
    current = next ?? current;
  }
}

function checkConversionPrices(book: Book, report: Reporter): void {
  const check = (record: BookRecord, stockClass: BookRecord, mechanism: unknown, path?: string): void => {
    const expected = currencyOf(stockClass, 'price_per_share');
    const actual = isRecord(mechanism) ? textOf(objectOf(mechanism, 'conversion_price') ?? {}, 'currency') : undefined;
    if (expected === undefined || actual === undefined || expected === actual) return;
    report.add('conversion_price_currency', {
      record,
      path,
      message: `${record.subject} has a conversion price in ${actual}, but the price per share of ${stockClass.subject} is in ${expected}`,
      details: { expected, actual },
    });
  };
  for (const stockClass of book.ofType('STOCK_CLASS')) {
    objectsOf(stockClass.data, 'conversion_rights').forEach((right, index) => {
      check(stockClass, stockClass, right.conversion_mechanism, `conversion_rights[${index}]`);
    });
  }
  for (const record of book.ofType('TX_STOCK_CLASS_CONVERSION_RATIO_ADJUSTMENT')) {
    const stockClass = book.find('STOCK_CLASS', textOf(record.data, 'stock_class_id') ?? '');
    if (stockClass !== undefined) check(record, stockClass, record.data.new_ratio_conversion_mechanism);
  }
}

/** With fewer priced records than this, a currency that occurs once says nothing. */
const MIN_PRICED_RECORDS = 10;

function checkOutliers(book: Book, report: Reporter): void {
  const users = new Map<string, BookRecord[]>();
  let priced = 0;
  for (const record of book.records) {
    const currencies = new Set<string>();
    forEachObject(record.data, (object, field) => {
      const currency = textOf(object, 'currency');
      // A par value may be in the currency of the law, whatever investors pay in.
      if (currency !== undefined && object.amount !== undefined && field !== 'par_value') currencies.add(currency);
    });
    for (const currency of currencies) pushTo(users, currency, record);
    if (currencies.size > 0) priced += 1;
  }
  if (priced < MIN_PRICED_RECORDS) return;
  for (const [currency, [record, ...others]] of users) {
    if (record === undefined || others.length > 0) continue;
    report.add('book_currency_outlier', {
      record,
      path: currency,
      message: `${record.subject} is the only one of ${priced} priced records that uses ${currency}`,
      details: { currency },
    });
  }
}
