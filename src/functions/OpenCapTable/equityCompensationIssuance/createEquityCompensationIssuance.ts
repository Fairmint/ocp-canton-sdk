import { type Fairmint } from '@fairmint/open-captable-protocol-daml-js';
import type {
  CompensationType,
  OcfEquityCompensationIssuance,
  OcfPlanSecurityIssuance,
  TerminationWindow,
} from '../../../types';
import type { PkgEquityCompensationIssuanceOcfData } from '../../../types/daml';
import { damlEnumConstructor } from '../../../utils/damlEnums';
import {
  cleanComments,
  dateStringToDAMLDate,
  monetaryToDaml,
  normalizeNumericString,
  nullableDateStringToDAMLDate,
  optionalDateStringToDAMLDate,
  optionalString,
  optionalText,
} from '../../../utils/typeConversions';
import { vestingsToDaml } from '../shared/vesting';
import { requireEquityCompensationPricing } from './equityCompensationPricing';

export function compensationTypeToDaml(t: CompensationType): Fairmint.OpenCapTable.Types.Vesting.OcfCompensationType {
  return damlEnumConstructor('OcfCompensationType', t, 'equityCompensationIssuance.compensation_type');
}

export function terminationWindowReasonToDaml(
  reason: TerminationWindow['reason']
): Fairmint.OpenCapTable.Types.Vesting.OcfTerminationWindowType {
  return damlEnumConstructor(
    'OcfTerminationWindowType',
    reason,
    'equityCompensationIssuance.termination_exercise_windows.reason'
  );
}

export function terminationWindowPeriodTypeToDaml(
  periodType: TerminationWindow['period_type']
): Fairmint.OpenCapTable.Types.Vesting.OcfPeriodType {
  return damlEnumConstructor(
    'OcfPeriodType',
    periodType,
    'equityCompensationIssuance.termination_exercise_windows.period_type'
  );
}

export function equityCompensationIssuanceDataToDaml(
  d: OcfEquityCompensationIssuance & {
    id: string;
    date: string;
    security_id: string;
    custom_id: string;
    stakeholder_id: string;
    stock_plan_id?: string;
    stock_class_id?: string;
    board_approval_date?: string;
    stockholder_approval_date?: string;
    consideration_text?: string;
    vesting_terms_id?: string;
  }
): PkgEquityCompensationIssuanceOcfData {
  return equityCompensationIssuanceLikeDataToDaml(d, 'equityCompensationIssuance');
}

/**
 * Shared DAML payload builder for the canonical equity-compensation issuance and its plan-security alias, so both
 * apply the same OCF pricing requirement and emit the same payload (error paths keep the caller's entity name).
 */
export function equityCompensationIssuanceLikeDataToDaml(
  d: OcfEquityCompensationIssuance | OcfPlanSecurityIssuance,
  source: 'equityCompensationIssuance' | 'planSecurityIssuance'
): PkgEquityCompensationIssuanceOcfData {
  requireEquityCompensationPricing(d.compensation_type, d.exercise_price, d.base_price, source);
  return {
    id: d.id,
    security_id: d.security_id,
    custom_id: d.custom_id,
    stakeholder_id: d.stakeholder_id,
    date: dateStringToDAMLDate(d.date, `${source}.date`),
    board_approval_date: optionalDateStringToDAMLDate(d.board_approval_date, `${source}.board_approval_date`),
    stockholder_approval_date: optionalDateStringToDAMLDate(
      d.stockholder_approval_date,
      `${source}.stockholder_approval_date`
    ),
    consideration_text: optionalText(d.consideration_text),
    security_law_exemptions: d.security_law_exemptions.map((e) => ({
      description: e.description,
      jurisdiction: e.jurisdiction,
    })),
    stock_plan_id: optionalString(d.stock_plan_id),
    stock_class_id: optionalString(d.stock_class_id),
    vesting_terms_id: optionalString(d.vesting_terms_id),
    compensation_type: compensationTypeToDaml(d.compensation_type),
    option_grant_type:
      d.option_grant_type == null
        ? null
        : damlEnumConstructor('OcfOptionType', d.option_grant_type, `${source}.option_grant_type`),
    quantity: normalizeNumericString(d.quantity, 'equityCompensationIssuance.quantity'),
    exercise_price: d.exercise_price
      ? monetaryToDaml(d.exercise_price, 'equityCompensationIssuance.exercise_price')
      : null,
    base_price: d.base_price ? monetaryToDaml(d.base_price, 'equityCompensationIssuance.base_price') : null,
    early_exercisable: d.early_exercisable ?? null,
    vestings: vestingsToDaml(d.vestings, `${source}.vestings`),
    expiration_date: nullableDateStringToDAMLDate(d.expiration_date, `${source}.expiration_date`),
    termination_exercise_windows: d.termination_exercise_windows.map((w) => ({
      reason: terminationWindowReasonToDaml(w.reason),
      period: w.period.toString(),
      period_type: terminationWindowPeriodTypeToDaml(w.period_type),
    })),
    comments: cleanComments(d.comments),
  };
}
