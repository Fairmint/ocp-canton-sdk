import { OcpErrorCodes } from '../../errors/codes';
import { OcpValidationError } from '../../errors/OcpValidationError';
import { buildBook } from './book';
import { parseDate } from './dates';
import { OcpBookValidationError } from './OcpBookValidationError';
import { readRecords } from './records';
import { Reporter } from './report';
import { RULE_GROUPS } from './rules';
import type { OcfBookInput, OcfBookReport, ValidateOcfBookOptions } from './types';

/**
 * Checks a whole book of native OCF objects and reports everything that is wrong with it.
 *
 * It covers what the JSON schemas can say about each object, and what only the book as a whole can show: references,
 * the order of events, and quantities that do not add up. It needs no ledger and no clock. No limit of a contract
 * version is an error; valid OCF that the writers would refuse is a warning, `not_writable`. That looks at one object
 * at a time: the contract can still refuse a book that passes, because it also checks objects against each other. Bad
 * data never makes it throw: it is reported, and the checks go on.
 *
 * See `OCF_BOOK_RULES` for the rules, their severity and what each rests on.
 *
 * @throws OcpValidationError when `options.asOf` is not a date, because the caller would miss the checks it asked for
 */
export function validateOcfBook(input: OcfBookInput, options: ValidateOcfBookOptions = {}): OcfBookReport {
  if (options.asOf !== undefined && parseDate(options.asOf) === undefined) {
    throw new OcpValidationError('options.asOf', 'It must be a calendar date', {
      code: OcpErrorCodes.INVALID_FORMAT,
      expectedType: 'YYYY-MM-DD',
      receivedValue: options.asOf,
    });
  }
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
 * @throws OcpValidationError when `options.asOf` is not a date
 */
export function assertValidOcfBook(input: OcfBookInput, options: ValidateOcfBookOptions = {}): OcfBookReport {
  const report = validateOcfBook(input, options);
  if (!report.ok) throw new OcpBookValidationError(report);
  return report;
}
