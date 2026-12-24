/** Compile-time contracts for canonicalization helpers exported from source. */

import type { OcfPlanSecurityIssuance } from '../../src/types/native';
import {
  deepNormalizeNumericStrings,
  normalizeEntityType,
  normalizeObjectType,
  normalizeOcfData,
} from '../../src/utils/planSecurityAliases';
import { normalizeZeroUuidSentinels } from '../../src/utils/zeroUuidNormalization';

const normalizedNumericString: string = deepNormalizeNumericStrings('1.00' as const);
normalizedNumericString;

// @ts-expect-error numeric normalization can change a string literal's value
const staleNumericLiteral: '1.00' = deepNormalizeNumericStrings('1.00' as const);
staleNumericLiteral;

const normalizedEntity = normalizeEntityType('planSecurityIssuance');
const exactEntity: 'equityCompensationIssuance' = normalizedEntity;
exactEntity;

const unchangedEntity = normalizeEntityType('stockIssuance');
const exactUnchangedEntity: 'stockIssuance' = unchangedEntity;
exactUnchangedEntity;

const normalizedPlanSecurity = normalizeObjectType('TX_PLAN_SECURITY_ISSUANCE');
const exactPlanSecurity: 'TX_EQUITY_COMPENSATION_ISSUANCE' = normalizedPlanSecurity;
exactPlanSecurity;

const unchangedObjectType = normalizeObjectType('TX_STOCK_ISSUANCE');
const exactUnchangedObjectType: 'TX_STOCK_ISSUANCE' = unchangedObjectType;
exactUnchangedObjectType;

declare const planSecurityIssuance: OcfPlanSecurityIssuance;
const normalizedData: Record<string, unknown> = normalizeOcfData(planSecurityIssuance);
normalizedData;

const normalizedZeroUuidObject: Record<string, unknown> = normalizeZeroUuidSentinels({
  vesting_terms_id: '00000000-0000-0000-0000-000000000000',
});
normalizedZeroUuidObject;

const maybeNormalizedUuid: string | undefined = normalizeZeroUuidSentinels('00000000-0000-0000-0000-000000000000');
maybeNormalizedUuid;

// @ts-expect-error normalization may rename the discriminator and fields, so the result cannot retain the input type
const unsoundPlanSecurityClaim: OcfPlanSecurityIssuance = normalizeOcfData(planSecurityIssuance);
unsoundPlanSecurityClaim;
