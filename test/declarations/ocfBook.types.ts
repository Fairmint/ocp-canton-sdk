/** Compile-time checks of the whole-book validator as the built SDK declares it. */

import {
  assertValidOcfBook,
  OCF_BOOK_RULES,
  OcpBookValidationError,
  validateOcfBook,
  type OcfBookAcknowledgement,
  type OcfBookReport,
  type OcfBookRuleId,
  type OcfBookSeverity,
  type OcfObject,
  type OcpValidationError,
} from '../../dist';
import type { extractCantonOcfManifest } from '../../dist/replication';

type Assert<T extends true> = T;
type IsEqual<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

declare const manifest: Awaited<ReturnType<typeof extractCantonOcfManifest>>;
declare const objects: readonly OcfObject[];

const report: OcfBookReport = validateOcfBook(manifest);
assertValidOcfBook(objects, { scope: 'partial', strict: true, splitAuthorizationWindowDays: 30, asOf: '2025-01-01' });

const acknowledged: OcfBookAcknowledgement = {
  rule: 'partial_without_balance',
  subject: 'TX_STOCK_CANCELLATION:id',
  reason: 'Reviewed',
};
validateOcfBook(new Set<unknown>(), { acknowledged: [acknowledged] });

// @ts-expect-error A rule id must come from the catalogue.
const unknownRule: OcfBookRuleId = 'no_such_rule';
// @ts-expect-error A book is a manifest or a list.
validateOcfBook(42);

const overdraw: 'error' = OCF_BOOK_RULES.overdraw.severity;
const error: OcpValidationError = new OcpBookValidationError(report);

type SeverityOfViolation = Assert<IsEqual<OcfBookReport['violations'][number]['severity'], OcfBookSeverity>>;

void [unknownRule, overdraw, error];
export type { SeverityOfViolation };
