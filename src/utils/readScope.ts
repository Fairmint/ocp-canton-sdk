import type { ReadScopeParams } from '../types/common';

/** Forward `readAs` to a ledger read: omitted when undefined, but an explicit empty array is preserved. */
export function ledgerReadScope(params?: ReadScopeParams): Pick<ReadScopeParams, 'readAs'> | Record<never, never> {
  return params?.readAs === undefined ? {} : { readAs: params.readAs };
}
