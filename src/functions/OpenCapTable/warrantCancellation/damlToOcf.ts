import type { OcfWarrantCancellation } from '../../../types';
import { type DamlQuantityCancellationData, quantityCancellationToNative } from '../../../utils/typeConversions';

export type DamlWarrantCancellationData = DamlQuantityCancellationData;

export function damlWarrantCancellationToNative(d: DamlWarrantCancellationData): OcfWarrantCancellation {
  return {
    ...quantityCancellationToNative(d, 'warrantCancellation.date'),
    object_type: 'TX_WARRANT_CANCELLATION',
  };
}
