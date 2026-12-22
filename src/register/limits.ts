/**
 * The per-call limits of the `CapTable` anchor's choices that OpenCapTable-v36 enforces. `CapTable_Update` has none: a
 * transaction is bounded only by the synchronizer's request size (`DEFAULT_MAX_REQUEST_SIZE`), which a writer keeps
 * within by splitting a large change over the updates of one batch.
 */

/** Contracts per `CapTable_Purge` (`CapTable.maxContractsPerPurge`). */
export const MAX_CONTRACTS_PER_PURGE = 500;

/** Lots per `CapTable_PlaceHolds` or `CapTable_Settle` (`Holds.maxLotsPerCall`). */
export const MAX_LOTS_PER_CALL = 50;

/** Holds per `CapTable_CancelHolds` (`Holds.maxHoldCancellationsPerCall`). */
export const MAX_HOLD_CANCELLATIONS_PER_CALL = 50;

/** The synchronizer's default `maxRequestSize`, the limit on a transaction's confirmation request. */
export const DEFAULT_MAX_REQUEST_SIZE = 10_485_760;
