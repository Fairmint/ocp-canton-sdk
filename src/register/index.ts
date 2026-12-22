/**
 * The OpenCapTable-v36 register off the ledger: its reader, which admits only genuine register contracts and keeps each
 * book's keys in a {@link RegisterIndex}; the inputs an update needs from that index (`resolveUpdateInputs`); and the
 * arithmetic, derived IDs, claim hashes and split stepping the ledger computes, pinned to it by shared test vectors.
 *
 * The root exports this module as the `register` namespace; the native ledger-state types it operates on are root
 * exports (`StockSecurityState`, `RecordedSplit`, `RegisterRecord`, ...).
 */

export { admitContract, type AdmissionResult, type AdmitContractOptions } from './admission';
export { OcpBookUpdateError, checkUpdate, findUpdateViolations, type CheckUpdateOptions } from './checks';
export * from './draw';
export * from './ids';
export * from './inputs';
export * from './limits';
export * from './locks';
export * from './numeric';
export * from './plan';
export * from './reader';
export * from './registerIndex';
export * from './splits';
export * from './vesting';
export * from './writer';
