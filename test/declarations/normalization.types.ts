/** Compile-time contracts for canonicalization helpers in the built SDK declarations. */

import type { OcfPlanSecurityIssuance } from '../../dist/types/native';
import { normalizeEntityType, normalizeObjectType, normalizeOcfData } from '../../dist/utils/planSecurityAliases';

const normalizedEntity = normalizeEntityType('planSecurityIssuance');
const exactEntity: 'equityCompensationIssuance' = normalizedEntity;
void exactEntity;

const normalizedObjectType = normalizeObjectType('TX_PLAN_SECURITY_ISSUANCE');
const exactObjectType: 'TX_EQUITY_COMPENSATION_ISSUANCE' = normalizedObjectType;
void exactObjectType;

declare const planSecurityIssuance: OcfPlanSecurityIssuance;
const normalizedData: Record<string, unknown> = normalizeOcfData(planSecurityIssuance);
void normalizedData;

// @ts-expect-error built declarations must not claim normalization preserves a PlanSecurity object shape
const unsoundPlanSecurityClaim: OcfPlanSecurityIssuance = normalizeOcfData(planSecurityIssuance);
void unsoundPlanSecurityClaim;
