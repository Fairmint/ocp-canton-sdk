import { buildBook } from './book';
import { readRecords } from './records';
import { Reporter } from './report';
import { formatUnits } from './units';
import { VestedShares } from './vesting';
import { mostVestedByTerms } from './vestingSchedule';

/**
 * The most shares that can have vested of a security by the end of a day, by its vesting terms and the starts, events
 * and accelerations on record, in the units of that day. `undefined` when that cannot be told: a balance, say, keeps
 * the terms of a larger security.
 *
 * @param records - The OCF of the security's issuance, its vesting terms, its class's splits and all that names it
 */
export function mostVestedOn(records: readonly object[], securityId: string, date: string): string | undefined {
  const book = buildBook(readRecords([...records], new Reporter()).records, true);
  const security = book.securities.get(securityId);
  if (security === undefined || security.splits.hasUnreadable || book.claims.has(securityId)) return undefined;
  const vestings = mostVestedByTerms(security, book);
  return vestings === undefined ? undefined : formatUnits(new VestedShares(security, vestings).atMost(date));
}
