import type { OcfBookRule } from './types';

const error = (basis: OcfBookRule['basis'], description: string) =>
  ({ severity: 'error', basis, description }) satisfies OcfBookRule;
const warning = (basis: OcfBookRule['basis'], description: string) =>
  ({ severity: 'warning', basis, description }) satisfies OcfBookRule;

/**
 * Every rule of the book validator. The ids are public and stable: callers acknowledge and count findings by them.
 *
 * A rule has one severity. Where a check is certain for some books and only suspicious for others, the uncertain case is
 * a separate rule with severity `warning`.
 */
export const OCF_BOOK_RULES = {
  // Objects on their own
  unreadable_object: error('keyword', 'An entry is not a JSON object with a known OCF object_type.'),
  schema_violation: error('keyword', 'An object breaks a keyword of its OCF JSON schema.'),

  // Identity
  duplicate_object_id: error('prose', 'Two objects of one type share an id.'),
  object_id_reused_across_types: warning('prose', 'Objects of different types share an id.'),
  duplicate_security_id: error('prose', 'Two issuances share a security_id, so references to it are ambiguous.'),
  security_id_equals_issuance_id: warning('prose', "An issuance's security_id equals its own object id."),
  issuer_count: error('keyword', 'A full book does not have exactly one issuer.'),
  empty_identifier: warning('prose', 'An id, security_id or stakeholder_id is an empty string.'),
  probable_duplicate_record: warning('accounting', 'Two records with different ids state the same event.'),
  duplicate_custom_id: warning(
    'prose',
    'Two securities outstanding at one time share a custom_id within a stock class or instrument.'
  ),

  // References to definitions
  missing_stakeholder: error('prose', 'A stakeholder_id names no stakeholder.'),
  missing_stock_class: error('prose', 'A stock class id names no stock class.'),
  missing_stock_plan: error('prose', 'A stock_plan_id names no stock plan.'),
  missing_vesting_terms: error('prose', 'A vesting_terms_id that applies names no vesting terms.'),
  ignored_vesting_terms_missing: warning(
    'prose',
    'A vesting_terms_id names no vesting terms, but explicit vestings replace it.'
  ),
  missing_stock_legend: error('prose', 'A stock legend id names no legend template.'),
  missing_conversion_target: error('prose', 'A conversion right converts to a stock class that does not exist.'),
  issuer_mismatch: error('prose', "An issuer_id is not the book's issuer."),
  plan_excludes_class: warning('prose', 'Securities issued from a plan are of a class the plan does not list.'),
  ratio_adjustment_without_right: error(
    'prose',
    'A conversion ratio adjustment on a class that states that it has no conversion rights.'
  ),
  ratio_adjustment_without_ratio: warning(
    'prose',
    'A conversion ratio adjustment on a class whose conversion rights use no ratio or are not given.'
  ),

  // References to securities
  missing_security: error('prose', 'A security id is used that no issuance creates.'),
  wrong_security_family: error('prose', 'A security id names a security of an instrument the record cannot act on.'),
  result_not_stock: warning('prose', 'A conversion, exercise or release results in something other than stock.'),
  no_resulting_securities: warning('prose', 'A conversion, exercise or reissuance results in no security.'),
  repeated_result: warning('prose', 'One event lists the same resulting security twice.'),
  missing_split: error('prose', 'A split_transaction_id names no stock class split.'),
  reissuance_split_mismatch: warning('prose', 'A reissuance names a split of another class or one dated after it.'),
  unknown_trigger: error('prose', "A trigger_id is not among the security's own triggers."),

  // References that may name any kind of object
  missing_document_object: error('prose', 'A document relates to an object that does not exist.'),
  missing_financing_issuance: error('prose', 'A financing names an issuance that does not exist.'),
  financing_shared_issuance: warning('prose', 'Two financings name the same issuance.'),
  missing_capitalization_target: error(
    'prose',
    'A capitalization definition names an unknown class, plan or security.'
  ),
  capitalization_included_and_excluded: warning(
    'prose',
    'A capitalization definition includes and excludes a security.'
  ),

  // Order of events
  event_before_issuance: error('prose', 'An event is dated before the issuance of its security.'),
  acceptance_before_issuance: warning('prose', 'An acceptance is dated before the issuance it accepts.'),
  vesting_event_before_issuance: warning('prose', 'A vesting event is dated before the issuance of its security.'),
  output_before_event: error('prose', 'A resulting or balance security is dated before the event that creates it.'),
  output_after_event: warning('prose', 'A resulting or balance security is dated after the event that creates it.'),
  release_settlement_before_release: warning('prose', 'A release settles before its own date.'),
  adjustment_before_definition: warning('prose', 'A class or plan changes before its board approval date.'),

  // End of a security
  two_terminal_events: error('prose', 'A second event ends a security that has already ended.'),
  event_after_end: error('prose', 'An exercise, release or repricing follows the end of its security.'),
  record_after_end: warning('prose', 'An acceptance, vesting or repricing record follows the end of its security.'),
  used_after_partial: error('prose', 'Events continue on a security after a partial event that named no balance.'),
  multiple_acceptances: warning('prose', 'A security is accepted more than once.'),
  retraction_after_activity: warning('prose', 'A retraction follows an acceptance, exercise or release.'),
  retraction_with_live_outputs: warning('accounting', 'A retracted security resulted from an event that still stands.'),

  // Quantities
  negative_quantity: error('accounting', 'A quantity or amount is negative.'),
  zero_quantity: warning('accounting', 'An issuance or event has a quantity or amount of zero.'),
  overdraw: error('accounting', 'An event takes more than remains of its security.'),
  partial_without_balance: error('prose', 'An event takes part of a security and names no security for the remainder.'),
  balance_on_full_event: warning('prose', 'An event names a balance security although nothing remains.'),
  balance_quantity: error('accounting', 'A balance security does not hold what remains of its source.'),
  transfer_results: error('accounting', 'The results of a transfer do not add up to the quantity transferred.'),
  consolidation_sum: error('accounting', 'A consolidated security does not hold the sum of its sources.'),
  reissuance_sum: error('accounting', 'The results of a reissuance do not add up to its source.'),
  reissuance_other_class: warning('accounting', 'A reissuance results in another class, so its sum cannot be checked.'),
  quantity_mismatch_uncertain: warning(
    'accounting',
    'Quantities do not add up, but OCF does not fix the quantity of the source (estimates, interest, unreadable splits).'
  ),

  // Successors
  successor_is_source: error('prose', 'An event names its own source as its balance or result.'),
  balance_also_result: error('prose', 'One event names the same security as its balance and as a result.'),
  successor_claimed_twice: error(
    'prose',
    'Several events claim to create the same security, although it cannot be the result of all of them.'
  ),
  successor_shared: warning(
    'prose',
    'Several conversions, exercises, releases or transfers together result in one security.'
  ),
  successor_cycle: error('prose', 'Securities are each created from the other.'),
  unlinked_successor: warning('accounting', 'An issuance looks like the balance of a partial event that names none.'),

  // Splits
  split_ratio_not_positive: error('accounting', 'A split ratio has a zero or negative part.'),
  duplicate_split: warning('accounting', 'A class has two splits with the same date and ratio.'),
  split_units_ambiguous: warning(
    'accounting',
    'A quantity fits only in the units of the other side of a split (same-day order, or terms not adjusted for it).'
  ),
  split_rounding: warning('accounting', 'Quantities differ by less than a share after a split that left fractions.'),
  split_below_one_share: warning('accounting', 'A split leaves a lot with less than one share.'),
  split_without_authorized_adjustment: warning(
    'prose',
    'A forward split of a class with a finite authorization has no authorized-shares adjustment near it.'
  ),
} as const;

/** The stable id of a book rule. */
export type OcfBookRuleId = keyof typeof OCF_BOOK_RULES;
