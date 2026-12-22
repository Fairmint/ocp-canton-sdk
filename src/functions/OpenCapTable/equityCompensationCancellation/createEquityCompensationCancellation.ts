import type { OcfEquityCompensationCancellation } from '../../../types';
import type { PkgEquityCompensationCancellationOcfData } from '../../../types/daml';
import {
  cleanComments,
  dateStringToDAMLDate,
  normalizeNumericString,
  optionalString,
} from '../../../utils/typeConversions';

export function equityCompensationCancellationDataToDaml(
  d: OcfEquityCompensationCancellation
): PkgEquityCompensationCancellationOcfData {
  return {
    id: d.id,
    security_id: d.security_id,
    reason_text: d.reason_text,
    date: dateStringToDAMLDate(d.date, 'equityCompensationCancellation.date'),
    quantity: normalizeNumericString(d.quantity, 'equityCompensationCancellation.quantity'),
    balance_security_id: optionalString(d.balance_security_id),
    comments: cleanComments(d.comments),
  };
}
