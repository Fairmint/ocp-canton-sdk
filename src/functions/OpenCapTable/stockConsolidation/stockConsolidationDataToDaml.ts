import { OcpValidationError } from '../../../errors';
import type { PkgStockConsolidationOcfData } from '../../../types/daml';
import type { OcfStockConsolidation } from '../../../types/native';
import { cleanComments, dateStringToDAMLDate, optionalText } from '../../../utils/typeConversions';

/** Convert native OCF StockConsolidation data to DAML format. Unlike a transfer, it has one resulting security. */
export function stockConsolidationDataToDaml(d: OcfStockConsolidation): PkgStockConsolidationOcfData {
  if (!d.id) {
    throw new OcpValidationError('stockConsolidation.id', 'Required field is missing or empty', {
      expectedType: 'string',
      receivedValue: d.id,
    });
  }
  return {
    id: d.id,
    date: dateStringToDAMLDate(d.date, 'stockConsolidation.date'),
    security_ids: d.security_ids,
    resulting_security_id: d.resulting_security_id,
    reason_text: optionalText(d.reason_text),
    comments: cleanComments(d.comments),
  };
}
