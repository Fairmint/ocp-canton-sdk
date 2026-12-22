import { OcpValidationError } from '../../../errors';
import type { OcfConvertibleRetraction } from '../../../types';
import { cleanComments, dateStringToDAMLTime } from '../../../utils/typeConversions';

export function convertibleRetractionDataToDaml(d: OcfConvertibleRetraction): Record<string, unknown> {
  if (!d.id) {
    throw new OcpValidationError('convertibleRetraction.id', 'Required field is missing or empty', {
      expectedType: 'string',
      receivedValue: d.id,
    });
  }
  return {
    id: d.id,
    date: dateStringToDAMLTime(d.date, 'convertibleRetraction.date'),
    security_id: d.security_id,
    reason_text: d.reason_text,
    comments: cleanComments(d.comments),
  };
}
