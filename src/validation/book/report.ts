import { OCF_BOOK_RULES, type OcfBookRuleId } from './catalogue';
import type { BookRecord } from './records';
import type {
  OcfBookAcknowledgement,
  OcfBookReport,
  OcfBookViolation,
  OcfBookViolationRef,
  ValidateOcfBookOptions,
} from './types';

/** What a rule says about one finding. Severity and basis come from the catalogue. */
export interface Finding {
  readonly message: string;
  /** The record at fault. It gives the subject, date and record id unless they are set. */
  readonly record?: BookRecord;
  readonly subject?: string;
  /** The part of the subject at fault, for a rule that can find several faults in one: `vestings[2]`, for example. */
  readonly path?: string | undefined;
  readonly recordIds?: readonly string[];
  readonly securityIds?: readonly string[];
  readonly date?: string;
  readonly causedBy?: OcfBookViolationRef;
  readonly details?: Readonly<Record<string, unknown>>;
}

/** How many ids a finding lists that a wrong one could have been meant to be. */
export const MAX_KNOWN_IDS = 20;

const MAX_NAMES_IN_MESSAGE = 5;

/** Names a list in a message without letting a long one flood it. The finding's ids are always complete. */
export function nameSome(names: readonly string[]): string {
  const hidden = names.length - MAX_NAMES_IN_MESSAGE;
  return hidden > 0 ? `${names.slice(0, MAX_NAMES_IN_MESSAGE).join(', ')} and ${hidden} more` : names.join(', ');
}

/** Names places in a list: `vestings[0-2,5]`. */
export function indexPath(field: string, indexes: readonly number[]): string {
  const ranges: Array<[number, number]> = [];
  for (const index of indexes) {
    const last = ranges[ranges.length - 1];
    if (last?.[1] === index - 1) last[1] = index;
    else ranges.push([index, index]);
  }
  return `${field}[${ranges.map(([from, to]) => (from === to ? `${from}` : `${from}-${to}`)).join(',')}]`;
}

const refKey = ({ rule, subject }: OcfBookViolationRef): string => `${rule}\n${subject}`;

/** Collects the findings of all rule groups. */
export class Reporter {
  private readonly violations: OcfBookViolation[] = [];
  private readonly causes = new Map<string, OcfBookViolationRef>();
  private readonly timesUsed = new Map<string, number>();
  private readonly namesUsed = new Set<string>();

  add(rule: OcfBookRuleId, finding: Finding): OcfBookViolationRef {
    const { severity, basis } = OCF_BOOK_RULES[rule];
    const { record, securityIds = [] } = finding;
    const subject = this.uniqueSubject(rule, finding);
    const date = finding.date ?? record?.date;
    const causedBy = finding.causedBy ?? this.causeOf(rule, subject, securityIds);
    this.violations.push({
      rule,
      subject,
      severity,
      basis,
      message: finding.message,
      recordIds: finding.recordIds ?? (record === undefined || record.id === '' ? [] : [record.id]),
      securityIds,
      ...(date === undefined ? {} : { date }),
      ...(causedBy === undefined ? {} : { causedBy }),
      details: finding.details ?? {},
    });
    return { rule, subject };
  }

  /**
   * Names the finding. Rules tell their findings on one record apart by `path`. Two that still have one name, such as
   * those on copies of an object, are numbered, so that an acknowledgement never covers more than one. The data can
   * have a name that looks numbered, so a number is only used when it gives a new name.
   */
  private uniqueSubject(rule: OcfBookRuleId, { subject, record, path }: Finding): string {
    const whole = subject ?? record?.subject ?? 'input';
    const name = path === undefined || path === '' ? whole : `${whole}/${path}`;
    const key = refKey({ rule, subject: name });
    let times = this.timesUsed.get(key) ?? 0;
    let unique: string;
    do {
      times += 1;
      unique = times === 1 ? name : `${name}#${times}`;
    } while (this.namesUsed.has(refKey({ rule, subject: unique })));
    this.timesUsed.set(key, times);
    this.namesUsed.add(refKey({ rule, subject: unique }));
    return unique;
  }

  /**
   * Marks a finding as the likely root of whatever else is found on a security: later findings that name the security
   * get it as their `causedBy`. The first mark stays. An error is never put down to a warning, which may be the truth.
   */
  blame(securityId: string, cause: OcfBookViolationRef): void {
    if (!this.causes.has(securityId)) this.causes.set(securityId, cause);
  }

  private causeOf(
    rule: OcfBookRuleId,
    subject: string,
    securityIds: readonly string[]
  ): OcfBookViolationRef | undefined {
    if (this.causes.size === 0) return undefined;
    for (const securityId of securityIds) {
      const cause = this.causes.get(securityId);
      if (cause === undefined || (cause.rule === rule && cause.subject === subject)) continue;
      if (OCF_BOOK_RULES[rule].severity === 'warning' || OCF_BOOK_RULES[cause.rule].severity === 'error') return cause;
    }
    return undefined;
  }

  finish(objects: number, options: ValidateOcfBookOptions): OcfBookReport {
    const acknowledged = new Map<string, OcfBookAcknowledgement>();
    for (const entry of options.acknowledged ?? []) acknowledged.set(refKey(entry), entry);

    const used = new Set<string>();
    const byRule: Partial<Record<OcfBookRuleId, number>> = {};
    const counts = { objects, errors: 0, warnings: 0, acknowledged: 0, byRule };
    let ok = true;
    const all = this.violations.map((violation): OcfBookViolation => {
      counts[violation.severity === 'error' ? 'errors' : 'warnings'] += 1;
      byRule[violation.rule] = (byRule[violation.rule] ?? 0) + 1;
      const key = refKey(violation);
      const entry = acknowledged.get(key);
      if (entry === undefined) {
        if (violation.severity === 'error' || options.strict === true) ok = false;
        return violation;
      }
      used.add(key);
      counts.acknowledged += 1;
      return { ...violation, acknowledged: entry.reason };
    });

    return {
      ok,
      violations: [...all.filter(({ severity }) => severity === 'error'), ...all.filter((v) => v.severity !== 'error')],
      counts,
      unusedAcknowledgements: [...acknowledged].filter(([key]) => !used.has(key)).map(([, entry]) => entry),
    };
  }
}
