import type { Book } from '../book';
import type { Reporter } from '../report';
import type { ValidateOcfBookOptions } from '../types';
import { checkDefinitionReferences } from './definitionReferences';
import { checkIdentity } from './identity';
import { checkLifecycle } from './lifecycle';
import { checkObjectReferences } from './objectReferences';
import { checkQuantities } from './quantities';
import { checkSecurityReferences } from './securityReferences';
import { checkSplits } from './splits';
import { checkSuccessors } from './successors';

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
  checkDefinitionReferences,
  checkSecurityReferences,
  checkObjectReferences,
  checkSplits,
];
