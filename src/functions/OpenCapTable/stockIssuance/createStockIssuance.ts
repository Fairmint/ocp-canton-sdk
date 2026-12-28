import { OcpErrorCodes, OcpValidationError } from '../../../errors';
import type { PkgStockIssuanceOcfData, PkgStockIssuanceType } from '../../../types/daml';
import type { OcfStockIssuance, StockIssuanceType } from '../../../types/native';
import { damlEnumConstructor } from '../../../utils/damlEnums';
import {
  cleanComments,
  dateStringToDAMLDate,
  monetaryToDaml,
  normalizeNumericString,
  optionalDateStringToDAMLDate,
  optionalString,
  optionalText,
} from '../../../utils/typeConversions';
import { vestingsToDaml } from '../shared/vesting';

/**
 * Convert native StockIssuanceType to DAML enum value.
 *
 * @param t - Native stock issuance type
 * @returns DAML enum value or null if not specified
 * @throws OcpParseError for unknown issuance types
 */
function getIssuanceType(t: StockIssuanceType | undefined): PkgStockIssuanceType | null {
  if (!t) return null;
  return damlEnumConstructor('OcfStockIssuanceType', t, 'stockIssuance.issuance_type');
}

/**
 * Convert native OcfStockIssuance to DAML StockIssuanceOcfData format.
 *
 * @param d - Native stock issuance data
 * @returns DAML-formatted stock issuance data
 */
export function stockIssuanceDataToDaml(d: OcfStockIssuance): PkgStockIssuanceOcfData {
  if (!d.id) {
    throw new OcpValidationError('stockIssuance.id', 'Required field is missing or empty', {
      code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
    });
  }

  return {
    id: d.id,
    security_id: d.security_id,
    custom_id: d.custom_id,
    stakeholder_id: d.stakeholder_id,
    stock_class_id: d.stock_class_id,
    date: dateStringToDAMLDate(d.date, 'stockIssuance.date'),
    board_approval_date: optionalDateStringToDAMLDate(d.board_approval_date, 'stockIssuance.board_approval_date'),
    stockholder_approval_date: optionalDateStringToDAMLDate(
      d.stockholder_approval_date,
      'stockIssuance.stockholder_approval_date'
    ),
    consideration_text: optionalText(d.consideration_text),
    security_law_exemptions: d.security_law_exemptions.map((e) => ({
      description: e.description,
      jurisdiction: e.jurisdiction,
    })),
    stock_plan_id: optionalString(d.stock_plan_id),
    share_numbers_issued: (d.share_numbers_issued ?? []).map((range, index) => {
      const rangePath = `stockIssuance.share_numbers_issued[${index}]`;
      return {
        starting_share_number: normalizeNumericString(
          range.starting_share_number,
          `${rangePath}.starting_share_number`
        ),
        ending_share_number: normalizeNumericString(range.ending_share_number, `${rangePath}.ending_share_number`),
      };
    }),
    share_price: monetaryToDaml(d.share_price, 'stockIssuance.share_price'),
    quantity: normalizeNumericString(d.quantity, 'stockIssuance.quantity'),
    vesting_terms_id: optionalString(d.vesting_terms_id),
    vestings: vestingsToDaml(d.vestings, 'stockIssuance.vestings'),
    cost_basis: d.cost_basis ? monetaryToDaml(d.cost_basis, 'stockIssuance.cost_basis') : null,
    stock_legend_ids: d.stock_legend_ids,
    issuance_type: getIssuanceType(d.issuance_type),
    comments: cleanComments(d.comments),
  };
}
