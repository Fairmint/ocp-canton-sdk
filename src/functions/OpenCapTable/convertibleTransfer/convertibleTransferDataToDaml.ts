import { OcpErrorCodes, OcpValidationError } from '../../../errors';
import type { OcfConvertibleTransfer } from '../../../types';
import type { PkgConvertibleTransferOcfData } from '../../../types/daml';
import {
  cleanComments,
  dateStringToDAMLDate,
  monetaryToDaml,
  optionalString,
  optionalText,
} from '../../../utils/typeConversions';

export function convertibleTransferDataToDaml(d: OcfConvertibleTransfer): PkgConvertibleTransferOcfData {
  if (!d.id) {
    throw new OcpValidationError('convertibleTransfer.id', 'Required field is missing or empty', {
      expectedType: 'string',
      receivedValue: d.id,
    });
  }
  // Validate required array field
  if (d.resulting_security_ids.length === 0) {
    throw new OcpValidationError('convertibleTransfer.resulting_security_ids', 'Must contain at least one element', {
      code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
      receivedValue: d.resulting_security_ids,
    });
  }
  return {
    id: d.id,
    date: dateStringToDAMLDate(d.date, 'convertibleTransfer.date'),
    security_id: d.security_id,
    amount: monetaryToDaml(d.amount, 'convertibleTransfer.amount'),
    resulting_security_ids: d.resulting_security_ids,
    balance_security_id: optionalString(d.balance_security_id),
    consideration_text: optionalText(d.consideration_text),
    comments: cleanComments(d.comments),
  };
}
