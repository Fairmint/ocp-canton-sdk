import type { Book, SuccessorClaim } from '../book';
import { findCycles, pushTo } from '../collections';
import { resultsMayChangeFamily, type EventAction } from '../events';
import { nameSome, type Reporter } from '../report';
import { exactly } from '../splits';
import { largest, smallest } from '../units';

/** The graph from each security to the ones created from it: every security is created once, and never from itself. */
export function checkSuccessors(book: Book, report: Reporter): void {
  for (const { record, sourceIds, balanceId, resultIds } of book.events) {
    const own = [...new Set([...(balanceId === undefined ? [] : [balanceId]), ...resultIds])].filter((id) =>
      sourceIds.includes(id)
    );
    if (own.length > 0) {
      report.add('successor_is_source', {
        record,
        message: `${record.subject} names its own source ${nameSome(own)} as its output, although an event creates its outputs`,
        securityIds: own,
      });
    }
    if (balanceId !== undefined && resultIds.includes(balanceId)) {
      report.add('balance_also_result', {
        record,
        message: `${record.subject} names ${balanceId} both as its balance and as a result, although the balance is what it does not take`,
        securityIds: [balanceId],
      });
    }
  }

  for (const [securityId, claims] of book.claims) {
    if (claims.length < 2) continue;
    const shared = isSharedOutput(securityId, claims, book);
    report.add(shared ? 'successor_shared' : 'successor_claimed_twice', {
      subject: `SECURITY:${securityId}`,
      message: `${claims.length} events ${shared ? 'result in the same security' : 'each claim to create'} ${securityId}${shared ? '' : ', which can only be created once'}: ${nameSome(claims.map(({ event }) => event.record.subject))}`,
      recordIds: claims.map(({ event }) => event.record.id),
      securityIds: [securityId],
      details: { roles: claims.map(({ role }) => role) },
    });
  }

  for (const cycle of findCycles(successorGraph(book))) {
    report.add('successor_cycle', {
      subject: `SECURITY:${[...cycle].sort()[0] ?? ''}`,
      message: `${cycle.length} securities are each created from the other: ${nameSome(cycle)}`,
      securityIds: cycle,
    });
  }
}

/**
 * Whether the events can have created a security together. One certificate can truthfully settle several conversions,
 * exercises or releases: an investor's notes that convert together, affiliates who hold through one fund, or a week of
 * exercises. A buyer can take one certificate for what several holders sold, which then holds no less, and exactly that
 * when nothing else went into it. A reissuance, consolidation or balance creates its outputs alone.
 */
function isSharedOutput(securityId: string, claims: readonly SuccessorClaim[], book: Book): boolean {
  if (claims.some(({ event, role }) => role !== 'result' || !canShareResults(event.action))) return false;
  const transfers = claims.filter(({ event }) => event.action === 'transfer');
  const security = book.securities.get(securityId);
  if (transfers.length === 0 || security?.issued === undefined) return true;
  const { issued, issuedOn, family } = security;

  let [least, most] = [0n, 0n];
  for (const { event } of transfers) {
    const { record, quantity, resultIds } = event;
    // What was transferred in another currency cannot be told.
    if (quantity === undefined || quantity.currency !== issued.currency) return true;
    const { splits } = book.effectsOf(event)[0]?.security ?? security;
    const date = record.date ?? issuedOn;
    if (book.unitsDoubt(family, date, issuedOn) !== undefined) return true;
    const readings = splits.readingsBetween(exactly(quantity.units), date, issuedOn);
    // Another result of the transfer may have got any part of it.
    if (resultIds.length === 1) least += smallest(readings.map(({ units, tolerance }) => units - tolerance));
    most += largest(readings.map(({ units, tolerance }) => units + tolerance));
  }
  return least <= issued.units && (transfers.length < claims.length || most >= issued.units);
}

const canShareResults = (action: EventAction): boolean => action === 'transfer' || resultsMayChangeFamily(action);

function successorGraph(book: Book): Map<string, string[]> {
  const successors = new Map<string, string[]>();
  for (const [securityId, claims] of book.claims) {
    for (const { event } of claims) for (const sourceId of event.sourceIds) pushTo(successors, sourceId, securityId);
  }
  return successors;
}
