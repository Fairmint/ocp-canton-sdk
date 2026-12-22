import { OcpValidationError } from '../../../errors';
import type { OcfConvertibleAcceptance } from '../../../types';
import { cleanComments, damlTimeToDateString, dateStringToDAMLTime } from '../../../utils/typeConversions';

export interface DamlConvertibleAcceptanceData {
  id: string;
  date: string;
  security_id: string;
  comments: string[];
}

export function convertibleAcceptanceDataToDaml(d: OcfConvertibleAcceptance): Record<string, unknown> {
  if (!d.id) {
    throw new OcpValidationError('convertibleAcceptance.id', 'Required field is missing or empty', {
      expectedType: 'string',
      receivedValue: d.id,
    });
  }
  return {
    id: d.id,
    date: dateStringToDAMLTime(d.date, 'convertibleAcceptance.date'),
    security_id: d.security_id,
    comments: cleanComments(d.comments),
  };
}

export function damlConvertibleAcceptanceToNative(damlData: DamlConvertibleAcceptanceData): OcfConvertibleAcceptance {
  return {
    object_type: 'TX_CONVERTIBLE_ACCEPTANCE',
    id: damlData.id,
    date: damlTimeToDateString(damlData.date, 'convertibleAcceptance.date'),
    security_id: damlData.security_id,
    ...(Array.isArray(damlData.comments) && damlData.comments.length > 0 ? { comments: damlData.comments } : {}),
  };
}
