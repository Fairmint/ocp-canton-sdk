/**
 * DAML to OCF converters for Valuation entities.
 */

import type { OcfValuation, ValuationType } from '../../../types';
import { ocfEnumValue } from '../../../utils/damlEnums';
import {
  damlDateToDateString,
  damlMonetaryToNative,
  optionalDamlDateToDateString,
} from '../../../utils/typeConversions';

/**
 * Convert DAML OcfValuationType to OCF ValuationType.
 *
 * @param damlType - The DAML valuation type string
 * @returns The OCF valuation type
 * @throws OcpParseError if the DAML type is unknown
 */
export function damlValuationTypeToNative(damlType: string): ValuationType {
  return ocfEnumValue('OcfValuationType', damlType, 'valuation.valuation_type');
}

export interface DamlValuationData {
  id: string;
  stock_class_id: string;
  provider: string | null;
  board_approval_date: string | null;
  stockholder_approval_date: string | null;
  price_per_share: { amount: string; currency: string };
  effective_date: string;
  valuation_type: string;
  comments: string[];
}

export function damlValuationToNative(d: DamlValuationData): OcfValuation {
  const boardApprovalDate = optionalDamlDateToDateString(d.board_approval_date, 'valuation.board_approval_date');
  const stockholderApprovalDate = optionalDamlDateToDateString(
    d.stockholder_approval_date,
    'valuation.stockholder_approval_date'
  );

  return {
    object_type: 'VALUATION',
    id: d.id,
    stock_class_id: d.stock_class_id,
    price_per_share: damlMonetaryToNative(d.price_per_share),
    effective_date: damlDateToDateString(d.effective_date, 'valuation.effective_date'),
    valuation_type: damlValuationTypeToNative(d.valuation_type),
    ...(typeof d.provider === 'string' ? { provider: d.provider } : {}),
    ...(boardApprovalDate !== undefined ? { board_approval_date: boardApprovalDate } : {}),
    ...(stockholderApprovalDate !== undefined ? { stockholder_approval_date: stockholderApprovalDate } : {}),
    ...(d.comments.length > 0 && { comments: d.comments }),
  };
}
