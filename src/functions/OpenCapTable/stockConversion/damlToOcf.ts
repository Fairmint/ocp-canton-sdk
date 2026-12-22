import type { OcfStockConversion } from '../../../types';
import { damlTimeToDateString, normalizeNumericString } from '../../../utils/typeConversions';

export interface DamlStockConversionData {
  id: string;
  date: string;
  security_id: string;
  quantity_converted: string;
  resulting_security_ids: string[];
  balance_security_id?: string | null;
  comments: string[];
}

export function damlStockConversionToNative(d: DamlStockConversionData): OcfStockConversion {
  return {
    object_type: 'TX_STOCK_CONVERSION',
    id: d.id,
    date: damlTimeToDateString(d.date, 'stockConversion.date'),
    security_id: d.security_id,
    quantity_converted: normalizeNumericString(d.quantity_converted),
    resulting_security_ids: d.resulting_security_ids,
    ...(d.balance_security_id && { balance_security_id: d.balance_security_id }),
    ...(d.comments.length > 0 && { comments: d.comments }),
  };
}
