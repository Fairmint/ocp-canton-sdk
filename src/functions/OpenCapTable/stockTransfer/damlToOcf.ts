import type { OcfStockTransfer } from '../../../types';
import { type DamlQuantityTransferData, quantityTransferToNative } from '../../../utils/typeConversions';

export type DamlStockTransferData = DamlQuantityTransferData;

export function damlStockTransferToNative(d: DamlStockTransferData): OcfStockTransfer {
  return {
    ...quantityTransferToNative(d, 'stockTransfer.date'),
    object_type: 'TX_STOCK_TRANSFER',
  };
}
