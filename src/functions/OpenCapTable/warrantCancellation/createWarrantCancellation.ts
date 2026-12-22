import type { OcfWarrantCancellation } from '../../../types';
import {
  cleanComments,
  dateStringToDAMLTime,
  normalizeNumericString,
  optionalString,
} from '../../../utils/typeConversions';

export function warrantCancellationDataToDaml(d: OcfWarrantCancellation): Record<string, unknown> {
  return {
    id: d.id,
    security_id: d.security_id,
    reason_text: d.reason_text,
    date: dateStringToDAMLTime(d.date, 'warrantCancellation.date'),
    quantity: normalizeNumericString(d.quantity, 'warrantCancellation.quantity'),
    balance_security_id: optionalString(d.balance_security_id),
    comments: cleanComments(d.comments),
  };
}
