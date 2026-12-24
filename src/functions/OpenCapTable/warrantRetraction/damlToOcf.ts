import type { OcfWarrantRetraction } from '../../../types';
import { damlDateToDateString } from '../../../utils/typeConversions';

export interface DamlWarrantRetractionData {
  id: string;
  date: string;
  security_id: string;
  reason_text: string;
  comments: string[];
}

export function damlWarrantRetractionToNative(d: DamlWarrantRetractionData): OcfWarrantRetraction {
  return {
    object_type: 'TX_WARRANT_RETRACTION',
    id: d.id,
    date: damlDateToDateString(d.date, 'warrantRetraction.date'),
    security_id: d.security_id,
    reason_text: d.reason_text,
    ...(d.comments.length > 0 && { comments: d.comments }),
  };
}
