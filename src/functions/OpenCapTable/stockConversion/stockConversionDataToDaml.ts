/**
 * OCF to DAML converter for StockConversion entities.
 */

import { OcpValidationError } from '../../../errors';
import type { OcfStockConversion } from '../../../types';
import type { PkgStockConversionOcfData } from '../../../types/daml';
import {
  cleanComments,
  dateStringToDAMLDate,
  normalizeNumericString,
  optionalString,
} from '../../../utils/typeConversions';

/**
 * Convert native OCF StockConversion data to DAML format.
 *
 * @param d - The native OCF stock conversion data object
 * @returns The DAML-formatted stock conversion data
 * @throws OcpValidationError if required fields are missing
 */
export function stockConversionDataToDaml(d: OcfStockConversion): PkgStockConversionOcfData {
  if (!d.id) {
    throw new OcpValidationError('stockConversion.id', 'Required field is missing or empty', {
      expectedType: 'string',
      receivedValue: d.id,
    });
  }
  return {
    id: d.id,
    date: dateStringToDAMLDate(d.date, 'stockConversion.date'),
    security_id: d.security_id,
    quantity_converted: normalizeNumericString(d.quantity_converted, 'stockConversion.quantity_converted'),
    resulting_security_ids: d.resulting_security_ids,
    balance_security_id: optionalString(d.balance_security_id),
    comments: cleanComments(d.comments),
  };
}
