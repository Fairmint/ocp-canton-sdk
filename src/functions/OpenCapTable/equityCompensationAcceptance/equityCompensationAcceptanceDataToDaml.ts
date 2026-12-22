import { OcpValidationError } from '../../../errors';
import type { OcfEquityCompensationAcceptance } from '../../../types';
import { cleanComments, damlTimeToDateString, dateStringToDAMLTime } from '../../../utils/typeConversions';

export interface DamlEquityCompensationAcceptanceData {
  id: string;
  date: string;
  security_id: string;
  comments: string[];
}

export function equityCompensationAcceptanceDataToDaml(d: OcfEquityCompensationAcceptance): Record<string, unknown> {
  if (!d.id) {
    throw new OcpValidationError('equityCompensationAcceptance.id', 'Required field is missing or empty', {
      expectedType: 'string',
      receivedValue: d.id,
    });
  }
  return {
    id: d.id,
    date: dateStringToDAMLTime(d.date, 'equityCompensationAcceptance.date'),
    security_id: d.security_id,
    comments: cleanComments(d.comments),
  };
}

export function damlEquityCompensationAcceptanceToNative(
  damlData: DamlEquityCompensationAcceptanceData
): OcfEquityCompensationAcceptance {
  return {
    object_type: 'TX_EQUITY_COMPENSATION_ACCEPTANCE',
    id: damlData.id,
    date: damlTimeToDateString(damlData.date, 'equityCompensationAcceptance.date'),
    security_id: damlData.security_id,
    ...(Array.isArray(damlData.comments) && damlData.comments.length > 0 ? { comments: damlData.comments } : {}),
  };
}
