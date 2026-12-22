import type { Book } from '../book';
import { textOf, textsOf } from '../records';
import { indexPath, type Reporter } from '../report';

/** Pairs of fields that say the same thing twice, and values that the ledger does not keep as they are. */
export function checkFieldConflicts(book: Book, report: Reporter): void {
  for (const record of book.records) {
    const empty = textsOf(record.data, 'comments').flatMap((comment, index) => (comment === '' ? [index] : []));
    if (empty.length === 0) continue;
    report.add('empty_comment', {
      record,
      path: indexPath('comments', empty),
      message: `${record.subject} has ${empty.length} empty comment(s), which the ledger does not keep`,
      details: { indexes: empty },
    });
  }

  for (const record of book.ofType('TX_EQUITY_COMPENSATION_ISSUANCE')) {
    const granted = textOf(record.data, 'option_grant_type');
    const compensation = textOf(record.data, 'compensation_type');
    // No compensation type stands for an international option, so INTL never agrees.
    if (granted === undefined || compensation === undefined || compensation === `OPTION_${granted}`) continue;
    const securityId = textOf(record.data, 'security_id');
    report.add('option_grant_type_conflict', {
      record,
      message:
        `${record.subject} has the option_grant_type ${granted}, but the compensation_type ${compensation}` +
        (granted !== 'INTL'
          ? ''
          : compensation === 'OPTION'
            ? '; the ledger keeps only OPTION, so that the option is international is lost'
            : '; the SDK takes INTL only with OPTION, and the ledger does not keep it'),
      securityIds: securityId === undefined ? [] : [securityId],
      details: { optionGrantType: granted, compensationType: compensation },
    });
  }

  for (const record of book.ofType('STAKEHOLDER')) {
    const current = textOf(record.data, 'current_relationship');
    if (current === undefined || !Array.isArray(record.data.current_relationships)) continue;
    const relationships = textsOf(record.data, 'current_relationships');
    if (relationships.includes(current)) continue;
    report.add('relationship_conflict', {
      record,
      message:
        `${record.subject} has the current_relationship ${current}, which its current_relationships do not list; ` +
        (relationships.length === 0 ? 'the ledger keeps the empty list, so it is lost' : 'the ledger keeps both'),
      details: { currentRelationship: current, currentRelationships: relationships },
    });
  }
}
