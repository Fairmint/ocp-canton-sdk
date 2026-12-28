import type { OcfConvertibleTransfer } from '../../../types';
import { damlDateToDateString, damlMonetaryToNative } from '../../../utils/typeConversions';

export interface DamlConvertibleTransferData {
  id: string;
  date: string;
  security_id: string;
  amount: { amount: string; currency: string };
  resulting_security_ids: string[];
  balance_security_id?: string;
  consideration_text?: string;
  comments?: string[];
}

export function damlConvertibleTransferToNative(d: DamlConvertibleTransferData): OcfConvertibleTransfer {
  return {
    object_type: 'TX_CONVERTIBLE_TRANSFER',
    id: d.id,
    date: damlDateToDateString(d.date, 'convertibleTransfer.date'),
    security_id: d.security_id,
    amount: damlMonetaryToNative(d.amount),
    resulting_security_ids: d.resulting_security_ids,
    ...(d.balance_security_id ? { balance_security_id: d.balance_security_id } : {}),
    ...(typeof d.consideration_text === 'string' ? { consideration_text: d.consideration_text } : {}),
    ...(Array.isArray(d.comments) && d.comments.length > 0 ? { comments: d.comments } : {}),
  };
}
