import { OcpValidationError } from '../../../errors';
import type { OcfWarrantRetraction } from '../../../types';
import { cleanComments, dateStringToDAMLTime } from '../../../utils/typeConversions';

export function warrantRetractionDataToDaml(d: OcfWarrantRetraction): Record<string, unknown> {
  if (!d.id) {
    throw new OcpValidationError('warrantRetraction.id', 'Required field is missing or empty', {
      expectedType: 'string',
      receivedValue: d.id,
    });
  }
  return {
    id: d.id,
    date: dateStringToDAMLTime(d.date, 'warrantRetraction.date'),
    security_id: d.security_id,
    reason_text: d.reason_text,
    comments: cleanComments(d.comments),
  };
}
