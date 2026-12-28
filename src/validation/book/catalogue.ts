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
  unreadable_object: error(
    'keyword',
    'An entry is not a JSON object with a known OCF object_type, or the input has a member that no manifest has.'
  ),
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
  ignored_vesting_terms_missing: error(
    'ledger',
    'A vesting_terms_id names no vesting terms. Explicit vestings replace it, but the register refuses the name.'
  ),
  missing_stock_legend: error('prose', 'A stock legend id names no legend template.'),
  missing_conversion_target: error('prose', 'A conversion right converts to a stock class that does not exist.'),
  issuer_mismatch: error('prose', "An issuer_id is not the book's issuer."),
  grant_without_class_or_plan: warning(
    'prose',
    'Equity compensation names neither a stock class nor a stock plan, so nothing tells which shares it is for.'
  ),
  grant_class_unclear: warning(
    'prose',
    'Equity compensation names no stock class, and its plan has several, so nothing tells which shares it is for.'
  ),
  plan_excludes_class: warning('prose', 'Securities issued from a plan are of a class the plan does not list.'),
  class_converts_to_itself: error('prose', 'A stock class has a conversion right into itself.'),
  ratio_adjustment_without_ratio: warning(
    'prose',
    'A conversion ratio adjustment on a class whose conversion rights use no ratio or are not given.'
  ),
  ratio_adjustment_price_mismatch: warning(
    'prose',
    'An adjusted conversion ratio is not the price per share of its class over the new conversion price.'
  ),
  document_location_invalid: error(
    'prose',
    'The path of a document is not a relative path, or its uri does not start with a scheme.'
  ),
  document_path_outside_archive: warning(
    'prose',
    'The path of a document climbs out of the ZIP archive that OCF says it is in.'
  ),

  // References to securities
  missing_security: error('prose', 'A security id is used that no issuance creates.'),
  wrong_security_family: error('prose', 'A security id names a security of an instrument the record cannot act on.'),
  result_not_stock: warning('prose', 'A conversion, exercise or release results in something other than stock.'),
  no_resulting_securities: warning('prose', 'A conversion, exercise or reissuance results in no security.'),
  repeated_result: warning('prose', 'One event lists the same resulting security twice.'),
  missing_split: error('prose', 'A split_transaction_id names no stock class split.'),
  reissuance_split_mismatch: error('prose', 'A reissuance names a split of another class or one dated after it.'),
  unknown_trigger: error('prose', "A trigger_id is not among the security's own triggers."),

  // References that may name any kind of object
  missing_document_object: error('prose', 'A document relates to an object that does not exist.'),
  missing_financing_issuance: error('prose', 'A financing names an issuance that does not exist.'),
  financing_issuance_ambiguous: warning(
    'prose',
    'A financing names an issuance ID that issuances of different types share; OCF gives no way to say which.'
  ),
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
  event_before_issuance: warning(
    'prose',
    'An event is dated before the issuance of its security. OCF states no order of dates.'
  ),
  acceptance_before_issuance: warning('prose', 'An acceptance is dated before the issuance it accepts.'),
  vesting_event_before_issuance: warning(
    'prose',
    'A vesting event or acceleration is dated before the issuance of its security.'
  ),
  output_before_source: warning(
    'prose',
    'A resulting or balance security is dated before the event that creates it, and before any of its sources existed. OCF states no order of dates.'
  ),
  output_before_event: warning('prose', 'A resulting or balance security is dated before the event that creates it.'),
  output_after_event: warning(
    'prose',
    'A resulting or balance security is dated more than a week after the event that creates it.'
  ),
  release_settlement_before_release: warning('prose', 'A release settles before its own date.'),
  same_day_totals_differ: warning(
    'prose',
    'Two adjustments of one day set different totals. OCF dates have no time, so nothing says which one is in force.'
  ),
  adjustment_before_definition: warning('prose', 'A class or plan changes before its board approval date.'),

  // End of a security
  two_terminal_events: error(
    'prose',
    'A second event ends a security that has already ended. A transfer or conversion ends its security even when it takes only part.'
  ),
  event_after_end: error('prose', 'An exercise, release or repricing follows the end of its security.'),
  record_after_end: warning('prose', 'An acceptance, vesting or repricing record follows the end of its security.'),
  multiple_acceptances: warning('accounting', 'A security is accepted more than once.'),
  retraction_after_activity: warning('prose', 'A retraction follows an acceptance, exercise or release.'),
  retraction_with_live_outputs: warning('accounting', 'A retracted security resulted from an event that still stands.'),

  // Quantities
  negative_quantity: warning(
    'accounting',
    'A quantity, amount, price or ratio is negative. OCF allows the sign and gives it no meaning.'
  ),
  negative_stock_quantity: error(
    'ledger',
    'A stock issuance or event has a negative quantity. OCF allows it, but the register refuses it, because it adds lots up.'
  ),
  zero_quantity: warning(
    'accounting',
    'An issuance or event has a quantity or amount of zero. A convertible may explain that in its consideration_text.'
  ),
  overdraw: error('accounting', 'An event takes more than remains of its security.'),
  partial_without_balance: warning(
    'prose',
    "An event takes part of a security and names no balance security, which OCF's docs ask for and its schema does not. The remainder is counted in the same security, but after a transfer or conversion nothing else can use it."
  ),
  stock_partial_without_balance: error(
    'ledger',
    'An event takes part of a stock security and names no balance security. The register refuses it, because each lot ends with its event.'
  ),
  balance_on_full_event: warning('prose', 'An event names a balance security although nothing remains.'),
  balance_quantity: error('accounting', 'A balance security does not hold what remains of its source.'),
  transfer_results: error('accounting', 'The results of a transfer do not add up to the quantity transferred.'),
  consolidation_sum: error('accounting', 'A consolidated security does not hold the sum of its sources.'),
  reissuance_sum: error('accounting', 'The results of a reissuance do not add up to its source.'),
  reissuance_other_class: warning('accounting', 'A reissuance results in another class, so its sum cannot be checked.'),
  quantity_mismatch_uncertain: warning(
    'accounting',
    'Quantities do not add up, or a security is used after everything was taken, but OCF does not fix the quantity of the source (estimates, interest, payouts, unreadable or missing splits).'
  ),

  // Successors
  successor_is_source: error('prose', 'An event names its own source as its balance or result.'),
  balance_also_result: warning(
    'prose',
    'One event names the same security as its balance and as a result. It counts as the balance.'
  ),
  successor_claimed_twice: error(
    'prose',
    'Several events claim to create the same security, although it cannot be the result of all of them.'
  ),
  successor_shared: warning(
    'prose',
    'Several conversions, exercises, releases, reissuances or transfers together result in one security. Nothing is said when its holder held all sources and their quantities add up to it.'
  ),
  successor_cycle: error('prose', 'Securities are each created from the other.'),
  unlinked_successor: warning(
    'accounting',
    'An issuance looks like the balance of a partial event that names none. The totals count the remainder once.'
  ),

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

  // What successors carry over
  balance_other_holder: error('prose', 'A balance security belongs to another stakeholder than its source.'),
  balance_other_class: error('prose', 'A balance security is of another stock class than its source.'),
  balance_terms_differ: warning('prose', 'A balance security has another type, plan or price than its source.'),
  balance_without_plan: warning('accounting', 'A balance security has no stock plan although its source has one.'),
  transfer_other_class: warning('prose', 'A transfer results in a security of another stock class.'),
  transfer_to_self: warning('prose', 'All results of a transfer belong to the holder who transferred.'),
  reissuance_other_holder: warning('prose', 'A reissuance results in a security of another stakeholder.'),
  consolidation_mixed_holders: warning('prose', 'A consolidation joins securities of several stakeholders.'),
  consolidation_mixed_classes: warning('prose', 'A consolidation joins securities of several stock classes.'),
  successor_vesting_lost: warning(
    'prose',
    'Successors without vesting, and so fully vested, hold more shares than had vested in their source.'
  ),

  // What exercises, releases and stock conversions deliver
  exercise_output_exceeds: error('accounting', 'Exercises or releases result in more shares than they take.'),
  exercise_output_less: warning('accounting', 'Option exercises result in fewer shares than they take.'),
  cash_settled_with_securities: warning('prose', 'A cash-settled appreciation right results in a security.'),
  output_other_holder: warning('prose', 'A conversion, exercise or release results in a security of another holder.'),
  output_other_class: warning(
    'prose',
    'An exercise, release or conversion results in another stock class than the grant or its trigger is for.'
  ),
  stock_conversion_ratio: warning(
    'accounting',
    'A stock conversion does not result in the shares that the conversion ratio in force gives.'
  ),
  stock_conversion_target: warning('prose', 'Stock converts into a class that its conversion rights do not name.'),

  // Warrants
  warrant_second_exercise: warning('prose', 'A warrant is exercised more than once.'),
  warrant_results_exceed: error(
    'accounting',
    'Exercises of a warrant for a fixed or largest quantity result in more shares than that.'
  ),
  warrant_used_after_full_exercise: warning(
    'accounting',
    'A warrant is transferred or cancelled after exercises for its whole quantity.'
  ),

  // Conversion triggers and terms
  duplicate_trigger_id: error('prose', 'Two triggers of one security share a trigger_id.'),
  trigger_range_reversed: error('prose', 'An elective conversion range ends before it starts.'),
  trigger_outside_range: error('prose', 'A conversion or exercise is dated outside the range of its trigger.'),
  trigger_date_mismatch: warning('prose', 'An automatic conversion is not dated on the day of its trigger.'),
  interest_period_reversed: error('prose', 'Interest stops accruing before it starts.'),
  interest_periods_overlap: warning('prose', 'Two interest periods of one conversion mechanism overlap.'),
  conversion_ratio_invalid: error('accounting', 'A ratio in a conversion right has a denominator of zero.'),

  // Authorized shares
  class_over_authorized: warning('accounting', 'More shares of a class are outstanding than are authorized.'),
  issuer_over_authorized: warning('accounting', 'More shares are outstanding than are authorized for the issuer.'),
  class_authorizations_exceed_issuer: warning(
    'accounting',
    'The authorizations of the stock classes add up to more than that of the issuer.'
  ),
  unbounded_class_under_bounded_issuer: warning(
    'accounting',
    'A stock class is authorized without limit, but the issuer is not.'
  ),

  // Stock plan pools
  plan_over_reserved: warning(
    'accounting',
    'More shares are granted from a stock plan than it has reserved. Grants that expire after the book ends do not cure that.'
  ),
  plan_split_ambiguous: warning(
    'accounting',
    'A class of a plan with several classes splits, so the pool cannot be scaled and is not checked.'
  ),
  cancelled_without_return: warning(
    'prose',
    'Cancelled plan securities have no return to pool, and the plan does not say that their shares retire.'
  ),
  return_exceeds_released: error('accounting', 'More shares return to a pool than their securities ever set free.'),
  return_quantity_uncertain: warning(
    'accounting',
    'More shares return to a pool than were cancelled, which only withheld, converted or unreadable quantities could explain.'
  ),
  return_without_cancellation: warning('prose', 'Shares return to a pool while their security is still outstanding.'),
  return_before_event: warning('prose', 'Shares return to a pool before the cancellation that sets them free.'),
  return_of_planless_security: warning('prose', 'Shares of a security from no stock plan return to a pool.'),

  // Vesting terms
  duplicate_vesting_condition: error('prose', 'Two conditions of one vesting terms object share an id.'),
  missing_vesting_condition: error('prose', 'A vesting condition refers to one that its terms do not have.'),
  vesting_graph_cycle: error('prose', 'Vesting conditions follow or wait for each other in a circle.'),
  vesting_amount_invalid: error('accounting', 'A vesting condition vests an undefined part, over zero.'),
  vesting_condition_unreachable: warning('prose', 'A relative vesting condition follows no other condition.'),
  vesting_relative_to_non_ancestor: warning(
    'prose',
    'A vesting condition counts from one that need not have been met before it.'
  ),
  several_vesting_start_conditions: warning('prose', 'Vesting terms have more than one start condition.'),
  vesting_cliff_never_reached: warning('prose', 'A cliff comes after the last installment of its condition.'),
  vesting_terms_exceed_whole: warning('accounting', 'A path through vesting terms vests more than the whole security.'),
  vesting_terms_below_whole: warning(
    'accounting',
    'No path through vesting terms vests the whole security. Parts of the remainder may be meant as equal parts of the whole.'
  ),

  // Vesting records
  unknown_vesting_condition: error(
    'prose',
    "A vesting record names a condition that its security's terms do not have."
  ),
  vesting_condition_trigger_mismatch: error(
    'prose',
    'A vesting record names a condition with another kind of trigger.'
  ),
  vesting_record_without_terms: error('prose', 'A vesting start or event is on a security that has no vesting terms.'),
  vesting_record_beside_vestings: error(
    'prose',
    'A vesting start or event is on a security that has explicit vestings and no vesting terms.'
  ),
  vesting_repeated: warning('prose', 'One vesting condition of a security is recorded as met more than once.'),
  second_vesting_start: warning('prose', 'The vesting of a security starts on two different conditions.'),
  vesting_off_path: warning(
    'prose',
    'A vesting event does not follow from the conditions met before it, or comes after another path was taken.'
  ),
  vesting_not_started: warning('prose', 'An outstanding security has terms with a start condition but no start.'),
  vesting_start_after_event: warning('prose', 'The vesting of a security starts after one of its vesting events.'),

  // Vesting amounts
  vestings_exceed_quantity: error('accounting', 'The vestings of a security add up to more than its quantity.'),
  vestings_exceed_uncertain: warning(
    'accounting',
    'The vestings of stock units or an estimated warrant add up to more than their quantity, which may be a target.'
  ),
  vestings_below_quantity: warning('accounting', 'The vestings of a security add up to less than its quantity.'),
  zero_vesting_amount: warning('accounting', 'A vesting has an amount of zero.'),
  vestings_and_terms_differ: warning(
    'accounting',
    'The vestings and the vesting terms of a security vest different totals.'
  ),
  vesting_terms_exceed_quantity: warning(
    'accounting',
    'The fixed quantities of vesting terms add up to more than the security has.'
  ),
  acceleration_exceeds_quantity: error('accounting', 'Accelerations vest more shares than their security has.'),
  acceleration_exceeds_unvested: warning('accounting', 'An acceleration vests more shares than were still unvested.'),
  acceleration_on_fully_vested: error('prose', 'An acceleration is on a security that was fully vested when issued.'),
  exercise_unvested: warning(
    'accounting',
    'An exercise or release takes more shares than can have vested, and the grant does not say that it is early_exercisable.'
  ),

  // Expiration
  expiration_before_issuance: warning('prose', 'A security expires before it is issued.'),
  exercise_after_expiration: warning('prose', 'A security is exercised after its expiration date.'),
  exercise_after_termination_window: warning(
    'prose',
    'A grant is exercised after the window that its terms give a holder who has left.'
  ),
  expired_outstanding: warning('prose', 'A security has expired by the asOf date, but nothing ends it.'),

  // Share numbers
  share_range_reversed: error('prose', 'A range of share numbers ends before it starts.'),
  share_range_below_one: error('prose', 'A range of share numbers starts below 1.'),
  share_range_not_integer: error('prose', 'A share number has a fraction.'),
  share_ranges_overlap: error('prose', 'Two share-number ranges of one issuance overlap.'),
  share_ranges_sum: error('accounting', 'The share numbers of an issuance are more or fewer than its shares.'),
  share_ranges_sum_uncertain: warning(
    'accounting',
    'The share numbers of an issuance do not match its quantity, which has a fraction of a share.'
  ),
  share_numbers_reused: warning('prose', 'Two outstanding securities of a stock class have the same share number.'),
  successor_share_numbers: warning('prose', 'A successor has share numbers that its source did not have.'),
  share_numbers_lost: warning('prose', 'A source has share numbers, but none of its successors has any.'),

  // Currencies
  convertible_currency_changed: warning('prose', 'A convertible changes its currency in a transfer or cancellation.'),
  repricing_currency: warning('prose', 'A repricing is in another currency than the price it replaces.'),
  balance_price_currency: warning('prose', 'A balance security has a price in another currency than its source.'),
  conversion_price_currency: warning(
    'prose',
    "A conversion price is in another currency than the class's price per share."
  ),
  book_currency_outlier: warning('accounting', 'One record uses a currency that nothing else in the book uses.'),

  unknown_currency: warning('prose', 'A currency is no code of ISO 4217.'),
  unknown_country_code: warning('prose', 'A country is no code of ISO 3166-1.'),

  // Dates
  transaction_after_as_of: warning('prose', 'A transaction is dated after the asOf date.'),
  placeholder_date: warning(
    'accounting',
    'The issuer was formed on 1970-01-01, which is what a database writes for a date that was never entered.'
  ),
  formation_after_as_of: warning('prose', 'The issuer was formed after the asOf date.'),
  before_formation: warning('prose', 'Transactions are dated more than 31 days before the issuer was formed.'),
  approval_after_transaction: warning('prose', 'A transaction was approved after its own date.'),
  valuation_without_board_approval: warning(
    'prose',
    'A 409A valuation has no board_approval_date, which OCF calls essential for one.'
  ),
  issued_before_plan_approval: warning(
    'accounting',
    'A security was issued from a plan more than 31 days before the board approved the plan. OCF states no order of these dates.'
  ),
  issued_before_class_approval: warning(
    'prose',
    'Stock was issued more than 31 days before the board approved its class.'
  ),
  repricing_without_price: warning(
    'prose',
    'A repricing is of compensation that has neither an exercise price nor a base price.'
  ),
  status_conflict: warning('prose', 'Status events of one day give a stakeholder different statuses.'),
  status_unchanged: warning('prose', 'A stakeholder status event states the status that was already in force.'),
  relationship_unchanged: warning(
    'prose',
    'A relationship event starts what had already started, ends what had already ended, or starts and ends the same.'
  ),
  current_status_differs: warning(
    'prose',
    "A stakeholder's current_status is not the one that its latest status event sets."
  ),
  current_relationship_differs: warning(
    'prose',
    "A stakeholder's current relationships are not those that its latest relationship events leave."
  ),
  implausible_year: warning('accounting', 'A date is before 1900 or far in the future.'),

  // Fields that contradict each other or mean nothing
  seniority_below_highest: warning('prose', 'A convertible has a seniority below 1, which OCF calls the highest.'),
  option_grant_type_conflict: warning(
    'prose',
    'An option_grant_type is not what the compensation_type says. INTL goes with a plain OPTION.'
  ),
  relationship_conflict: warning(
    'prose',
    'A current_relationship is not among the current_relationships. The ledger keeps them all.'
  ),

  // What the writers of this SDK do with valid OCF
  not_writable: warning(
    'ledger',
    'The SDK refuses to write a valid object, mostly for a value that the current contract cannot store. What the contract checks between objects is not covered.'
  ),
  placeholder_reference: warning(
    'ledger',
    'An optional reference is the all-zero UUID. The SDK reads it as none and leaves it out.'
  ),
  placeholder_share_range: warning(
    'ledger',
    'A range of share numbers is 0 to 0, which names no share. The SDK reads it as none and leaves it out.'
  ),
  empty_text: warning('ledger', 'A text is empty. The ledger keeps it, but leaves an empty optional id out.'),
} as const;

/** The stable id of a book rule. */
export type OcfBookRuleId = keyof typeof OCF_BOOK_RULES;
