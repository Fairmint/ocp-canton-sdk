import { OcpErrorCodes, OcpValidationError } from '../../../errors';
import type { OcfWarrantTransfer } from '../../../types';
import type { PkgWarrantTransferOcfData } from '../../../types/daml';
import {
  cleanComments,
  dateStringToDAMLDate,
  normalizeNumericString,
  optionalString,
  optionalText,
} from '../../../utils/typeConversions';

export function warrantTransferDataToDaml(d: OcfWarrantTransfer): PkgWarrantTransferOcfData {
  if (!d.id) {
    throw new OcpValidationError('warrantTransfer.id', 'Required field is missing or empty', {
      code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
      expectedType: 'string',
      receivedValue: d.id,
    });
  }
  // Validate required array field
  if (d.resulting_security_ids.length === 0) {
    throw new OcpValidationError(
      'warrantTransfer.resulting_security_ids',
      'resulting_security_ids must contain at least one element',
      { code: OcpErrorCodes.REQUIRED_FIELD_MISSING, receivedValue: d.resulting_security_ids }
    );
  }
  return {
    id: d.id,
    date: dateStringToDAMLDate(d.date, 'warrantTransfer.date'),
    security_id: d.security_id,
    quantity: normalizeNumericString(d.quantity, 'warrantTransfer.quantity'),
    resulting_security_ids: d.resulting_security_ids,
    balance_security_id: optionalString(d.balance_security_id),
    consideration_text: optionalText(d.consideration_text),
    comments: cleanComments(d.comments),
  };
}
