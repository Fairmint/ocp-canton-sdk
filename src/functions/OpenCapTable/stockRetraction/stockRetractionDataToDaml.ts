import { OcpValidationError } from '../../../errors';
import type { OcfStockRetraction } from '../../../types';
import { cleanComments, dateStringToDAMLTime } from '../../../utils/typeConversions';

export function stockRetractionDataToDaml(d: OcfStockRetraction): Record<string, unknown> {
  if (!d.id) {
    throw new OcpValidationError('stockRetraction.id', 'Required field is missing or empty', {
      expectedType: 'string',
      receivedValue: d.id,
    });
  }
  return {
    id: d.id,
    date: dateStringToDAMLTime(d.date, 'stockRetraction.date'),
    security_id: d.security_id,
    reason_text: d.reason_text,
    comments: cleanComments(d.comments),
  };
}
