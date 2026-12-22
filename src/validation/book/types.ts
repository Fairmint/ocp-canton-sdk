import type { OcfBookRuleId } from './catalogue';

/**
 * How bad a finding is under OCF, whatever a contract version would do with the record.
 *
 * - `error`: the book contradicts a schema keyword, a schema description or an OCF explainer, or its arithmetic makes the
 *   holdings impossible.
 * - `warning`: the book is legal OCF, but a truthful history rarely looks like this.
 */
export type OcfBookSeverity = 'error' | 'warning';

/**
 * What a rule rests on: a JSON Schema keyword, OCF's descriptions and explainers, arithmetic over the book, or what the
 * SDK refuses or leaves out when it writes the object to the ledger.
 */
export type OcfBookRuleBasis = 'keyword' | 'prose' | 'accounting' | 'ledger';

/** One rule of the book validator, as listed in `OCF_BOOK_RULES`. */
export interface OcfBookRule {
  readonly severity: OcfBookSeverity;
  readonly basis: OcfBookRuleBasis;
  readonly description: string;
}

/**
 * Names one finding: `rule` and `subject` stay the same between runs over the same data, in any order, and no two share
 * both.
 */
export interface OcfBookViolationRef {
  readonly rule: OcfBookRuleId;
  /**
   * What is at fault, such as `TX_STOCK_ISSUANCE:id` or `SECURITY:id`. Where a rule can find several faults in one
   * object, the part follows: `TX_STOCK_ISSUANCE:id/vestings[2]`. For several objects, it is the earliest of them. An
   * object without an id has a number, `TX_STOCK_ISSUANCE:#1`, and an entry that is none is `ENTRY`.
   */
  readonly subject: string;
}

/** One finding about the book. */
export interface OcfBookViolation extends OcfBookViolationRef {
  readonly severity: OcfBookSeverity;
  readonly basis: OcfBookRuleBasis;
  readonly message: string;
  /** The object `id`s of the records involved. */
  readonly recordIds: readonly string[];
  readonly securityIds: readonly string[];
  /** The source's own date for the record at fault, never a corrected one. */
  readonly date?: string;
  /** The finding this one most likely follows from. Fix that one first. */
  readonly causedBy?: OcfBookViolationRef;
  /** JSON-safe facts behind the finding: the numbers compared, the fields involved, hints. */
  readonly details: Readonly<Record<string, unknown>>;
  /** The reviewer's reason, when the caller acknowledged this finding. */
  readonly acknowledged?: string;
}

/** A finding a person has reviewed and accepts, for example a true defect in old records. It is still reported. */
export interface OcfBookAcknowledgement extends OcfBookViolationRef {
  readonly reason: string;
}

/**
 * A book grouped as `extractCantonOcfManifest` returns it. Every member is optional and unchecked, because the validator
 * reports bad data instead of refusing it.
 */
export interface OcfBookManifest {
  readonly issuer?: unknown;
  readonly stockClasses?: Iterable<unknown>;
  readonly stockPlans?: Iterable<unknown>;
  readonly stakeholders?: Iterable<unknown>;
  readonly transactions?: Iterable<unknown>;
  readonly vestingTerms?: Iterable<unknown>;
  readonly valuations?: Iterable<unknown>;
  readonly documents?: Iterable<unknown>;
  readonly financings?: Iterable<unknown>;
  readonly stockLegendTemplates?: Iterable<unknown>;
}

/** A manifest, or the book's OCF objects in any order. */
export type OcfBookInput = OcfBookManifest | Iterable<unknown>;

export interface ValidateOcfBookOptions {
  /**
   * `partial` says that the input is only part of a book (one batch, for example): a missing issuer and references to
   * objects outside the input are then not reported, and rules that need the whole history, such as those on authorized
   * shares and plan pools, are left out. A quantity that a split outside the input could explain is a warning. Defaults
   * to `full`.
   */
  readonly scope?: 'full' | 'partial';
  /** Warnings fail the book too. Defaults to `false`. */
  readonly strict?: boolean;
  /** Findings that no longer fail the book. */
  readonly acknowledged?: readonly OcfBookAcknowledgement[];
  /**
   * How many days may lie between a forward split and an authorized-shares adjustment of the same class before
   * `split_without_authorized_adjustment` is reported: a finite number of at least 0. Defaults to 90.
   */
  readonly splitAuthorizationWindowDays?: number;
  /**
   * The day the book claims to describe, as `YYYY-MM-DD` (an OCF manifest's `as_of`). The validator reads no clock, so
   * `transaction_after_as_of` and `expired_outstanding` are only checked when it is given, and `plan_over_reserved`
   * counts a grant as expired only by this day or that of the last record.
   */
  readonly asOf?: string;
}

export interface OcfBookCounts {
  /** Input entries looked at, unreadable ones included. */
  readonly objects: number;
  readonly errors: number;
  readonly warnings: number;
  /** How many of the errors and warnings are acknowledged. */
  readonly acknowledged: number;
  readonly byRule: Readonly<Partial<Record<OcfBookRuleId, number>>>;
}

export interface OcfBookReport {
  /** No unacknowledged error, and in strict mode no unacknowledged warning either. */
  readonly ok: boolean;
  /**
   * Every finding, errors first, otherwise in rule group and date order. The order of the input changes only the
   * positions given for entries that nothing else names.
   */
  readonly violations: readonly OcfBookViolation[];
  readonly counts: OcfBookCounts;
  /** Acknowledgements that matched nothing: the defect is fixed, or the entry has a typing error. */
  readonly unusedAcknowledgements: readonly OcfBookAcknowledgement[];
}
