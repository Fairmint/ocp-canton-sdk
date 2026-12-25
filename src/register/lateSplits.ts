/**
 * The records to review when a split is recorded behind them.
 *
 * A record states its quantities and prices in the units of its own date. A split entered late changes those units for
 * every record of its class dated on or after it, and the ledger rewrites none of them: only the source data can tell
 * which ones already quote post-split figures.
 */

import type { OcfEntityType } from '../functions/OpenCapTable/capTable/entityTypes';
import type { RegisterRecord } from '../types/register';
import type { RegisterIndex } from './registerIndex';

/** The records on a class, besides those on its securities, that state shares or prices of it. */
const CLASS_TYPES: ReadonlySet<OcfEntityType> = new Set<OcfEntityType>([
  'equityCompensationIssuance',
  'stockClassAuthorizedSharesAdjustment',
  'stockClassConversionRatioAdjustment',
  'valuation',
]);

/** The records on a security that state neither shares nor prices. */
const UNITLESS = /(Acceptance|Retraction)$|^vesting(Start|Event)$/;

/**
 * The records of a class dated on or after a date, in date order: its issuances, the events on their securities, its
 * adjustments and its valuations. When a split of that date is recorded after them, correct those that state figures from
 * before it, in the same update or batch. Holds are left out: their records are never corrected, and a split that their
 * lot applies voids them.
 *
 * An index without record data (`retainPayloads: false`) lists none.
 */
export function recordsToReviewForSplit(index: RegisterIndex, stockClassId: string, date: string): RegisterRecord[] {
  const found = new Map<string, RegisterRecord>();
  const dateOf = ({ data }: RegisterRecord): string => {
    const { date: dated, effective_date: effective } = (data ?? {}) as { date?: string; effective_date?: string };
    return dated ?? effective ?? '';
  };
  const add = (record: RegisterRecord): void => {
    const { entityType } = record;
    if (UNITLESS.test(entityType) || entityType === 'stockHold' || entityType === 'stockHoldCancellation') return;
    if (record.data !== null && dateOf(record) >= date) found.set(record.contractId, record);
  };
  const addSecurity = (securityId: string): void => index.recordsNaming(securityId).forEach(add);
  for (const { lot } of index.lotsOfClass(stockClassId)) addSecurity(lot.security_id);
  for (const entityType of CLASS_TYPES) {
    for (const record of index.recordsOf(entityType)) {
      const { stock_class_id: named, security_id: securityId } = (record.data ?? {}) as {
        stock_class_id?: string;
        security_id?: string;
      };
      if (named !== stockClassId) continue;
      if (securityId === undefined) add(record);
      else addSecurity(securityId);
    }
  }
  return [...found.values()].sort((a, b) => {
    const [first, second] = [dateOf(a), dateOf(b)];
    return first < second ? -1 : first > second ? 1 : a.objectId < b.objectId ? -1 : 1;
  });
}
