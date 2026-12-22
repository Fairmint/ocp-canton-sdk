/**
 * Aliases for the generated DAML types in `@fairmint/open-captable-protocol-daml-js`: the on-ledger shapes, as
 * opposed to the canonical OCF types in `native.ts`. The `Pkg` prefix avoids clashes with SDK types of the same name.
 *
 * @module
 */

import type { Fairmint as DamlFairmint } from '@fairmint/open-captable-protocol-daml-js';

export type PkgIssuerOcfData = DamlFairmint.OpenCapTable.OCF.Issuer.IssuerOcfData;

export type PkgStakeholderOcfData = DamlFairmint.OpenCapTable.OCF.Stakeholder.StakeholderOcfData;

export type PkgStockClassOcfData = DamlFairmint.OpenCapTable.OCF.StockClass.StockClassOcfData;

export type PkgStockIssuanceOcfData = DamlFairmint.OpenCapTable.OCF.StockIssuance.StockIssuanceOcfData;

export type PkgStockIssuanceType = DamlFairmint.OpenCapTable.OCF.StockIssuance.OcfStockIssuanceType;

export type PkgStockTransferOcfData = DamlFairmint.OpenCapTable.OCF.StockTransfer.StockTransferOcfData;

export type PkgStockCancellationOcfData = DamlFairmint.OpenCapTable.OCF.StockCancellation.StockCancellationOcfData;

export type PkgStockRepurchaseOcfData = DamlFairmint.OpenCapTable.OCF.StockRepurchase.StockRepurchaseOcfData;

export type PkgStockPlanOcfData = DamlFairmint.OpenCapTable.OCF.StockPlan.StockPlanOcfData;

export type PkgStockLegendTemplateOcfData =
  DamlFairmint.OpenCapTable.OCF.StockLegendTemplate.StockLegendTemplateOcfData;

export type PkgStockClassAuthorizedSharesAdjustmentOcfData =
  DamlFairmint.OpenCapTable.OCF.StockClassAuthorizedSharesAdjustment.StockClassAuthorizedSharesAdjustmentOcfData;

export type PkgStockPlanPoolAdjustmentOcfData =
  DamlFairmint.OpenCapTable.OCF.StockPlanPoolAdjustment.StockPlanPoolAdjustmentOcfData;

export type PkgEquityCompensationIssuanceOcfData =
  DamlFairmint.OpenCapTable.OCF.EquityCompensationIssuance.EquityCompensationIssuanceOcfData;

export type PkgEquityCompensationExerciseOcfData =
  DamlFairmint.OpenCapTable.OCF.EquityCompensationExercise.EquityCompensationExerciseOcfData;

export type PkgEquityCompensationCancellationOcfData =
  DamlFairmint.OpenCapTable.OCF.EquityCompensationCancellation.EquityCompensationCancellationOcfData;

export type PkgEquityCompensationTransferOcfData =
  DamlFairmint.OpenCapTable.OCF.EquityCompensationTransfer.EquityCompensationTransferOcfData;

export type PkgWarrantIssuanceOcfData = DamlFairmint.OpenCapTable.OCF.WarrantIssuance.WarrantIssuanceOcfData;

export type PkgWarrantCancellationOcfData =
  DamlFairmint.OpenCapTable.OCF.WarrantCancellation.WarrantCancellationOcfData;

export type PkgWarrantTransferOcfData = DamlFairmint.OpenCapTable.OCF.WarrantTransfer.WarrantTransferOcfData;

export type PkgConvertibleIssuanceOcfData =
  DamlFairmint.OpenCapTable.OCF.ConvertibleIssuance.ConvertibleIssuanceOcfData;

export type PkgConvertibleCancellationOcfData =
  DamlFairmint.OpenCapTable.OCF.ConvertibleCancellation.ConvertibleCancellationOcfData;

export type PkgConvertibleTransferOcfData =
  DamlFairmint.OpenCapTable.OCF.ConvertibleTransfer.ConvertibleTransferOcfData;

export type PkgVestingTermsOcfData = DamlFairmint.OpenCapTable.OCF.VestingTerms.VestingTermsOcfData;

export type PkgDocumentOcfData = DamlFairmint.OpenCapTable.OCF.Document.DocumentOcfData;

export type PkgIssuerAuthorizedSharesAdjustmentOcfData =
  DamlFairmint.OpenCapTable.OCF.IssuerAuthorizedSharesAdjustment.IssuerAuthorizedSharesAdjustmentOcfData;

export type DamlMonetary = DamlFairmint.OpenCapTable.Types.Monetary.OcfMonetary;

export type DamlEmail = DamlFairmint.OpenCapTable.Types.Contact.OcfEmail;
export type DamlPhone = DamlFairmint.OpenCapTable.Types.Contact.OcfPhone;
export type DamlEmailType = DamlFairmint.OpenCapTable.Types.Contact.OcfEmailType;
export type DamlPhoneType = DamlFairmint.OpenCapTable.Types.Contact.OcfPhoneType;
