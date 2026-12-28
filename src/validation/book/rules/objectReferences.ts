import { documentLocationProblem } from '../../../functions/OpenCapTable/shared/contractLimits';
import { normalizeObjectType } from '../../../utils/planSecurityAliases';
import type { Book } from '../book';
import { pushTo } from '../collections';
import { ISSUANCE_FAMILIES } from '../events';
import { objectOf, objectsOf, textOf, textsOf, type BookRecord } from '../records';
import { nameSome, type Reporter } from '../report';
import { MissingTargets } from './missingTargets';

/** References from documents, financings and capitalization definitions, which may name many kinds of object. */
export function checkObjectReferences(book: Book, report: Reporter): void {
  const missing = new MissingTargets(book, report);
  for (const record of book.ofType('DOCUMENT')) {
    checkLocation(record, report);
    for (const reference of objectsOf(record.data, 'related_objects')) {
      const type = textOf(reference, 'object_type');
      const id = textOf(reference, 'object_id');
      if (type === undefined || id === undefined) continue;
      missing.requireObject('missing_document_object', normalizeObjectType(type), id, record, 'related_objects');
    }
  }
  checkFinancings(book, report, missing);
  for (const record of book.ofType('TX_CONVERTIBLE_CONVERSION')) checkCapitalization(record, book, report, missing);
  missing.flush();
}

function checkLocation(record: BookRecord, report: Reporter): void {
  for (const field of ['path', 'uri'] as const) {
    const value = textOf(record.data, field);
    const problem = value === undefined ? undefined : documentLocationProblem(field, value);
    if (problem === undefined) continue;
    report.add('document_location_invalid', {
      record,
      path: field,
      message: `The ${field} of ${record.subject} is not valid: ${problem}`,
      details: { field, value },
    });
  }
  const path = textOf(record.data, 'path');
  if (path === undefined || !climbsOut(path)) return;
  report.add('document_path_outside_archive', {
    record,
    path: 'path',
    message: `The path of ${record.subject} leads out of the archive it is in`,
    details: { path },
  });
}

/** Whether a relative path climbs above the folder it starts in, as `../a.pdf` and `a/../../b.pdf` do. */
function climbsOut(path: string): boolean {
  let depth = 0;
  for (const part of path.split(/[/\\]/)) {
    if (part === '..') depth -= 1;
    else if (part !== '' && part !== '.') depth += 1;
    if (depth < 0) return true;
  }
  return false;
}

function checkFinancings(book: Book, report: Reporter, missing: MissingTargets): void {
  const issuanceIds = new Map<string, string[]>();
  for (const type of ISSUANCE_FAMILIES.keys()) for (const { id } of book.ofType(type)) pushTo(issuanceIds, id, type);

  const financedBy = new Map<string, BookRecord[]>();
  for (const record of book.ofType('FINANCING')) {
    for (const id of new Set(textsOf(record.data, 'issuance_ids'))) {
      if (!issuanceIds.has(id)) {
        const [issuance] = book.issuances.get(id) ?? [];
        const other = book.findAnyType(id);
        missing.add('missing_financing_issuance', `ISSUANCE:${id}`, {
          record,
          field: 'issuance_ids',
          hint:
            issuance !== undefined
              ? `it is the security_id of ${issuance.subject}, not an object id`
              : other === undefined
                ? undefined
                : `the id belongs to ${other.subject}`,
        });
      }
      pushTo(financedBy, id, record);
    }
  }
  for (const [id, financings] of financedBy) {
    const types = issuanceIds.get(id) ?? [];
    if (types.length > 1) {
      report.add('financing_issuance_ambiguous', {
        subject: `ISSUANCE:${id}`,
        message: `${nameSome(financings.map(({ subject }) => subject))} may mean any of ${types.length} issuances with the id ${id}: ${types.join(', ')}`,
        recordIds: [...financings.map((record) => record.id), id],
        details: { types },
      });
    }
    if (financings.length < 2) continue;
    const date = financings[financings.length - 1]?.date;
    report.add('financing_shared_issuance', {
      subject: `ISSUANCE:${id}`,
      message: `The issuance ${id} belongs to ${financings.length} financings: ${nameSome(financings.map(({ subject }) => subject))}`,
      recordIds: [...financings.map((record) => record.id), id],
      ...(date === undefined ? {} : { date }),
    });
  }
}

function checkCapitalization(record: BookRecord, book: Book, report: Reporter, missing: MissingTargets): void {
  const definition = objectOf(record.data, 'capitalization_definition');
  if (definition === undefined) return;
  const rule = 'missing_capitalization_target';
  for (const id of textsOf(definition, 'include_stock_class_ids')) {
    missing.requireObject(rule, 'STOCK_CLASS', id, record, 'include_stock_class_ids');
  }
  for (const id of textsOf(definition, 'include_stock_plans_ids')) {
    missing.requireObject(rule, 'STOCK_PLAN', id, record, 'include_stock_plans_ids');
  }
  const included = textsOf(definition, 'include_security_ids');
  const excluded = textsOf(definition, 'exclude_security_ids');
  for (const [field, ids] of [
    ['include_security_ids', included],
    ['exclude_security_ids', excluded],
  ] as const) {
    for (const id of ids) {
      if (!book.issuances.has(id)) {
        missing.add(rule, `SECURITY:${id}`, { record, field, securityIds: [id] });
      }
    }
  }

  const excludedIds = new Set(excluded);
  const both = [...new Set(included)].filter((id) => excludedIds.has(id));
  if (both.length === 0) return;
  report.add('capitalization_included_and_excluded', {
    record,
    message: `The capitalization definition of ${record.subject} both includes and excludes ${nameSome(both)}`,
    securityIds: both,
  });
}
