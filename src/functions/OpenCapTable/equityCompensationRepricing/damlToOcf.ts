import type { OcfEquityCompensationRepricing } from '../../../types';
import { damlDateToDateString, damlMonetaryToNative } from '../../../utils/typeConversions';

type DamlMonetary = Parameters<typeof damlMonetaryToNative>[0];

export interface DamlEquityCompensationRepricingData {
  id: string;
  date: string;
  security_id: string;
  new_exercise_price: DamlMonetary;
  comments: string[];
}

export function damlEquityCompensationRepricingToNative(
  d: DamlEquityCompensationRepricingData
): OcfEquityCompensationRepricing {
  return {
    object_type: 'TX_EQUITY_COMPENSATION_REPRICING',
    id: d.id,
    date: damlDateToDateString(d.date, 'equityCompensationRepricing.date'),
    security_id: d.security_id,
    new_exercise_price: damlMonetaryToNative(d.new_exercise_price),
    ...(d.comments.length > 0 && { comments: d.comments }),
  };
}
