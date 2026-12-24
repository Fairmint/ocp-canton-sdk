import { OcpValidationError } from '../../../errors';
import type { OcfVestingEvent } from '../../../types';
import { cleanComments, dateStringToDAMLTime } from '../../../utils/typeConversions';

export function vestingEventDataToDaml(d: OcfVestingEvent): Record<string, unknown> {
  if (!d.id) {
    throw new OcpValidationError('vestingEvent.id', 'Required field is missing or empty', {
      expectedType: 'string',
      receivedValue: d.id,
    });
  }
  return {
    id: d.id,
    date: dateStringToDAMLTime(d.date, 'vestingEvent.date'),
    security_id: d.security_id,
    vesting_condition_id: d.vesting_condition_id,
    comments: cleanComments(d.comments),
  };
}
