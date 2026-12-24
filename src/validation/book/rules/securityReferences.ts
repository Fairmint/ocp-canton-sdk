import type { Book } from '../book';
import { take } from '../collections';
import { resultsMayChangeFamily, type BookEvent, type SecurityFamily } from '../events';
import { textOf, textsOf } from '../records';
import { MAX_KNOWN_IDS, nameSome, type Reporter } from '../report';
import { takesEverything, type SecurityTimeline } from '../timeline';
import { MissingTargets } from './missingTargets';

/** References by `security_id`, and what hangs on them: the split of a reissuance and the trigger of a conversion. */
export function checkSecurityReferences(book: Book, report: Reporter): void {
  const missing = new MissingTargets(book, report);
  const inherited = new InheritedTriggers(book);
  for (const event of book.events) {
    checkSecurities(event, book, report, missing);
    checkResultList(event, book, report);
    if (event.action === 'reissuance') checkSplit(event, book, report, missing);
    checkTrigger(event, book, report, inherited);
  }
  missing.flush();
}

const FAMILY_NAMES: Readonly<Record<SecurityFamily, string>> = {
  stock: 'stock',
  equity_compensation: 'equity compensation',
  warrant: 'a warrant',
  convertible: 'a convertible',
};

function checkSecurities(event: BookEvent, book: Book, report: Reporter, missing: MissingTargets): void {
  const { record, action, families, sourceIds, balanceId, resultIds } = event;

  const check = (securityId: string, field: string, expected: readonly SecurityFamily[] | undefined): void => {
    const security = book.securities.get(securityId);
    if (security === undefined) {
      const issuance = book.findAnyType(securityId);
      const actualId = issuance === undefined ? undefined : textOf(issuance.data, 'security_id');
      const misused = issuance !== undefined && actualId !== undefined && book.securities.has(actualId);
      missing.add('missing_security', `SECURITY:${securityId}`, {
        record,
        field,
        securityIds: [securityId],
        hint: misused
          ? `it is an object id used as a security_id; ${issuance.subject} is about ${actualId}`
          : undefined,
      });
      return;
    }
    if (expected === undefined || expected.includes(security.family)) return;
    report.add('wrong_security_family', {
      record,
      path: `${field}/${securityId}`,
      message: `${record.subject} names ${securityId} in ${field}, but that security is ${FAMILY_NAMES[security.family]}`,
      securityIds: [securityId],
      details: { field, expected, actual: security.family },
    });
  };

  const sourceField = action === 'consolidation' ? 'security_ids' : 'security_id';
  for (const sourceId of sourceIds) check(sourceId, sourceField, families);

  // `balance_on_full_event` covers a balance that is named without need and therefore was never issued.
  const needless = book.effectsOf(event).some(({ step }) => step.draw !== undefined && takesEverything(step.draw));
  if (balanceId !== undefined && !(needless && !book.securities.has(balanceId))) {
    check(balanceId, 'balance_security_id', families);
  }

  const resultField = action === 'consolidation' ? 'resulting_security_id' : 'resulting_security_ids';
  for (const resultId of resultIds) {
    check(resultId, resultField, resultsMayChangeFamily(action) ? undefined : families);
  }
}

function checkResultList(event: BookEvent, book: Book, report: Reporter): void {
  const { record, action, resultIds, sourceIds } = event;
  if (resultsMayChangeFamily(action)) {
    const others = resultIds.filter((id) => (book.securities.get(id)?.family ?? 'stock') !== 'stock');
    if (others.length > 0) {
      report.add('result_not_stock', {
        record,
        message: `${record.subject} results in a security that is not stock: ${nameSome(others)}`,
        securityIds: others,
      });
    }
  }

  // The schemas of transfers and consolidations refuse repeated ids themselves.
  if (resultsMayChangeFamily(action) || action === 'reissuance') {
    const listed = textsOf(record.data, 'resulting_security_ids');
    if (listed.length > resultIds.length) {
      const seen = new Set<string>();
      const repeated = [...new Set(listed.filter((id) => seen.size === seen.add(id).size))];
      report.add('repeated_result', {
        record,
        message: `${record.subject} lists a resulting security more than once: ${nameSome(repeated)}`,
        securityIds: repeated,
      });
    }
  }

  if (action !== 'conversion' && action !== 'exercise' && action !== 'reissuance') return;
  if (!Array.isArray(record.data.resulting_security_ids) || resultIds.length > 0) return;
  // A cash-settled appreciation right pays money, not securities.
  const cashSettled = sourceIds.some(
    (id) => textOf(book.securities.get(id)?.issuance.data ?? {}, 'compensation_type') === 'CSAR'
  );
  if (cashSettled || event.quantity?.units === 0n) return;
  report.add('no_resulting_securities', {
    record,
    message: `${record.subject} results in no security`,
    securityIds: sourceIds,
  });
}

function checkSplit({ record, sourceIds }: BookEvent, book: Book, report: Reporter, missing: MissingTargets): void {
  const splitId = textOf(record.data, 'split_transaction_id');
  if (splitId === undefined) return;
  const split = book.find('TX_STOCK_CLASS_SPLIT', splitId);
  if (split === undefined) {
    missing.requireObject('missing_split', 'TX_STOCK_CLASS_SPLIT', splitId, record, 'split_transaction_id');
    return;
  }
  const [sourceId] = sourceIds;
  const classId = sourceId === undefined ? undefined : book.securities.get(sourceId)?.classId;
  const splitClassId = textOf(split.data, 'stock_class_id');
  const otherClass = classId !== undefined && splitClassId !== undefined && classId !== splitClassId;
  const later = record.date !== undefined && split.date !== undefined && split.date > record.date;
  if (!otherClass && !later) return;
  const reason = otherClass ? `that split is of class ${splitClassId}, not ${classId}` : 'that split is dated later';
  report.add('reissuance_split_mismatch', {
    record,
    message: `${record.subject} names ${split.subject} as its split, but ${reason}`,
    securityIds: sourceIds,
    details: { splitDate: split.date ?? null, splitClassId: splitClassId ?? null, classId: classId ?? null },
  });
}

/** For a security, which of those it was made of had a trigger. */
class InheritedTriggers {
  private readonly holders = new Map<SecurityTimeline, Map<string, string>>();

  constructor(private readonly book: Book) {}

  holderOf(security: SecurityTimeline, triggerId: string): string | undefined {
    let holders = this.holders.get(security);
    if (holders === undefined) {
      holders = new Map();
      this.holders.set(security, holders);
      for (const { event } of this.book.claims.get(security.securityId) ?? []) {
        for (const id of event.sourceIds) {
          const source = this.book.securities.get(id);
          if (source === undefined) continue;
          for (const trigger of this.book.triggersOf(source).keys())
            if (!holders.has(trigger)) holders.set(trigger, id);
        }
      }
    }
    return holders.get(triggerId);
  }
}

function checkTrigger(event: BookEvent, book: Book, report: Reporter, inherited: InheritedTriggers): void {
  const { record, families, sourceIds } = event;
  const triggerId = textOf(record.data, 'trigger_id');
  const [sourceId] = sourceIds;
  const security = sourceId === undefined ? undefined : book.securities.get(sourceId);
  if (triggerId === undefined || security === undefined || !families.includes(security.family)) return;
  const triggers = book.triggersOf(security);
  if (triggers.has(triggerId)) return;

  // A transferred security has its own triggers, and events are easily left pointing at those of the old one.
  const predecessor = inherited.holderOf(security, triggerId);
  const known = take(triggers.keys(), MAX_KNOWN_IDS);
  report.add('unknown_trigger', {
    record,
    message: `${record.subject} names the trigger ${triggerId}, which ${security.issuance.subject} does not have${
      predecessor === undefined ? '' : ` (security ${predecessor}, which it came from, does)`
    }`,
    securityIds: [security.securityId],
    details: { triggerId, known, ...(predecessor === undefined ? {} : { predecessorSecurityId: predecessor }) },
  });
}
