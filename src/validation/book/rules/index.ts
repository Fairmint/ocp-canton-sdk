import type { Book } from '../book';
import type { Reporter } from '../report';
import type { ValidateOcfBookOptions } from '../types';
import { checkCeilings } from './ceilings';
import { checkCodes } from './codes';
import { checkCurrencies } from './currencies';
import { checkDateSanity } from './dateSanity';
import { checkDefinitionReferences } from './definitionReferences';
import { checkDerivedOutputs } from './derivedOutputs';
import { checkExpirations } from './expirations';
import { checkFieldConflicts } from './fieldConflicts';
import { checkIdentity } from './identity';
import { checkLedger } from './ledger';
import { checkLifecycle } from './lifecycle';
import { checkObjectReferences } from './objectReferences';
import { checkPools } from './pools';
import { checkQuantities } from './quantities';
import { checkSecurityReferences } from './securityReferences';
import { checkShareNumbers } from './shareNumbers';
import { checkSplits } from './splits';
import { checkStakeholders } from './stakeholders';
import { checkSuccessors } from './successors';
import { checkSuccessorTerms } from './successorTerms';
import { checkTriggers } from './triggers';
import { checkVestingAmounts } from './vestingAmounts';
import { checkVestingEvents } from './vestingEvents';
import { checkVestingTerms } from './vestingTerms';
import { checkWarrants } from './warrants';

/** One family of rules. It reads the book, reports what it finds and changes nothing. */
export type RuleGroup = (book: Book, report: Reporter, options: ValidateOcfBookOptions) => void;

/**
 * Every rule group, in reporting order. Identity and quantities come before the groups whose findings follow from
 * theirs, because `causedBy` can only name a finding that has been reported.
 */
export const RULE_GROUPS: readonly RuleGroup[] = [
  checkIdentity,
  checkQuantities,
  checkLifecycle,
  checkSuccessors,
  checkSuccessorTerms,
  checkDerivedOutputs,
  checkWarrants,
  checkDefinitionReferences,
  checkSecurityReferences,
  checkObjectReferences,
  checkTriggers,
  checkSplits,
  checkCeilings,
  checkPools,
  checkVestingTerms,
  checkVestingEvents,
  checkVestingAmounts,
  checkExpirations,
  checkShareNumbers,
  checkCurrencies,
  checkCodes,
  checkDateSanity,
  checkStakeholders,
  checkFieldConflicts,
  checkLedger,
];
