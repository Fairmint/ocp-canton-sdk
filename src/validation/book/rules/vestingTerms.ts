import type { Book } from '../book';
import type { OcfBookRuleId } from '../catalogue';
import { objectOf, objectsOf, textOf, unitsOf, type BookRecord } from '../records';
import type { Reporter } from '../report';
import { formatUnits } from '../units';
import { PORTION_TOLERANCE } from '../vestingGraph';

/** Each VestingTerms object as a graph: OCF asks for a directed, acyclic one of which only one path is ever taken. */
export function checkVestingTerms(book: Book, report: Reporter): void {
  for (const record of book.ofType('VESTING_TERMS')) {
    checkSigns(record, report);
    const graph = book.vestingGraphOf(record.id);
    if (graph === undefined) continue;
    for (const { rule, conditionId, message, details } of graph.issues) {
      report.add(rule, {
        record,
        subject: `${record.subject}/${conditionId}`,
        message: `The condition ${conditionId} of ${record.subject} ${message}`,
        details: { conditionId, ...details },
      });
    }

    const { best } = graph;
    if (best === undefined) continue;
    const reportTotal = (rule: OcfBookRuleId, words: string, hint = ''): void => {
      report.add(rule, {
        record,
        message: `${record.subject} vests ${words} of a security: at most ${best.portion} on any path${hint}`,
        details: { portion: best.portion },
      });
    };
    if (best.portion > 1 + PORTION_TOLERANCE) reportTotal('vesting_terms_exceed_whole', 'more than the whole');
    // How much a fixed quantity is of a security depends on the security.
    if (best.quantity === 0n && best.portion < 1 - PORTION_TOLERANCE) {
      const isOfRest = objectsOf(record.data, 'vesting_conditions').some(
        (condition) => objectOf(condition, 'portion')?.remainder === true
      );
      const hint = isOfRest
        ? '. Parts of the remainder shrink each time, and may be meant as equal parts of the whole'
        : '';
      reportTotal('vesting_terms_below_whole', 'only a part', hint);
    }
  }
}

/** OCF allows a negative portion or quantity and does not say what it means. */
function checkSigns(record: BookRecord, report: Reporter): void {
  for (const condition of objectsOf(record.data, 'vesting_conditions')) {
    const conditionId = textOf(condition, 'id') ?? '';
    const portion = objectOf(condition, 'portion');
    const [numerator, denominator] = [unitsOf(portion ?? {}, 'numerator'), unitsOf(portion ?? {}, 'denominator')];
    const quantity = portion === undefined ? unitsOf(condition, 'quantity') : undefined;
    const isNegative =
      numerator !== undefined && denominator !== undefined ? numerator * denominator < 0n : (quantity ?? 0n) < 0n;
    if (!isNegative) continue;
    const value =
      quantity === undefined
        ? `${formatUnits(numerator ?? 0n)}/${formatUnits(denominator ?? 0n)}`
        : formatUnits(quantity);
    report.add('negative_quantity', {
      record,
      subject: `${record.subject}/${conditionId}`,
      message: `The condition ${conditionId} of ${record.subject} vests a negative amount: ${value}`,
      details: { conditionId, value },
    });
  }
}
