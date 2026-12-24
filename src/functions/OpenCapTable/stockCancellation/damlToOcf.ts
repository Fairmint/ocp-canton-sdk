import type { OcfStockCancellation } from '../../../types';
import { type DamlQuantityCancellationData, quantityCancellationToNative } from '../../../utils/typeConversions';

export type DamlStockCancellationData = DamlQuantityCancellationData;

export function damlStockCancellationToNative(d: DamlStockCancellationData): OcfStockCancellation {
  return {
    ...quantityCancellationToNative(d, 'stockCancellation.date'),
    object_type: 'TX_STOCK_CANCELLATION',
  };
}
