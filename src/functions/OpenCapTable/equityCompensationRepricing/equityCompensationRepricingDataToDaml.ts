/**
 * OCF to DAML converter for EquityCompensationRepricing entities.
 */

import { OcpValidationError } from '../../../errors';
import type { OcfEquityCompensationRepricing } from '../../../types';
import type { PkgEquityCompensationRepricingOcfData } from '../../../types/daml';
import { cleanComments, dateStringToDAMLDate, monetaryToDaml } from '../../../utils/typeConversions';

/**
 * Convert native OCF EquityCompensationRepricing data to DAML format.
 *
 * @param d - The native OCF equity compensation repricing data object
 * @returns The DAML-formatted equity compensation repricing data
 * @throws OcpValidationError if required fields are missing
 */
export function equityCompensationRepricingDataToDaml(
  d: OcfEquityCompensationRepricing
): PkgEquityCompensationRepricingOcfData {
  if (!d.id) {
    throw new OcpValidationError('equityCompensationRepricing.id', 'Required field is missing or empty', {
      expectedType: 'string',
      receivedValue: d.id,
    });
  }
  return {
    id: d.id,
    date: dateStringToDAMLDate(d.date, 'equityCompensationRepricing.date'),
    security_id: d.security_id,
    new_exercise_price: monetaryToDaml(d.new_exercise_price, 'equityCompensationRepricing.new_exercise_price'),
    comments: cleanComments(d.comments),
  };
}
