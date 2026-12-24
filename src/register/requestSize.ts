/**
 * How large the confirmation request of an update is, estimated before anything is submitted.
 *
 * The synchronizer refuses a request above its `maxRequestSize`, and such an update writes nothing. What an update
 * writes counts, and so does every contract it reads: an event that names thousands of lots carries each one's contract or
 * issuance when it is written, corrected or deleted. One event cannot be divided over updates.
 */

import type { UpdateOperation } from '../types/register';
import { resolveUpdateInputs } from './inputs';
import { createdRecords } from './references';
import type { RegisterIndex } from './registerIndex';

/**
 * Bytes of a request per part of an update, fitted to the view sizes that a Canton 3.4.10 sandbox states when it refuses
 * fifteen updates of 50 to 600 parts, from 0.14 to 2.5 MB: the estimate was within a fifth of each. Those books were
 * small, so what a shard's hashes add is the length of a hash, once as read and once as written.
 */
const BASE = 6_000;
const PER_OPERATION_BYTE = 9;
const PER_CREATED_RECORD = 400;
const PER_INPUT = 700;
const PER_INPUT_BYTE = 1;
const PER_SHARD = 1_200;
const PER_SHARD_HASH = 140;

const sizeOf = (value: unknown): number => Buffer.byteLength(JSON.stringify(value), 'utf8');

/**
 * The estimated size in bytes of an update's confirmation request, good to about a fifth. Compare it with the
 * synchronizer's `maxRequestSize` (`DEFAULT_MAX_REQUEST_SIZE` unless it is configured otherwise) and leave room.
 *
 * An index without record data (`retainPayloads: false`) gives an estimate that is too low.
 */
export function estimateRequestSize(index: RegisterIndex, operations: readonly UpdateOperation[]): number {
  const { inputs } = resolveUpdateInputs(index, operations);
  let size = BASE;
  for (const operation of operations) {
    size += PER_OPERATION_BYTE * sizeOf(operation) + PER_CREATED_RECORD * createdRecords(operation).length;
  }
  const ids = [
    ...inputs.records.map(({ contractId }) => contractId),
    ...inputs.lots,
    ...inputs.nonStock,
    ...inputs.classSplits,
  ];
  for (const contractId of ids) size += PER_INPUT + PER_INPUT_BYTE * sizeOf(index.payloadOf(contractId));
  for (const contractId of inputs.shards) {
    size += PER_SHARD + PER_SHARD_HASH * (index.shardOf(contractId)?.shard.claimed.length ?? 0);
  }
  return Math.ceil(size);
}
