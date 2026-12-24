/**
 * Curated public API for the OCP Canton SDK.
 *
 * Generated DAML codecs and low-level conversion/read helpers intentionally stay
 * behind this boundary. Public declarations are expressed only in canonical OCF
 * and Canton client types so strict consumers do not inherit code-generator
 * implementation details.
 */

export * from './environment';
export * from './errors';
export * from './observability';
export * from './OcpClient';

export * from './types/branded';
export * from './types/common';
export * from './types/native';
export * from './types/output';
export * from './types/register';
export * from './types/setup';

export * as register from './register';

export * from './functions/OpenCapTable/capTable/entityTypes';

// The CapTable anchor's choices: builders, result readers and the delivered terms of a settlement
export type { CapTableAnchorRef } from './functions/OpenCapTable/capTable/anchorCommand';
export {
  buildBeginBatchCommand,
  buildEndBatchCommand,
  readBeginBatchResult,
  readEndBatchResult,
  type BatchParams,
} from './functions/OpenCapTable/capTable/batch';
export {
  buildCancelHoldsCommand,
  buildPlaceHoldsCommand,
  readCancelHoldsResult,
  readPlaceHoldsResult,
  type CancelHoldsParams,
  type PlaceHoldsParams,
} from './functions/OpenCapTable/capTable/holds';
export {
  buildSettleCommand,
  findSettleResults,
  readSettleResult,
  type SettleParams,
} from './functions/OpenCapTable/capTable/settle';
export {
  buildBeginTeardownCommand,
  buildCloseCommand,
  buildPurgeCommand,
  buildRemoveCommand,
  readBeginTeardownResult,
  readCloseResult,
  type BeginTeardownParams,
  type CloseParams,
  type PurgeParams,
  type RemoveParams,
} from './functions/OpenCapTable/capTable/teardown';
export {
  CapTableUpdate,
  buildUpdateCommand,
  readUpdateResult,
  type BuildUpdateCommandParams,
  type CapTableUpdateParams,
  type CreateRecordArguments,
  type EditRecordArguments,
} from './functions/OpenCapTable/capTable/update';

export type { IssuerDataInput } from './functions/OpenCapTable/issuer/types';
export {
  withdrawAuthorization,
  type WithdrawAuthorizationParams,
} from './functions/OpenCapTable/issuerAuthorization/withdrawAuthorization';

export * from './validation/book';
