/**
 * OCF to DAML converter for WarrantExercise entities.
 */

import { OcpValidationError } from '../../../errors';
import type { OcfWarrantExercise } from '../../../types';
import type { PkgWarrantExerciseOcfData } from '../../../types/daml';
import { cleanComments, dateStringToDAMLDate, optionalString } from '../../../utils/typeConversions';

/**
 * Convert native OCF WarrantExercise data to DAML format.
 *
 * @param d - The native OCF warrant exercise data object
 * @returns The DAML-formatted warrant exercise data
 * @throws OcpValidationError if required fields are missing
 */
export function warrantExerciseDataToDaml(d: OcfWarrantExercise): PkgWarrantExerciseOcfData {
  if (!d.id) {
    throw new OcpValidationError('warrantExercise.id', 'Required field is missing or empty', {
      expectedType: 'string',
      receivedValue: d.id,
    });
  }
  // OCF allows an empty trigger_id.
  if (typeof (d.trigger_id as unknown) !== 'string') {
    throw new OcpValidationError('warrantExercise.trigger_id', 'Required field is missing or invalid', {
      expectedType: 'string',
      receivedValue: d.trigger_id,
    });
  }
  return {
    id: d.id,
    date: dateStringToDAMLDate(d.date, 'warrantExercise.date'),
    security_id: d.security_id,
    trigger_id: d.trigger_id,
    resulting_security_ids: d.resulting_security_ids,
    consideration_text: optionalString(d.consideration_text),
    comments: cleanComments(d.comments),
  };
}
