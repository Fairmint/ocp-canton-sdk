/**
 * OCF to DAML converter for StockPlanReturnToPool entities.
 */

import { OcpValidationError } from '../../../errors';
import type { OcfStockPlanReturnToPool } from '../../../types';
import type { PkgStockPlanReturnToPoolOcfData } from '../../../types/daml';
import { cleanComments, dateStringToDAMLDate, normalizeNumericString } from '../../../utils/typeConversions';

/**
 * Convert native OCF StockPlanReturnToPool data to DAML format.
 *
 * @param d - The native OCF stock plan return to pool data object
 * @returns The DAML-formatted stock plan return to pool data
 * @throws OcpValidationError if required fields are missing
 */
export function stockPlanReturnToPoolDataToDaml(d: OcfStockPlanReturnToPool): PkgStockPlanReturnToPoolOcfData {
  if (!d.id) {
    throw new OcpValidationError('stockPlanReturnToPool.id', 'Required field is missing or empty', {
      expectedType: 'string',
      receivedValue: d.id,
    });
  }
  return {
    id: d.id,
    date: dateStringToDAMLDate(d.date, 'stockPlanReturnToPool.date'),
    security_id: d.security_id,
    stock_plan_id: d.stock_plan_id,
    quantity: normalizeNumericString(d.quantity, 'stockPlanReturnToPool.quantity'),
    reason_text: d.reason_text,
    comments: cleanComments(d.comments),
  };
}
