import type { OcfEquityCompensationTransfer } from '../../../types';
import { type DamlQuantityTransferData, quantityTransferToNative } from '../../../utils/typeConversions';

export type DamlEquityCompensationTransferData = DamlQuantityTransferData;

export function damlEquityCompensationTransferToNative(
  d: DamlEquityCompensationTransferData
): OcfEquityCompensationTransfer {
  return {
    ...quantityTransferToNative(d, 'equityCompensationTransfer.date'),
    object_type: 'TX_EQUITY_COMPENSATION_TRANSFER',
  };
}
