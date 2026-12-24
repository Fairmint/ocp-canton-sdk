import type { OcfWarrantTransfer } from '../../../types';
import { type DamlQuantityTransferData, quantityTransferToNative } from '../../../utils/typeConversions';

export type DamlWarrantTransferData = DamlQuantityTransferData;

export function damlWarrantTransferToNative(d: DamlWarrantTransferData): OcfWarrantTransfer {
  return {
    ...quantityTransferToNative(d, 'warrantTransfer.date'),
    object_type: 'TX_WARRANT_TRANSFER',
  };
}
