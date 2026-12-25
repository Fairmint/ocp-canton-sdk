import type { OcfEquityCompensationRelease } from '../../../types';
import { damlDateToDateString, damlMonetaryToNative, normalizeNumericString } from '../../../utils/typeConversions';

type DamlMonetary = Parameters<typeof damlMonetaryToNative>[0];

export interface DamlEquityCompensationReleaseData {
  id: string;
  date: string;
  security_id: string;
  quantity: string;
  release_price: DamlMonetary;
  resulting_security_ids: string[];
  settlement_date: string;
  consideration_text?: string | null;
  comments: string[];
}

export function damlEquityCompensationReleaseToNative(
  d: DamlEquityCompensationReleaseData
): OcfEquityCompensationRelease {
  return {
    object_type: 'TX_EQUITY_COMPENSATION_RELEASE',
    id: d.id,
    date: damlDateToDateString(d.date, 'equityCompensationRelease.date'),
    security_id: d.security_id,
    quantity: normalizeNumericString(d.quantity),
    release_price: damlMonetaryToNative(d.release_price),
    settlement_date: damlDateToDateString(d.settlement_date, 'equityCompensationRelease.settlement_date'),
    resulting_security_ids: d.resulting_security_ids,
    ...(typeof d.consideration_text === 'string' ? { consideration_text: d.consideration_text } : {}),
    ...(d.comments.length > 0 && { comments: d.comments }),
  };
}
