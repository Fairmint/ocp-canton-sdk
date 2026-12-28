import { OcpErrorCodes, OcpValidationError } from '../../../errors';
import type { OcfEquityCompensationTransfer } from '../../../types';
import type { PkgEquityCompensationTransferOcfData } from '../../../types/daml';
import {
  cleanComments,
  dateStringToDAMLDate,
  normalizeNumericString,
  optionalString,
  optionalText,
} from '../../../utils/typeConversions';

export function equityCompensationTransferDataToDaml(
  d: OcfEquityCompensationTransfer
): PkgEquityCompensationTransferOcfData {
  if (!d.id) {
    throw new OcpValidationError('equityCompensationTransfer.id', 'Required field is missing or empty', {
      expectedType: 'string',
      receivedValue: d.id,
    });
  }
  // Validate required array field
  if (d.resulting_security_ids.length === 0) {
    throw new OcpValidationError(
      'equityCompensationTransfer.resulting_security_ids',
      'Must contain at least one element',
      { code: OcpErrorCodes.REQUIRED_FIELD_MISSING, receivedValue: d.resulting_security_ids }
    );
  }
  return {
    id: d.id,
    date: dateStringToDAMLDate(d.date, 'equityCompensationTransfer.date'),
    security_id: d.security_id,
    quantity: normalizeNumericString(d.quantity, 'equityCompensationTransfer.quantity'),
    resulting_security_ids: d.resulting_security_ids,
    balance_security_id: optionalString(d.balance_security_id),
    consideration_text: optionalText(d.consideration_text),
    comments: cleanComments(d.comments),
  };
}
