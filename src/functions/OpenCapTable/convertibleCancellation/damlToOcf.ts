import { OcpErrorCodes, OcpValidationError } from '../../../errors';
import type { OcfConvertibleCancellation } from '../../../types';
import { damlMonetaryToNative, damlTimeToDateString } from '../../../utils/typeConversions';

interface DamlMonetary {
  amount: string;
  currency: string;
}
export interface DamlConvertibleCancellationData {
  id: string;
  date: string;
  security_id: string;
  amount?: DamlMonetary;
  reason_text: string;
  balance_security_id?: string;
  comments?: string[];
}

export function damlConvertibleCancellationToNative(d: DamlConvertibleCancellationData): OcfConvertibleCancellation {
  if (!d.amount) {
    throw new OcpValidationError('convertibleCancellation.amount', 'amount is required for ConvertibleCancellation', {
      code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
    });
  }

  return {
    object_type: 'TX_CONVERTIBLE_CANCELLATION',
    id: d.id,
    date: damlTimeToDateString(d.date, 'convertibleCancellation.date'),
    security_id: d.security_id,
    amount: damlMonetaryToNative(d.amount),
    reason_text: d.reason_text,
    ...(d.balance_security_id ? { balance_security_id: d.balance_security_id } : {}),
    ...(Array.isArray(d.comments) && d.comments.length > 0 ? { comments: d.comments } : {}),
  };
}
