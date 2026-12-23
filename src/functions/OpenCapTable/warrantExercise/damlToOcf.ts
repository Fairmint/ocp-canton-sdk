/**
 * DAML to OCF converters for WarrantExercise entities.
 */

import { OcpErrorCodes, OcpValidationError } from '../../../errors';
import type { OcfWarrantExercise } from '../../../types';
import { damlDateToDateString } from '../../../utils/typeConversions';

/**
 * Convert DAML WarrantExercise data to native OCF format.
 * Used by both getWarrantExerciseAsOcf and the damlToOcf dispatcher.
 *
 * @param d - The DAML warrant exercise data object (untyped for flexibility)
 * @returns The native OCF WarrantExercise object
 */
export function damlWarrantExerciseToNative(d: Record<string, unknown>): OcfWarrantExercise {
  // Validate resulting_security_ids
  // OCF's Exercise primitive sets no minItems on resulting_security_ids, so an empty list is returned as held.
  if (!Array.isArray(d.resulting_security_ids)) {
    throw new OcpValidationError('warrantExercise.resulting_security_ids', 'Required field must be an array', {
      code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
      receivedValue: d.resulting_security_ids,
    });
  }

  // The contract stores an empty trigger_id.
  if (typeof d.trigger_id !== 'string') {
    throw new OcpValidationError('warrantExercise.trigger_id', 'Required field is missing or invalid', {
      code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
      receivedValue: d.trigger_id,
    });
  }

  return {
    object_type: 'TX_WARRANT_EXERCISE',
    id: d.id as string,
    date: damlDateToDateString(d.date, 'warrantExercise.date'),
    security_id: d.security_id as string,
    trigger_id: d.trigger_id,
    resulting_security_ids: d.resulting_security_ids as string[],
    ...(d.consideration_text ? { consideration_text: d.consideration_text as string } : {}),
    ...(Array.isArray(d.comments) && d.comments.length > 0 ? { comments: d.comments as string[] } : {}),
  };
}
