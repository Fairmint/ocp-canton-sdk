import type { OcfConvertibleRetraction } from '../../../types';
import { damlTimeToDateString } from '../../../utils/typeConversions';

export interface DamlConvertibleRetractionData {
  id: string;
  date: string;
  security_id: string;
  reason_text: string;
  comments: string[];
}

export function damlConvertibleRetractionToNative(d: DamlConvertibleRetractionData): OcfConvertibleRetraction {
  return {
    object_type: 'TX_CONVERTIBLE_RETRACTION',
    id: d.id,
    date: damlTimeToDateString(d.date, 'convertibleRetraction.date'),
    security_id: d.security_id,
    reason_text: d.reason_text,
    ...(d.comments.length > 0 && { comments: d.comments }),
  };
}
