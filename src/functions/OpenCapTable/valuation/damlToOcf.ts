import { OcpErrorCodes, OcpParseError } from '../../../errors';
import type { OcfValuation, ValuationType } from '../../../types';
import {
  damlMonetaryToNative,
  damlTimeToDateString,
  optionalDamlTimeToDateString,
} from '../../../utils/typeConversions';

const DAML_VALUATION_TYPE_MAP: Record<string, ValuationType> = {
  OcfValuationType409A: '409A',
};

export function damlValuationTypeToNative(damlType: string): ValuationType {
  const valuationType = DAML_VALUATION_TYPE_MAP[damlType];
  if (!Object.prototype.hasOwnProperty.call(DAML_VALUATION_TYPE_MAP, damlType) || valuationType === undefined) {
    throw new OcpParseError(`Unknown DAML valuation type: ${damlType}`, {
      source: 'valuation.valuation_type',
      code: OcpErrorCodes.UNKNOWN_ENUM_VALUE,
    });
  }
  return valuationType;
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
  const boardApprovalDate = optionalDamlTimeToDateString(d.board_approval_date, 'valuation.board_approval_date');
  const stockholderApprovalDate = optionalDamlTimeToDateString(
    d.stockholder_approval_date,
    'valuation.stockholder_approval_date'
  );

  return {
    object_type: 'VALUATION',
    id: d.id,
    stock_class_id: d.stock_class_id,
    price_per_share: damlMonetaryToNative(d.price_per_share),
    effective_date: damlTimeToDateString(d.effective_date, 'valuation.effective_date'),
    valuation_type: damlValuationTypeToNative(d.valuation_type),
    ...(d.provider && { provider: d.provider }),
    ...(boardApprovalDate !== undefined ? { board_approval_date: boardApprovalDate } : {}),
    ...(stockholderApprovalDate !== undefined ? { stockholder_approval_date: stockholderApprovalDate } : {}),
    ...(d.comments.length > 0 && { comments: d.comments }),
  };
}
