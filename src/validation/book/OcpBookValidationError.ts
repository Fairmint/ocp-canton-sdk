import { OcpErrorCodes } from '../../errors/codes';
import { defineReadonlyErrorFields } from '../../errors/OcpError';
import { OcpValidationError } from '../../errors/OcpValidationError';
import type { OcfBookReport } from './types';

const MAX_VIOLATIONS_IN_MESSAGE = 3;

/** Thrown by `assertValidOcfBook`. The message names the first violations, and `report` has them all. */
export class OcpBookValidationError extends OcpValidationError {
  readonly report: OcfBookReport;

  constructor(report: OcfBookReport) {
    const open = report.violations.filter(({ acknowledged }) => acknowledged === undefined);
    const { errors, warnings, acknowledged } = report.counts;
    const shown = open.slice(0, MAX_VIOLATIONS_IN_MESSAGE).map(({ rule, message }) => `[${rule}] ${message}`);
    super(
      'ocfBook',
      `The book has ${errors} error(s) and ${warnings} warning(s), ${acknowledged} of them acknowledged: ${shown.join('; ')}`,
      {
        code: OcpErrorCodes.INVALID_FORMAT,
        classification: 'invalid_ocf_book',
        context: { errors, warnings, acknowledged, rules: [...new Set(open.map(({ rule }) => rule))].slice(0, 10) },
      }
    );
    this.name = 'OcpBookValidationError';
    this.report = report;
    defineReadonlyErrorFields(this, { report });
  }
}
