import type { Book } from '../book';
import type { OcfBookRuleId } from '../catalogue';
import type { BookRecord } from '../records';
import type { Reporter } from '../report';

interface Missing {
  readonly rule: OcfBookRuleId;
  readonly target: string;
  readonly securityIds: readonly string[];
  readonly records: Set<BookRecord>;
  readonly fields: Set<string>;
  readonly hint: string | undefined;
}

/**
 * Collects unresolved references per missing target, so one missing object gives one finding however many records name
 * it. A partial book reports none: the target may be outside the input.
 */
export class MissingTargets {
  private readonly missing = new Map<string, Missing>();

  constructor(
    private readonly book: Book,
    private readonly report: Reporter
  ) {}

  add(rule: OcfBookRuleId, target: string, { record, field, securityIds = [], hint }: MissingReference): void {
    const key = `${rule}\n${target}`;
    const known = this.missing.get(key);
    if (known === undefined) {
      this.missing.set(key, {
        rule,
        target,
        securityIds,
        records: new Set([record]),
        fields: new Set([field]),
        hint,
      });
    } else {
      known.records.add(record);
      known.fields.add(field);
    }
  }

  /** Requires an object of one type, and says which other type the id has when it has one. */
  requireObject(rule: OcfBookRuleId, type: string, id: string, record: BookRecord, field: string): void {
    if (this.book.find(type, id) !== undefined) return;
    const other = this.book.findAnyType(id);
    this.add(rule, `${type}:${id}`, {
      record,
      field,
      hint: other === undefined ? undefined : `the id belongs to ${other.subject}`,
    });
  }

  flush(): void {
    if (!this.book.full) return;
    for (const { rule, target, securityIds, records, fields, hint } of this.missing.values()) {
      const [first] = records;
      const others = records.size - 1;
      const names = `${first?.subject ?? 'a record'}${others > 0 ? ` and ${others} more` : ''}`;
      this.report.add(rule, {
        subject: target,
        message: `${target} does not exist but is named by ${names}${hint === undefined ? '' : ` (${hint})`}`,
        recordIds: [...records].map(({ id }) => id),
        securityIds,
        ...(first?.date === undefined ? {} : { date: first.date }),
        details: { fields: [...fields], ...(hint === undefined ? {} : { hint }) },
      });
    }
    this.missing.clear();
  }
}

export interface MissingReference {
  readonly record: BookRecord;
  readonly field: string;
  readonly securityIds?: readonly string[];
  readonly hint?: string | undefined;
}
