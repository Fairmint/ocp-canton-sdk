/**
 * Named aliases for the canonical OCF objects in `native.ts`, discriminated by `object_type`.
 *
 * @module
 */

import type { WithObjectType } from './common';
import type {
  OcfConvertibleAcceptance,
  OcfConvertibleCancellation,
  OcfConvertibleConversion,
  OcfConvertibleIssuance,
  OcfConvertibleRetraction,
  OcfConvertibleTransfer,
  OcfDocument,
  OcfEquityCompensationAcceptance,
  OcfEquityCompensationCancellation,
  OcfEquityCompensationExercise,
  OcfEquityCompensationIssuance,
  OcfEquityCompensationRelease,
  OcfEquityCompensationRepricing,
  OcfEquityCompensationRetraction,
  OcfEquityCompensationTransfer,
  OcfFinancing,
  OcfIssuer,
  OcfIssuerAuthorizedSharesAdjustment,
  OcfPlanSecurityAcceptance,
  OcfPlanSecurityCancellation,
  OcfPlanSecurityExercise,
  OcfPlanSecurityIssuance,
  OcfPlanSecurityRelease,
  OcfPlanSecurityRetraction,
  OcfPlanSecurityTransfer,
  OcfStakeholder,
  OcfStakeholderRelationshipChangeEvent,
  OcfStakeholderStatusChangeEvent,
  OcfStockAcceptance,
  OcfStockCancellation,
  OcfStockClass,
  OcfStockClassAuthorizedSharesAdjustment,
  OcfStockClassConversionRatioAdjustment,
  OcfStockClassSplit,
  OcfStockConsolidation,
  OcfStockConversion,
  OcfStockHold,
  OcfStockHoldCancellation,
  OcfStockIssuance,
  OcfStockLegendTemplate,
  OcfStockPlan,
  OcfStockPlanPoolAdjustment,
  OcfStockPlanReturnToPool,
  OcfStockReissuance,
  OcfStockRepurchase,
  OcfStockRetraction,
  OcfStockTransfer,
  OcfValuation,
  OcfVestingAcceleration,
  OcfVestingEvent,
  OcfVestingStart,
  OcfVestingTerms,
  OcfWarrantAcceptance,
  OcfWarrantCancellation,
  OcfWarrantExercise,
  OcfWarrantIssuance,
  OcfWarrantRetraction,
  OcfWarrantTransfer,
} from './native';

export type OcfIssuerOutput = WithObjectType<OcfIssuer, 'ISSUER'>;

export type OcfStakeholderOutput = WithObjectType<OcfStakeholder, 'STAKEHOLDER'>;

export type OcfStockClassOutput = WithObjectType<OcfStockClass, 'STOCK_CLASS'>;

export type OcfStockLegendTemplateOutput = WithObjectType<OcfStockLegendTemplate, 'STOCK_LEGEND_TEMPLATE'>;

export type OcfStockPlanOutput = WithObjectType<OcfStockPlan, 'STOCK_PLAN'>;

export type OcfVestingTermsOutput = WithObjectType<OcfVestingTerms, 'VESTING_TERMS'>;

export type OcfValuationOutput = WithObjectType<OcfValuation, 'VALUATION'>;

export type OcfDocumentOutput = WithObjectType<OcfDocument, 'DOCUMENT'>;

export type OcfFinancingOutput = WithObjectType<OcfFinancing, 'FINANCING'>;

export type OcfStockIssuanceOutput = WithObjectType<OcfStockIssuance, 'TX_STOCK_ISSUANCE'>;

export type OcfEquityCompensationIssuanceOutput = WithObjectType<
  OcfEquityCompensationIssuance,
  'TX_EQUITY_COMPENSATION_ISSUANCE'
>;

export type OcfWarrantIssuanceOutput = WithObjectType<OcfWarrantIssuance, 'TX_WARRANT_ISSUANCE'>;

export type OcfConvertibleIssuanceOutput = WithObjectType<OcfConvertibleIssuance, 'TX_CONVERTIBLE_ISSUANCE'>;

export type OcfStockTransferOutput = WithObjectType<OcfStockTransfer, 'TX_STOCK_TRANSFER'>;

export type OcfWarrantTransferOutput = WithObjectType<OcfWarrantTransfer, 'TX_WARRANT_TRANSFER'>;

export type OcfConvertibleTransferOutput = WithObjectType<OcfConvertibleTransfer, 'TX_CONVERTIBLE_TRANSFER'>;

export type OcfEquityCompensationTransferOutput = WithObjectType<
  OcfEquityCompensationTransfer,
  'TX_EQUITY_COMPENSATION_TRANSFER'
>;

export type OcfStockCancellationOutput = WithObjectType<OcfStockCancellation, 'TX_STOCK_CANCELLATION'>;

export type OcfWarrantCancellationOutput = WithObjectType<OcfWarrantCancellation, 'TX_WARRANT_CANCELLATION'>;

export type OcfConvertibleCancellationOutput = WithObjectType<
  OcfConvertibleCancellation,
  'TX_CONVERTIBLE_CANCELLATION'
>;

export type OcfEquityCompensationCancellationOutput = WithObjectType<
  OcfEquityCompensationCancellation,
  'TX_EQUITY_COMPENSATION_CANCELLATION'
>;

export type OcfEquityCompensationExerciseOutput = WithObjectType<
  OcfEquityCompensationExercise,
  'TX_EQUITY_COMPENSATION_EXERCISE'
>;

export type OcfWarrantExerciseOutput = WithObjectType<OcfWarrantExercise, 'TX_WARRANT_EXERCISE'>;

export type OcfEquityCompensationReleaseOutput = WithObjectType<
  OcfEquityCompensationRelease,
  'TX_EQUITY_COMPENSATION_RELEASE'
>;

export type OcfStockConversionOutput = WithObjectType<OcfStockConversion, 'TX_STOCK_CONVERSION'>;

export type OcfConvertibleConversionOutput = WithObjectType<OcfConvertibleConversion, 'TX_CONVERTIBLE_CONVERSION'>;

export type OcfStockAcceptanceOutput = WithObjectType<OcfStockAcceptance, 'TX_STOCK_ACCEPTANCE'>;

export type OcfWarrantAcceptanceOutput = WithObjectType<OcfWarrantAcceptance, 'TX_WARRANT_ACCEPTANCE'>;

export type OcfConvertibleAcceptanceOutput = WithObjectType<OcfConvertibleAcceptance, 'TX_CONVERTIBLE_ACCEPTANCE'>;

export type OcfEquityCompensationAcceptanceOutput = WithObjectType<
  OcfEquityCompensationAcceptance,
  'TX_EQUITY_COMPENSATION_ACCEPTANCE'
>;

export type OcfStockRetractionOutput = WithObjectType<OcfStockRetraction, 'TX_STOCK_RETRACTION'>;

export type OcfWarrantRetractionOutput = WithObjectType<OcfWarrantRetraction, 'TX_WARRANT_RETRACTION'>;

export type OcfConvertibleRetractionOutput = WithObjectType<OcfConvertibleRetraction, 'TX_CONVERTIBLE_RETRACTION'>;

export type OcfEquityCompensationRetractionOutput = WithObjectType<
  OcfEquityCompensationRetraction,
  'TX_EQUITY_COMPENSATION_RETRACTION'
>;

// ===== Transaction Types (holds, Fairmint OCF extension) =====

/** Stock Hold output */
export type OcfStockHoldOutput = WithObjectType<OcfStockHold, 'TX_STOCK_HOLD'>;

/** Stock Hold Cancellation output */
export type OcfStockHoldCancellationOutput = WithObjectType<OcfStockHoldCancellation, 'TX_STOCK_HOLD_CANCELLATION'>;

// ===== Transaction Types (repricing) =====

/** Equity Compensation Repricing output */
export type OcfEquityCompensationRepricingOutput = WithObjectType<
  OcfEquityCompensationRepricing,
  'TX_EQUITY_COMPENSATION_REPRICING'
>;

export type OcfIssuerAuthorizedSharesAdjustmentOutput = WithObjectType<
  OcfIssuerAuthorizedSharesAdjustment,
  'TX_ISSUER_AUTHORIZED_SHARES_ADJUSTMENT'
>;

export type OcfStockClassAuthorizedSharesAdjustmentOutput = WithObjectType<
  OcfStockClassAuthorizedSharesAdjustment,
  'TX_STOCK_CLASS_AUTHORIZED_SHARES_ADJUSTMENT'
>;

export type OcfStockClassConversionRatioAdjustmentOutput = WithObjectType<
  OcfStockClassConversionRatioAdjustment,
  'TX_STOCK_CLASS_CONVERSION_RATIO_ADJUSTMENT'
>;

export type OcfStockClassSplitOutput = WithObjectType<OcfStockClassSplit, 'TX_STOCK_CLASS_SPLIT'>;

export type OcfStockPlanPoolAdjustmentOutput = WithObjectType<
  OcfStockPlanPoolAdjustment,
  'TX_STOCK_PLAN_POOL_ADJUSTMENT'
>;

export type OcfStockPlanReturnToPoolOutput = WithObjectType<OcfStockPlanReturnToPool, 'TX_STOCK_PLAN_RETURN_TO_POOL'>;

// The PlanSecurity types are accepted as schema input only: ledger reads and `OcfObject` use the EquityCompensation
// family.

export type OcfPlanSecurityIssuanceOutput = WithObjectType<OcfPlanSecurityIssuance, 'TX_PLAN_SECURITY_ISSUANCE'>;

export type OcfPlanSecurityExerciseOutput = WithObjectType<OcfPlanSecurityExercise, 'TX_PLAN_SECURITY_EXERCISE'>;

export type OcfPlanSecurityCancellationOutput = WithObjectType<
  OcfPlanSecurityCancellation,
  'TX_PLAN_SECURITY_CANCELLATION'
>;

export type OcfPlanSecurityAcceptanceOutput = WithObjectType<OcfPlanSecurityAcceptance, 'TX_PLAN_SECURITY_ACCEPTANCE'>;

export type OcfPlanSecurityReleaseOutput = WithObjectType<OcfPlanSecurityRelease, 'TX_PLAN_SECURITY_RELEASE'>;

export type OcfPlanSecurityRetractionOutput = WithObjectType<OcfPlanSecurityRetraction, 'TX_PLAN_SECURITY_RETRACTION'>;

export type OcfPlanSecurityTransferOutput = WithObjectType<OcfPlanSecurityTransfer, 'TX_PLAN_SECURITY_TRANSFER'>;

export type OcfStockRepurchaseOutput = WithObjectType<OcfStockRepurchase, 'TX_STOCK_REPURCHASE'>;

export type OcfStockConsolidationOutput = WithObjectType<OcfStockConsolidation, 'TX_STOCK_CONSOLIDATION'>;

export type OcfStockReissuanceOutput = WithObjectType<OcfStockReissuance, 'TX_STOCK_REISSUANCE'>;

export type OcfVestingStartOutput = WithObjectType<OcfVestingStart, 'TX_VESTING_START'>;

export type OcfVestingEventOutput = WithObjectType<OcfVestingEvent, 'TX_VESTING_EVENT'>;

export type OcfVestingAccelerationOutput = WithObjectType<OcfVestingAcceleration, 'TX_VESTING_ACCELERATION'>;

export type OcfStakeholderRelationshipChangeEventOutput = WithObjectType<
  OcfStakeholderRelationshipChangeEvent,
  'CE_STAKEHOLDER_RELATIONSHIP'
>;

export type OcfStakeholderStatusChangeEventOutput = WithObjectType<
  OcfStakeholderStatusChangeEvent,
  'CE_STAKEHOLDER_STATUS'
>;

/**
 * Union of all OCF output types, discriminated by `object_type`.
 *
 * @example
 * ```typescript
 * function describe(entity: OcfObject) {
 *   switch (entity.object_type) {
 *     case 'ISSUER':
 *       return entity.legal_name;
 *     case 'STAKEHOLDER':
 *       return entity.name.legal_name;
 *     case 'TX_STOCK_ISSUANCE':
 *       return entity.quantity;
 *     // ...
 *   }
 * }
 * ```
 */
export type OcfObject =
  | OcfIssuerOutput
  | OcfStakeholderOutput
  | OcfStockClassOutput
  | OcfStockLegendTemplateOutput
  | OcfStockPlanOutput
  | OcfVestingTermsOutput
  | OcfValuationOutput
  | OcfDocumentOutput
  | OcfFinancingOutput
  | OcfStockIssuanceOutput
  | OcfEquityCompensationIssuanceOutput
  | OcfWarrantIssuanceOutput
  | OcfConvertibleIssuanceOutput
  | OcfStockTransferOutput
  | OcfWarrantTransferOutput
  | OcfConvertibleTransferOutput
  | OcfEquityCompensationTransferOutput
  | OcfStockCancellationOutput
  | OcfWarrantCancellationOutput
  | OcfConvertibleCancellationOutput
  | OcfEquityCompensationCancellationOutput
  | OcfEquityCompensationExerciseOutput
  | OcfWarrantExerciseOutput
  | OcfEquityCompensationReleaseOutput
  | OcfStockConversionOutput
  | OcfConvertibleConversionOutput
  | OcfStockAcceptanceOutput
  | OcfWarrantAcceptanceOutput
  | OcfConvertibleAcceptanceOutput
  | OcfEquityCompensationAcceptanceOutput
  | OcfStockRetractionOutput
  | OcfWarrantRetractionOutput
  | OcfConvertibleRetractionOutput
  | OcfEquityCompensationRetractionOutput
  | OcfEquityCompensationRepricingOutput
  | OcfIssuerAuthorizedSharesAdjustmentOutput
  | OcfStockClassAuthorizedSharesAdjustmentOutput
  | OcfStockClassConversionRatioAdjustmentOutput
  | OcfStockClassSplitOutput
  | OcfStockPlanPoolAdjustmentOutput
  | OcfStockPlanReturnToPoolOutput
  | OcfStockRepurchaseOutput
  | OcfStockConsolidationOutput
  | OcfStockReissuanceOutput
  | OcfVestingStartOutput
  | OcfVestingEventOutput
  | OcfVestingAccelerationOutput
  // Holds (Fairmint OCF extension)
  | OcfStockHoldOutput
  | OcfStockHoldCancellationOutput
  // Stakeholder Events
  | OcfStakeholderRelationshipChangeEventOutput
  | OcfStakeholderStatusChangeEventOutput;

/** Entity output type for a specific OCF `object_type` discriminant. */
export type OcfOutputForObjectType<T extends OcfObject['object_type']> = Extract<
  OcfObject,
  { readonly object_type: T }
>;
