/**
 * Whether the shares outstanding in a book are those of an OCF source.
 *
 * The register sees one write at a time, and leaves the quantity of a lot that several events result in to its writer.
 * So after a correction, compare the book's classes with the corrected records of the company.
 */

import { OCF_OBJECT_TYPE_TO_ENTITY_TYPE, type OcfEntityType } from '../functions/OpenCapTable/capTable/entityTypes';
import type { OcfStockClassSplit, OcfStockIssuance } from '../types/native';
import type { SplitRatio } from '../types/register';
import { fromUnits, toUnits } from './numeric';
import { consumedSecurities } from './references';
import type { RegisterIndex } from './registerIndex';

/** A class whose outstanding shares are not what the records give, in the units after its last split. */
export interface ClassTotalDifference {
  stockClassId: string;
  /** What the records give */
  expected: string;
  /** What the class's lots hold */
  actual: string;
}

interface DatedSplit {
  readonly date: string;
  readonly ratio: SplitRatio;
}

/** Shares in the units after a class's last split, and how far rounding at each split may have moved them. */
interface Total {
  units: bigint;
  slack: bigint;
}

/** Sums quantities by class, each brought through the splits of its class dated after it. */
class Totals {
  readonly byClass = new Map<string, Total>();

  constructor(private readonly splitsOf: (stockClassId: string) => readonly DatedSplit[]) {}

  add(stockClassId: string, quantity: string, date: string): void {
    let units = toUnits(quantity, 'quantity');
    let slack = 0n;
    for (const { date: splitDate, ratio } of this.splitsOf(stockClassId)) {
      if (splitDate <= date) continue;
      const [numerator, denominator] = [toUnits(ratio.numerator), toUnits(ratio.denominator)];
      if (numerator <= 0n || denominator <= 0n) continue;
      const scaled = units * numerator;
      units = scaled / denominator;
      slack = (slack * numerator) / denominator + (scaled % denominator === 0n && slack === 0n ? 0n : 2n);
    }
    const total = this.byClass.get(stockClassId) ?? { units: 0n, slack: 0n };
    this.byClass.set(stockClassId, { units: total.units + units, slack: total.slack + slack });
  }
}

function recordedSplits(index: RegisterIndex, stockClassId: string): readonly DatedSplit[] {
  return index.classSplitsOf(stockClassId)?.classSplits.splits ?? [];
}

/** The shares outstanding in every class of a book. */
function outstanding(index: RegisterIndex, splitsOf: (stockClassId: string) => readonly DatedSplit[]): Totals {
  const totals = new Totals(splitsOf);
  for (const { lot } of index.lots()) {
    if (lot.ended === null) totals.add(lot.stock_class_id, lot.quantity, lot.last_event_date);
  }
  return totals;
}

const NOTHING: Total = { units: 0n, slack: 0n };

function difference(stockClassId: string, expected: Total, actual: Total, slack: bigint): ClassTotalDifference[] {
  const gap = expected.units - actual.units;
  if ((gap < 0n ? -gap : gap) <= slack) return [];
  return [{ stockClassId, expected: fromUnits(expected.units), actual: fromUnits(actual.units) }];
}

/**
 * Compare the shares outstanding in each class of a book with those of an OCF source, such as the corrected records of
 * the company: a source's lots are the stock issuances that no event of it ends. Use it on the book a correction left.
 *
 * @throws OcpValidationError when a quantity or ratio of the source is no decimal
 */
export function compareClassTotals(index: RegisterIndex, source: readonly unknown[]): ClassTotalDifference[] {
  const ended = new Set<string>();
  const issuances: OcfStockIssuance[] = [];
  const splits = new Map<string, Array<DatedSplit & { id: string }>>();
  for (const object of source) {
    if (typeof object !== 'object' || object === null) continue;
    const { object_type: objectType } = object as { object_type?: string };
    const entityType = (OCF_OBJECT_TYPE_TO_ENTITY_TYPE as Readonly<Record<string, OcfEntityType | undefined>>)[
      objectType ?? ''
    ];
    if (entityType === undefined) continue;
    if (entityType === 'stockIssuance') issuances.push(object as OcfStockIssuance);
    if (entityType === 'stockClassSplit') {
      const { id, date, stock_class_id: stockClassId, split_ratio: ratio } = object as OcfStockClassSplit;
      splits.set(stockClassId, [...(splits.get(stockClassId) ?? []), { id, date, ratio }]);
    }
    for (const securityId of consumedSecurities(entityType, object)) ended.add(securityId);
  }
  for (const ofClass of splits.values()) {
    ofClass.sort((a, b) => (a.date === b.date ? (a.id < b.id ? -1 : 1) : a.date < b.date ? -1 : 1));
  }
  const expected = new Totals((stockClassId) => splits.get(stockClassId) ?? []);
  for (const issuance of issuances) {
    if (ended.has(issuance.security_id)) continue;
    expected.add(issuance.stock_class_id, issuance.quantity, issuance.date);
  }
  const actual = outstanding(index, (stockClassId) => recordedSplits(index, stockClassId));
  return [...new Set([...expected.byClass.keys(), ...actual.byClass.keys()])].flatMap((stockClassId) => {
    const [should, is] = [expected, actual].map(({ byClass }) => byClass.get(stockClassId) ?? NOTHING);
    return should === undefined || is === undefined
      ? []
      : difference(stockClassId, should, is, should.slack + is.slack);
  });
}
