import { OCF_BOOK_RULES, validateOcfBook, type ValidateOcfBookOptions } from '../../../src';
import { definitions, type OcfJson } from './bookFixtures';

/** The rules a history breaks on top of the standard definitions, warnings marked by a question mark. */
export function findings(history: OcfJson[], options?: ValidateOcfBookOptions): string[] {
  return validateOcfBook([...definitions(), ...history], options).violations.map(
    ({ rule }) => `${rule}${OCF_BOOK_RULES[rule].severity === 'warning' ? '?' : ''}`
  );
}
