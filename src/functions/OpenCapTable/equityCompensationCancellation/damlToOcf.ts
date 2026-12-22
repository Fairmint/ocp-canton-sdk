import type { OcfEquityCompensationCancellation } from '../../../types';
import { type DamlQuantityCancellationData, quantityCancellationToNative } from '../../../utils/typeConversions';

export type DamlEquityCompensationCancellationData = DamlQuantityCancellationData;

export function damlEquityCompensationCancellationToNative(
  d: DamlEquityCompensationCancellationData
): OcfEquityCompensationCancellation {
  return {
    ...quantityCancellationToNative(d, 'equityCompensationCancellation.date'),
    object_type: 'TX_EQUITY_COMPENSATION_CANCELLATION',
  };
}
