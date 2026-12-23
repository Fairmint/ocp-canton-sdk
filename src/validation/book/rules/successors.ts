import { soleResults, type Book, type SuccessorClaim } from '../book';
import { DisjointSets, findCycles, groupBy, pushTo } from '../collections';
import { resultsMayChangeFamily, type BookEvent, type EventAction } from '../events';
import { nameSome, type Reporter } from '../report';
import { asStated, exactly } from '../splits';
import type { SecurityTimeline } from '../timeline';
import { formatUnits, largest, ONE, smallest, sum, type Units } from '../units';
import { transferDoubt } from './quantities';

/** The graph from each security to the ones created from it: every security is created once, and never from itself. */
export function checkSuccessors(book: Book, report: Reporter): void {
  for (const { record, action, sourceIds, balanceId, resultIds } of book.events) {
    const names = [...new Set([...(balanceId === undefined ? [] : [balanceId]), ...resultIds])];
    const own = names.filter((id) => sourceIds.includes(id));
    // The certificate that a holder converted or gave up may be named as where the shares went, which adds nothing.
    if (own.length > 0 && !own.some((id) => id === balanceId) && canNameSource(action)) {
      report.add('result_is_source', {
        record,
        message: `${record.subject} names its own source ${nameSome(own)} as a result, so nothing is created under that name`,
        securityIds: own,
      });
    } else if (own.length > 0) {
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

  const claimedTwice = new Set<string>();
  for (const [securityId, claims] of book.claims) {
    if (claims.length < 2) continue;
    const shared = isSharedOutput(securityId, claims, book);
    if (!shared) claimedTwice.add(securityId);
    else if (isExplainedByHolder(securityId, claims, book)) continue;
    report.add(shared ? 'successor_shared' : 'successor_claimed_twice', {
      subject: `SECURITY:${securityId}`,
      message: `${claims.length} events ${shared ? 'result in the same security' : 'each claim to create'} ${securityId}${shared ? '' : ', which can only be created once'}: ${nameSome(claims.map(({ event }) => event.record.subject))}`,
      recordIds: claims.map(({ event }) => event.record.id),
      securityIds: [securityId],
      details: { roles: claims.map(({ role }) => role) },
    });
  }

  checkJointTransfers(book, claimedTwice, report);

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
 * when nothing else went into it. Several certificates can be reissued as one too, which the ledger takes as it takes
 * conversions: one of the events writes the lot and the others name it. A consolidation or balance creates its outputs
 * alone.
 */
function isSharedOutput(securityId: string, claims: readonly SuccessorClaim[], book: Book): boolean {
  if (claims.some(({ event, role }) => role !== 'result' || !canShareResults(event.action))) return false;
  const transfers = claims.flatMap(({ event }) => (event.action === 'transfer' ? [event] : []));
  const security = book.securities.get(securityId);
  if (transfers.length === 0 || security?.issued === undefined) return true;
  const range = rangeTransferred(transfers, [security], book);
  if (range === undefined) return true;
  const { units } = security.issued;
  return range.least <= units && (transfers.length < claims.length || range.most >= units);
}

/**
 * Whether one holder took it all, as with several exercises on one certificate that holds exactly their sum. The shares
 * are counted as on the day of the certificate, which may follow a split.
 */
function isExplainedByHolder(securityId: string, claims: readonly SuccessorClaim[], book: Book): boolean {
  const security = book.securities.get(securityId);
  if (security?.issued === undefined || security.stakeholderId === undefined) return false;
  let taken = 0n;
  for (const { event } of claims) {
    const { quantity, resultIds } = event;
    const [effect] = book.effectsOf(event);
    const holder = effect?.security.stakeholderId;
    // An event with several results may have brought any part of its quantity to this one.
    if (quantity === undefined || quantity.currency !== security.issued.currency || resultIds.length !== 1)
      return false;
    if (effect === undefined || holder !== security.stakeholderId) return false;
    taken += security.splits.scaleBetween(quantity.units, effect.step.date, security.issuedOn);
  }
  return taken === security.issued.units;
}

/**
 * Transfers that share results, and nothing else in them, deliver together what they take. Each of the results may be
 * within bounds although all of them hold too much or too little.
 */
function checkJointTransfers(book: Book, claimedTwice: ReadonlySet<string>, report: Reporter): void {
  const transfers = book.events.filter(({ action }) => action === 'transfer');
  const connected = new DisjointSets<string>();
  for (const { resultIds } of transfers) for (const id of resultIds) connected.merge(resultIds[0] ?? id, id);
  const groups = groupBy(transfers, ({ resultIds: [id] }) => (id === undefined ? undefined : connected.find(id)));
  /** Compares transfers with results of theirs, and returns whether these hold too much or too little. */
  const isMismatch = (group: readonly BookEvent[], resultIds: readonly string[]): boolean => {
    const [first] = group;
    if (first === undefined) return false;
    const { record, families } = first;
    const results = resultIds.flatMap((id) => book.securities.get(id) ?? []);
    // A result with a finding of its own, or with something else in it, has no quantity to trust.
    const isComparable =
      results.length === resultIds.length &&
      results.every(
        ({ securityId, family, issued }) =>
          issued !== undefined &&
          families.includes(family) &&
          !claimedTwice.has(securityId) &&
          book.issuances.get(securityId)?.length === 1 &&
          book.claims
            .get(securityId)
            ?.every(({ event, role }) => role === 'result' && event.record.type === record.type)
      );
    if (!isComparable) return false;
    const [firstResult] = results;
    const date = record.date ?? firstResult?.issuedOn;
    if (firstResult === undefined || date === undefined) return false;
    // Certificates from both sides of a split only add up when they are counted in the same shares.
    const isOneDay = results.every(({ issuedOn }) => issuedOn === firstResult.issuedOn);
    // Every certificate is cut to ten decimals, and counting in other units rounds every number down.
    const cut = BigInt(results.length);
    const slack = cut * BigInt(2 * (group.length + 1));
    const mismatch = [asStated, ...(isOneDay ? [] : firstResult.splits.countingsIn(date))]
      .map((count) => {
        const held = sum(results.map(({ issued, issuedOn }) => count(issued?.units ?? 0n, issuedOn)));
        return { held, range: rangeTransferred(group, results, book, count), isCounted: count !== asStated };
      })
      .find(
        ({ held, range, isCounted }) =>
          range !== undefined && largest([range.least - held, held - range.most]) >= (isCounted ? slack : cut)
      );
    if (mismatch?.range === undefined) return false;
    const { held, range, isCounted } = mismatch;
    const expected = formatUnits(held > range.most ? range.most : range.least);
    const units = isCounted ? `, counted in shares of ${date}` : '';
    const names = nameSome(group.map((event) => event.record.subject));
    const taken = group.length > 1 ? `transfer ${expected} together, but their` : `transfers ${expected}, but its own`;
    report.add('transfer_results', {
      record,
      message: `${names} ${taken} results hold ${formatUnits(held)}${units}`,
      recordIds: group.map((event) => event.record.id),
      securityIds: [...group.flatMap(({ sourceIds }) => sourceIds), ...resultIds],
      details: { expected, actual: formatUnits(held) },
    });
    return true;
  };
  for (const group of groups.values()) {
    const resultIds = [...new Set(group.flatMap((event) => event.resultIds))];
    // One result alone is compared with what it is claimed by.
    if (group.length < 2 || resultIds.length < 2 || isMismatch(group, resultIds)) continue;
    // What one transfer alone results in can hold too much although all of the results together do not.
    for (const event of group) isMismatch([event], [...soleResults(event, book)]);
  }
}

/** The least and the most that transfers bring to securities, or `undefined` when that cannot be told. */
function rangeTransferred(
  transfers: readonly BookEvent[],
  results: readonly SecurityTimeline[],
  book: Book,
  count = asStated
): { least: Units; most: Units } | undefined {
  let [least, most] = [0n, 0n];
  const [first] = results;
  if (first === undefined) return undefined;
  const resultOf = new Map(results.map((result) => [result.securityId, result]));
  const sources = transfers.map((event) => book.effectsOf(event)[0]?.security ?? first);
  // Lots that were reissued ahead of a split and lots that were not are in different units on one day.
  if (new Set(sources.map(({ splits }) => splits.leftOut)).size > 1) return undefined;
  for (const event of transfers) {
    const { record, quantity, resultIds } = event;
    const source = book.effectsOf(event)[0]?.security ?? first;
    // Every one of many shared results is also looked at alone, without going through all the others.
    const own = results.length === 1 ? results : resultIds.flatMap((id) => resultOf.get(id) ?? []);
    const date = record.date ?? first.issuedOn;
    // What was transferred in another currency cannot be told, and neither can interest, an estimate or unknown units.
    if (quantity === undefined || quantity.currency !== first.issued?.currency) return undefined;
    if (transferDoubt(source, own, date, book) !== undefined) return undefined;
    const days = [...new Set(own.map(({ issuedOn }) => issuedOn))];
    // Every certificate may be rounded to whole shares, also when a split leaves none of them all a fraction.
    const certificates = BigInt(own.length);
    const ranges = days.map((day) => {
      const readings = source.splits.readingsBetween(exactly(quantity.units), date, day);
      const shares = certificates > 1n ? source.splits.readingsBetween(exactly(ONE), date, day) : [];
      const rounding = largest([...readings, ...shares].map(({ tolerance }) => tolerance));
      return {
        least: count(smallest(readings.map(({ units }) => units)), day),
        most: count(largest(readings.map(({ units }) => units)), day),
        rounding: count(rounding, day) * certificates,
      };
    });
    const rounding = largest(ranges.map((range) => range.rounding));
    // Another result of the transfer may have got any part of it.
    if (resultIds.length === own.length) least += smallest(ranges.map((range) => range.least)) - rounding;
    most += largest(ranges.map((range) => range.most)) + rounding;
  }
  return { least, most };
}

const canShareResults = (action: EventAction): boolean =>
  action === 'transfer' || action === 'reissuance' || resultsMayChangeFamily(action);

/** A stock conversion or a reissuance names its results without creating all of them. */
const canNameSource = (action: EventAction): boolean => action === 'conversion' || action === 'reissuance';

function successorGraph(book: Book): Map<string, string[]> {
  const successors = new Map<string, string[]>();
  for (const [securityId, claims] of book.claims) {
    for (const { event } of claims) for (const sourceId of event.sourceIds) pushTo(successors, sourceId, securityId);
  }
  return successors;
}
