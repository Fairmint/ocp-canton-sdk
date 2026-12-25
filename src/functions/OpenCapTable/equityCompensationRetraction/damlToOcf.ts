import type { OcfEquityCompensationRetraction } from '../../../types';
import { damlDateToDateString } from '../../../utils/typeConversions';

export interface DamlEquityCompensationRetractionData {
  id: string;
  date: string;
  security_id: string;
  reason_text: string;
  comments: string[];
}

export function damlEquityCompensationRetractionToNative(
  d: DamlEquityCompensationRetractionData
): OcfEquityCompensationRetraction {
  return {
    object_type: 'TX_EQUITY_COMPENSATION_RETRACTION',
    id: d.id,
    date: damlDateToDateString(d.date, 'equityCompensationRetraction.date'),
    security_id: d.security_id,
    reason_text: d.reason_text,
    ...(d.comments.length > 0 && { comments: d.comments }),
  };
}
