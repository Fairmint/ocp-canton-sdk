import type { OcfStockRepurchase } from '../../../types';
import { damlDateToDateString, damlMonetaryToNative, normalizeNumericString } from '../../../utils/typeConversions';

export interface DamlStockRepurchaseData {
  id: string;
  date: string;
  security_id: string;
  quantity: string;
  price: { amount: string; currency: string };
  balance_security_id?: string;
  consideration_text?: string;
  comments?: string[];
}

export function damlStockRepurchaseToNative(d: DamlStockRepurchaseData): OcfStockRepurchase {
  return {
    object_type: 'TX_STOCK_REPURCHASE',
    id: d.id,
    date: damlDateToDateString(d.date, 'stockRepurchase.date'),
    security_id: d.security_id,
    quantity: normalizeNumericString(d.quantity),
    price: damlMonetaryToNative(d.price),
    ...(d.balance_security_id ? { balance_security_id: d.balance_security_id } : {}),
    ...(typeof d.consideration_text === 'string' ? { consideration_text: d.consideration_text } : {}),
    ...(Array.isArray(d.comments) && d.comments.length > 0 ? { comments: d.comments } : {}),
  };
}
