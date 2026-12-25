import type { OcfStockPlanReturnToPool } from '../../../types';
import { damlDateToDateString, normalizeNumericString } from '../../../utils/typeConversions';

export interface DamlStockPlanReturnToPoolData {
  id: string;
  date: string;
  security_id: string;
  stock_plan_id: string;
  quantity: string;
  reason_text: string;
  comments: string[];
}

export function damlStockPlanReturnToPoolToNative(d: DamlStockPlanReturnToPoolData): OcfStockPlanReturnToPool {
  return {
    object_type: 'TX_STOCK_PLAN_RETURN_TO_POOL',
    id: d.id,
    date: damlDateToDateString(d.date, 'stockPlanReturnToPool.date'),
    security_id: d.security_id,
    stock_plan_id: d.stock_plan_id,
    quantity: normalizeNumericString(d.quantity),
    reason_text: d.reason_text,
    ...(d.comments.length > 0 && { comments: d.comments }),
  };
}
