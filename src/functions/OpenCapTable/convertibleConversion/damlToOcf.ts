import type { OcfConvertibleConversion } from '../../../types';
import { damlTimeToDateString, normalizeNumericString } from '../../../utils/typeConversions';

export interface DamlConvertibleConversionData {
  id: string;
  date: string;
  reason_text: string;
  security_id: string;
  trigger_id: string;
  resulting_security_ids: string[];
  balance_security_id?: string | null;
  capitalization_definition?: Record<string, unknown> | null;
  quantity_converted?: string | null;
  comments: string[];
}

export function damlConvertibleConversionToNative(d: DamlConvertibleConversionData): OcfConvertibleConversion {
  return {
    object_type: 'TX_CONVERTIBLE_CONVERSION',
    id: d.id,
    date: damlTimeToDateString(d.date, 'convertibleConversion.date'),
    reason_text: d.reason_text,
    security_id: d.security_id,
    trigger_id: d.trigger_id,
    resulting_security_ids: d.resulting_security_ids,
    ...(d.balance_security_id && { balance_security_id: d.balance_security_id }),
    ...(d.capitalization_definition ? { capitalization_definition: d.capitalization_definition } : {}),
    ...(d.quantity_converted != null ? { quantity_converted: normalizeNumericString(d.quantity_converted) } : {}),
    ...(d.comments.length > 0 && { comments: d.comments }),
  };
}
