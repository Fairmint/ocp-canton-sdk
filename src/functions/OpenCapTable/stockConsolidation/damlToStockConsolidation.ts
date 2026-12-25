import type { OcfStockConsolidation } from '../../../types/native';
import { damlDateToDateString } from '../../../utils/typeConversions';

export interface DamlStockConsolidationData {
  id: string;
  date: string;
  security_ids: string[];
  resulting_security_id: string;
  reason_text: string | null;
  comments: string[];
}

export function damlStockConsolidationToNative(d: DamlStockConsolidationData): OcfStockConsolidation {
  return {
    object_type: 'TX_STOCK_CONSOLIDATION',
    id: d.id,
    date: damlDateToDateString(d.date, 'stockConsolidation.date'),
    security_ids: d.security_ids,
    resulting_security_id: d.resulting_security_id,
    ...(typeof d.reason_text === 'string' ? { reason_text: d.reason_text } : {}),
    ...(Array.isArray(d.comments) && d.comments.length ? { comments: d.comments } : {}),
  };
}
