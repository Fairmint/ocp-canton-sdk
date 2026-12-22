/**
 * OCF to DAML converter for StockClassSplit.
 */

import { OcpValidationError } from '../../../errors';
import type { PkgStockClassSplitOcfData } from '../../../types/daml';
import type { OcfStockClassSplit } from '../../../types/native';
import { cleanComments, dateStringToDAMLDate, normalizeNumericString } from '../../../utils/typeConversions';

/**
 * Convert native OCF StockClassSplit data to DAML format.
 *
 * DAML expects split_ratio as an OcfRatio object { numerator, denominator }
 * while OCF has flat split_ratio_numerator and split_ratio_denominator fields.
 *
 * Note: The OCF type includes optional `board_approval_date` and `stockholder_approval_date`
 * fields, but the DAML StockClassSplitOcfData contract does not support these fields.
 * They are intentionally omitted from the conversion.
 */
export function stockClassSplitDataToDaml(d: OcfStockClassSplit): PkgStockClassSplitOcfData {
  if (!d.id) {
    throw new OcpValidationError('stockClassSplit.id', 'Required field is missing or empty', {
      expectedType: 'string',
      receivedValue: d.id,
    });
  }
  const splitRatio = d.split_ratio;
  const normalizedSplitRatio = {
    numerator: normalizeNumericString(splitRatio.numerator, 'stockClassSplit.split_ratio.numerator'),
    denominator: normalizeNumericString(splitRatio.denominator, 'stockClassSplit.split_ratio.denominator'),
  };

  return {
    id: d.id,
    date: dateStringToDAMLDate(d.date, 'stockClassSplit.date'),
    stock_class_id: d.stock_class_id,
    split_ratio: normalizedSplitRatio,
    comments: cleanComments(d.comments),
  };
}
