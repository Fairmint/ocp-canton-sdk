import type { OcfStockRetraction } from '../../../types';
import { damlDateToDateString } from '../../../utils/typeConversions';

export interface DamlStockRetractionData {
  id: string;
  date: string;
  security_id: string;
  reason_text: string;
  comments: string[];
}

export function damlStockRetractionToNative(d: DamlStockRetractionData): OcfStockRetraction {
  return {
    object_type: 'TX_STOCK_RETRACTION',
    id: d.id,
    date: damlDateToDateString(d.date, 'stockRetraction.date'),
    security_id: d.security_id,
    reason_text: d.reason_text,
    ...(d.comments.length > 0 && { comments: d.comments }),
  };
}
