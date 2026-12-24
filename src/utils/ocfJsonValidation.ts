import { OcpErrorCodes, OcpValidationError } from '../errors';
import { findUnsafeJsonIssue, isJsonBudgetIssue, newJsonInspectionState, type UnsafeJsonOptions } from './safeJson';

/**
 * Validate an OCF SDK input before schema parsing or direct conversion touches it.
 *
 * An object property set to `undefined` is accepted as absent, as it serializes: `{ comments: maybeComments }` is the
 * same OCF JSON as leaving `comments` out. An `undefined` array element is still refused.
 *
 * @param options - `envelopeDepth` checks only that many levels, for a value whose parts are each checked on their own
 * @throws OcpValidationError with code OUT_OF_RANGE and classification `json_budget_exceeded` for a value too large to
 *   inspect, and classification `invalid_ocf_json` for one that is not plain JSON
 */
export function assertSafeOcfJson(
  value: unknown,
  source: string,
  options: Pick<UnsafeJsonOptions, 'envelopeDepth'> = {}
): void {
  const issue = findUnsafeJsonIssue(
    value,
    source,
    newJsonInspectionState({ ...options, allowUndefinedProperties: true })
  );
  if (issue === undefined) {
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) return;
    throw new OcpValidationError(source, 'OCF input must be a JSON object', {
      code: OcpErrorCodes.INVALID_TYPE,
      classification: 'invalid_ocf_json',
      expectedType: 'plain JSON object',
      receivedValue: value,
    });
  }

  if (isJsonBudgetIssue(issue)) {
    throw new OcpValidationError(issue.path, issue.message, {
      code: OcpErrorCodes.OUT_OF_RANGE,
      classification: 'json_budget_exceeded',
      context: { issueKind: issue.kind, inspectedValue: source },
    });
  }

  throw new OcpValidationError(issue.path, issue.message, {
    code:
      issue.kind === 'undefined'
        ? OcpErrorCodes.REQUIRED_FIELD_MISSING
        : issue.kind === 'non_json_value' || issue.kind === 'proxy'
          ? OcpErrorCodes.INVALID_TYPE
          : OcpErrorCodes.INVALID_FORMAT,
    classification: 'invalid_ocf_json',
    expectedType: 'plain, dense, accessor-free JSON',
    receivedValue: issue.receivedValue,
    context: { issueKind: issue.kind },
  });
}
