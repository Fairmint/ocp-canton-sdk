/** Compile-time contracts for canonicalization helpers exported from source. */

import type { OcfPlanSecurityIssuance } from '../../src/types/native';
import { normalizeEntityType, normalizeObjectType, normalizeOcfData } from '../../src/utils/planSecurityAliases';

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

// @ts-expect-error normalization may rename the discriminator and fields, so the result cannot retain the input type
const unsoundPlanSecurityClaim: OcfPlanSecurityIssuance = normalizeOcfData(planSecurityIssuance);
unsoundPlanSecurityClaim;
