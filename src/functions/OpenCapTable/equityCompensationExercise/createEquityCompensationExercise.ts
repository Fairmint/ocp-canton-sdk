import type { OcfEquityCompensationExercise } from '../../../types';
import {
  cleanComments,
  dateStringToDAMLTime,
  normalizeNumericString,
  optionalString,
} from '../../../utils/typeConversions';

export function equityCompensationExerciseDataToDaml(d: OcfEquityCompensationExercise): Record<string, unknown> {
  return {
    id: d.id,
    security_id: d.security_id,
    date: dateStringToDAMLTime(d.date, 'equityCompensationExercise.date'),
    quantity: normalizeNumericString(d.quantity, 'equityCompensationExercise.quantity'),
    consideration_text: optionalString(d.consideration_text),
    resulting_security_ids: d.resulting_security_ids,
    comments: cleanComments(d.comments),
  };
}
