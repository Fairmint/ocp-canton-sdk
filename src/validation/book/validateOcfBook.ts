import { buildBook } from './book';
import { OcpBookValidationError } from './OcpBookValidationError';
import { readRecords } from './records';
import { Reporter } from './report';
import { RULE_GROUPS } from './rules';
import type { OcfBookInput, OcfBookReport, ValidateOcfBookOptions } from './types';

/**
 * Checks a whole book of native OCF objects and reports everything that is wrong with it.
 *
 * It covers what the JSON schemas can say about each object, and what only the book as a whole can show: references,
 * the order of events, and quantities that do not add up. It needs no ledger and no clock, and it knows no limit of any
 * contract version. Bad data never makes it throw: it is reported, and the checks go on.
 *
 * See `OCF_BOOK_RULES` for the rules, their severity and what each rests on.
 */
export function validateOcfBook(input: OcfBookInput, options: ValidateOcfBookOptions = {}): OcfBookReport {
  const report = new Reporter();
  const { records, objects } = readRecords(input, report);
  const book = buildBook(records, options.scope !== 'partial');
  for (const check of RULE_GROUPS) check(book, report, options);
  return report.finish(objects, options);
}

/**
 * Validates a book and throws when it is not `ok`, so that a caller can refuse to go on. Returns the report otherwise.
 *
 * @throws OcpBookValidationError with the full report
 */
export function assertValidOcfBook(input: OcfBookInput, options: ValidateOcfBookOptions = {}): OcfBookReport {
  const report = validateOcfBook(input, options);
  if (!report.ok) throw new OcpBookValidationError(report);
  return report;
}
