import type { Book } from '../book';
import type { OcfBookRuleId } from '../catalogue';
import { objectOf, objectsOf, textOf, textsOf, type BookRecord } from '../records';
import type { Reporter } from '../report';
import { MissingTargets } from './missingTargets';

/** References to stakeholders, classes, plans, terms, legends and the issuer. */
export function checkDefinitionReferences(book: Book, report: Reporter): void {
  const missing = new MissingTargets(book, report);
  const require = (rule: OcfBookRuleId, type: string, record: BookRecord, field: string): void => {
    const id = textOf(record.data, field);
    if (id !== undefined) missing.requireObject(rule, type, id, record, field);
  };

  for (const record of book.allRecords) {
    const { type, data } = record;
    if (type !== 'DOCUMENT' && type !== 'FINANCING') {
      require('missing_stakeholder', 'STAKEHOLDER', record, 'stakeholder_id');
      require('missing_stock_class', 'STOCK_CLASS', record, 'stock_class_id');
      require('missing_stock_plan', 'STOCK_PLAN', record, 'stock_plan_id');
    }
    const namesShares = ['stock_class_id', 'stock_plan_id'].some((field) => textOf(data, field) !== undefined);
    if (type === 'TX_EQUITY_COMPENSATION_ISSUANCE' && !namesShares) {
      report.add('grant_without_class_or_plan', {
        record,
        message: `${record.subject} names neither a stock class nor a stock plan, so nothing tells which shares it is for`,
        securityIds: [textOf(data, 'security_id') ?? ''],
      });
    }
    if (type === 'STOCK_PLAN') {
      for (const id of textsOf(data, 'stock_class_ids')) {
        missing.requireObject('missing_stock_class', 'STOCK_CLASS', id, record, 'stock_class_ids');
      }
    }
    for (const id of textsOf(data, 'stock_legend_ids')) {
      missing.requireObject('missing_stock_legend', 'STOCK_LEGEND_TEMPLATE', id, record, 'stock_legend_ids');
    }
    // The schema lets readers ignore vesting terms beside explicit vestings, so nothing depends on them then.
    const replaced = objectsOf(data, 'vestings').length > 0;
    require(replaced
      ? 'ignored_vesting_terms_missing'
      : 'missing_vesting_terms', 'VESTING_TERMS', record, 'vesting_terms_id');
    for (const id of conversionTargets(record)) {
      missing.requireObject('missing_conversion_target', 'STOCK_CLASS', id, record, 'converts_to_stock_class_id');
    }
  }
  missing.flush();

  checkIssuerReferences(book, report);
  checkPlanClasses(book, report);
  checkRatioAdjustments(book, report);
}

/** The classes that a record's conversion rights convert to. */
function conversionTargets({ type, data }: BookRecord): string[] {
  const rights =
    type === 'STOCK_CLASS'
      ? objectsOf(data, 'conversion_rights')
      : [...objectsOf(data, 'conversion_triggers'), ...objectsOf(data, 'exercise_triggers')].map(
          (trigger) => objectOf(trigger, 'conversion_right') ?? {}
        );
  return rights.flatMap((right) => textOf(right, 'converts_to_stock_class_id') ?? []);
}

function checkIssuerReferences(book: Book, report: Reporter): void {
  const issuers = new Set(book.ofType('ISSUER').map(({ id }) => id));
  // Without an issuer there is nothing to compare with, and `issuer_count` has said so.
  if (issuers.size === 0) return;
  for (const record of book.allRecords) {
    const issuerId = textOf(record.data, 'issuer_id');
    if (issuerId === undefined || issuers.has(issuerId)) continue;
    report.add('issuer_mismatch', {
      record,
      message: `${record.subject} is about the issuer ${issuerId}, which is not the issuer of this book`,
      details: { issuerId },
    });
  }
}

function checkPlanClasses(book: Book, report: Reporter): void {
  const listed = new Map(
    book.ofType('STOCK_PLAN').map(({ id, data }) => [id, new Set(textsOf(data, 'stock_class_ids'))])
  );
  const excluded = new Map<string, { planId: string; classId: string; records: BookRecord[] }>();
  for (const { issuance } of book.securities.values()) {
    const planId = textOf(issuance.data, 'stock_plan_id');
    const classId = textOf(issuance.data, 'stock_class_id');
    if (planId === undefined || classId === undefined || book.find('STOCK_CLASS', classId) === undefined) continue;
    const classes = listed.get(planId);
    if (classes === undefined || classes.has(classId)) continue;
    const subject = `STOCK_PLAN:${planId}/STOCK_CLASS:${classId}`;
    const group = excluded.get(subject) ?? { planId, classId, records: [] };
    group.records.push(issuance);
    excluded.set(subject, group);
  }
  for (const [subject, { planId, classId, records }] of excluded) {
    report.add('plan_excludes_class', {
      subject,
      message: `${records.length} issuance(s) from plan ${planId} are of class ${classId}, which the plan does not list`,
      recordIds: records.map(({ id }) => id),
      securityIds: records.map(({ data }) => textOf(data, 'security_id') ?? ''),
      details: { planId, classId },
    });
  }
}

function checkRatioAdjustments(book: Book, report: Reporter): void {
  for (const record of book.ofType('TX_STOCK_CLASS_CONVERSION_RATIO_ADJUSTMENT')) {
    const stockClass = book.find('STOCK_CLASS', textOf(record.data, 'stock_class_id') ?? '');
    if (stockClass === undefined) continue;
    const rights = objectsOf(stockClass.data, 'conversion_rights');
    const mechanisms = rights.map((right) => textOf(objectOf(right, 'conversion_mechanism') ?? {}, 'type'));
    if (mechanisms.includes('RATIO_CONVERSION')) continue;
    // The field is optional, so a class that leaves it out does not deny that it has the right.
    const deniesRights = Array.isArray(stockClass.data.conversion_rights) && rights.length === 0;
    report.add(deniesRights ? 'ratio_adjustment_without_right' : 'ratio_adjustment_without_ratio', {
      record,
      message: `${record.subject} adjusts the conversion ratio of ${stockClass.subject}, which ${
        rights.length === 0 ? 'states no conversion right' : 'has no conversion right by ratio'
      }`,
      details: { mechanisms },
    });
  }
}
