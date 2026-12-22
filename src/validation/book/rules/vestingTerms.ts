import type { Book } from '../book';
import type { OcfBookRuleId } from '../catalogue';
import { objectOf, objectsOf } from '../records';
import type { Reporter } from '../report';
import { PORTION_TOLERANCE } from '../vestingGraph';

/** Each VestingTerms object as a graph: OCF asks for a directed, acyclic one of which only one path is ever taken. */
export function checkVestingTerms(book: Book, report: Reporter): void {
  for (const record of book.ofType('VESTING_TERMS')) {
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
