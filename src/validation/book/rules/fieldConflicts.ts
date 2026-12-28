import type { Book } from '../book';
import { textOf, textsOf } from '../records';
import type { Reporter } from '../report';

/** Pairs of fields that say the same thing twice, but not alike, and a number outside of its scale. */
export function checkFieldConflicts(book: Book, report: Reporter): void {
  for (const record of book.ofType('TX_EQUITY_COMPENSATION_ISSUANCE')) {
    const granted = textOf(record.data, 'option_grant_type');
    const compensation = textOf(record.data, 'compensation_type');
    if (granted === undefined || compensation === undefined) continue;
    // OCF's OPTION is one that is "not NSO or ISO", so it is what INTL says.
    if (compensation === (granted === 'INTL' ? 'OPTION' : `OPTION_${granted}`)) continue;
    const securityId = textOf(record.data, 'security_id');
    report.add('option_grant_type_conflict', {
      record,
      message: `${record.subject} has the option_grant_type ${granted}, but the compensation_type ${compensation}`,
      securityIds: securityId === undefined ? [] : [securityId],
      details: { optionGrantType: granted, compensationType: compensation },
    });
  }

  for (const record of book.ofType('TX_CONVERTIBLE_ISSUANCE')) {
    const { seniority } = record.data;
    if (typeof seniority !== 'number' || seniority >= 1) continue;
    const securityId = textOf(record.data, 'security_id');
    report.add('seniority_below_highest', {
      record,
      message: `${record.subject} has a seniority of ${seniority}, but 1 is the highest`,
      securityIds: securityId === undefined ? [] : [securityId],
      details: { seniority },
    });
  }

  for (const record of book.ofType('STAKEHOLDER')) {
    const current = textOf(record.data, 'current_relationship');
    if (current === undefined || !Array.isArray(record.data.current_relationships)) continue;
    const relationships = textsOf(record.data, 'current_relationships');
    if (relationships.includes(current)) continue;
    const kept = relationships.length === 0 ? current : 'both';
    report.add('relationship_conflict', {
      record,
      message: `${record.subject} has the current_relationship ${current}, which its current_relationships do not list; the ledger keeps ${kept}`,
      details: { currentRelationship: current, currentRelationships: relationships },
    });
  }
}
