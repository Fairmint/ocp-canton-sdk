/**
 * The OpenCapTable-v36 register off the ledger: its reader, which admits only genuine register contracts and keeps each
 * book's keys in a {@link RegisterIndex}; the inputs an update needs from that index (`resolveUpdateInputs`); and the
 * arithmetic, derived IDs and claim hashes the ledger computes, pinned to it by shared test vectors.
 *
 * The root exports this module as the `register` namespace; the native ledger-state types it operates on are root
 * exports (`StockLotState`, `RecordedSplit`, `RegisterRecord`, ...).
 */

export { admitContract, type AdmissionResult, type AdmitContractOptions } from './admission';
export {
  OcpBookUpdateError,
  checkUpdate,
  findUpdateViolations,
  reviewUpdate,
  type CheckUpdateOptions,
  type UpdateReview,
} from './checks';
export { compareClassTotals, type ClassTotalDifference } from './classTotals';
export * from './draw';
export * from './ids';
export {
  describeMissingInput,
  resolveCancelHoldsInputs,
  resolvePlaceHoldsInputs,
  resolveSettleInputs,
  resolveUpdateInputs,
  type MissingInput,
  type ResolvedInputs,
} from './inputs';
export { recordsToReviewForSplit } from './lateSplits';
export * from './limits';
export * from './locks';
export * from './lotCorrections';
export * from './numeric';
export * from './plan';
export * from './reader';
export * from './registerIndex';
export { estimateRequestSize } from './requestSize';
export * from './splits';
export * from './vesting';
export { findUpdateWarnings, type UpdateWarning, type UpdateWarningOptions } from './warnings';
export * from './writer';
