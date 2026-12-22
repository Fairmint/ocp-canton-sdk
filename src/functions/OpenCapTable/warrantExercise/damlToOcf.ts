import { OcpErrorCodes, OcpValidationError } from '../../../errors';
import type { OcfWarrantExercise } from '../../../types';
import { damlTimeToDateString, normalizeNumericString } from '../../../utils/typeConversions';

export function damlWarrantExerciseToNative(d: Record<string, unknown>): OcfWarrantExercise {
  const quantity =
    d.quantity === undefined || d.quantity === null
      ? undefined
      : typeof d.quantity === 'number'
        ? d.quantity.toString()
        : d.quantity;
  if (quantity !== undefined && typeof quantity !== 'string') {
    throw new OcpValidationError('warrantExercise.quantity', `Must be string or number, got ${typeof d.quantity}`, {
      code: OcpErrorCodes.INVALID_TYPE,
      expectedType: 'string | number',
      receivedValue: d.quantity,
    });
  }

  if (!Array.isArray(d.resulting_security_ids) || d.resulting_security_ids.length === 0) {
    throw new OcpValidationError('warrantExercise.resulting_security_ids', 'Required field must be a non-empty array', {
      code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
      receivedValue: d.resulting_security_ids,
    });
  }

  if (!d.trigger_id || typeof d.trigger_id !== 'string') {
    throw new OcpValidationError('warrantExercise.trigger_id', 'Required field is missing or invalid', {
      code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
      receivedValue: d.trigger_id,
    });
  }

  return {
    object_type: 'TX_WARRANT_EXERCISE',
    id: d.id as string,
    date: damlTimeToDateString(d.date, 'warrantExercise.date'),
    security_id: d.security_id as string,
    trigger_id: d.trigger_id,
    ...(quantity !== undefined ? { quantity: normalizeNumericString(quantity) } : {}),
    resulting_security_ids: d.resulting_security_ids as string[],
    ...(d.consideration_text ? { consideration_text: d.consideration_text as string } : {}),
    ...(Array.isArray(d.comments) && d.comments.length > 0 ? { comments: d.comments as string[] } : {}),
  };
}
