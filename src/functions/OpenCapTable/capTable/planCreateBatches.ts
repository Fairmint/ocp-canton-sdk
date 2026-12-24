/**
 * Splits a first load into batches that an OpenCapTable-v34 contract accepts one after the other.
 *
 * @module planCreateBatches
 */

import { stronglyConnectedGroups } from '../../../utils/graph';
import { assertSafeOcfJson } from '../../../utils/ocfJsonValidation';
import { requirePositiveInteger } from '../../../utils/validation';
import { assertExactBatchOperationEnvelope } from './batchEnvelope';
import type { OcfCreatableEntityType, OcfCreateOperation } from './entityTypes';
import { buildOcfCreateDataFromOperation } from './generatedBatchOperations';

const DEFAULT_MAX_OPERATIONS = 500;
const DEFAULT_MAX_BYTES = 4 * 1024 * 1024;
/** The size of the choice argument around the operations. */
const EMPTY_ARGUMENT_BYTES = Buffer.byteLength(JSON.stringify({ creates: [], edits: [], deletes: [] }));

/**
 * The order in which types can be created in separate transactions: the contract checks every reference after each
 * one, so an object comes after all that it may refer to. The contract's own create order only has to hold inside one
 * transaction, and puts documents first.
 */
const CREATE_STAGES: Readonly<Record<OcfCreatableEntityType, number>> = {
  stakeholder: 0,
  stockLegendTemplate: 0,
  vestingTerms: 0,
  // May convert into other classes
  stockClass: 1,
  // Refer to classes, stakeholders or the issuer
  issuerAuthorizedSharesAdjustment: 2,
  stakeholderRelationshipChangeEvent: 2,
  stakeholderStatusChangeEvent: 2,
  stockClassAuthorizedSharesAdjustment: 2,
  stockClassConversionRatioAdjustment: 2,
  stockClassSplit: 2,
  stockPlan: 2,
  valuation: 2,
  // Refer to plans
  stockPlanPoolAdjustment: 3,
  convertibleIssuance: 4,
  equityCompensationIssuance: 4,
  stockIssuance: 4,
  warrantIssuance: 4,
  // Refer to issuances: the security itself, and the balance and resulting securities
  convertibleAcceptance: 5,
  convertibleCancellation: 5,
  convertibleConversion: 5,
  convertibleRetraction: 5,
  convertibleTransfer: 5,
  equityCompensationAcceptance: 5,
  equityCompensationCancellation: 5,
  equityCompensationExercise: 5,
  equityCompensationRelease: 5,
  equityCompensationRepricing: 5,
  equityCompensationRetraction: 5,
  equityCompensationTransfer: 5,
  financing: 5,
  stockAcceptance: 5,
  stockCancellation: 5,
  stockConsolidation: 5,
  stockConversion: 5,
  stockPlanReturnToPool: 5,
  stockReissuance: 5,
  stockRepurchase: 5,
  stockRetraction: 5,
  stockTransfer: 5,
  vestingAcceleration: 5,
  vestingEvent: 5,
  vestingStart: 5,
  warrantAcceptance: 5,
  warrantCancellation: 5,
  warrantExercise: 5,
  warrantRetraction: 5,
  warrantTransfer: 5,
  // May refer to any object, other documents included
  document: 6,
};

export interface PlanCreateBatchesOptions {
  /** The most operations in one batch. Default: 500 */
  maxOperations?: number;
  /** The most bytes of JSON in one batch, as `CapTableBatch.estimatedBytes` counts them. Default: 4 MiB */
  maxBytes?: number;
}

export interface PlannedCreateBatch {
  operations: OcfCreateOperation[];
  /** The size of the batch as sent to the ledger, in bytes of JSON */
  estimatedBytes: number;
}

/** Collect the values of every `converts_to_stock_class_id` in a value, at any depth. */
function conversionTargets(value: unknown): string[] {
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, nested]) =>
    key === 'converts_to_stock_class_id' && typeof nested === 'string' ? [nested] : conversionTargets(nested)
  );
}

/** The IDs of the objects of its own type that an object refers to. References to other types follow from the stages. */
function referencesWithinType(operation: OcfCreateOperation): string[] {
  if (operation.type === 'stockClass') return conversionTargets(operation.data.conversion_rights);
  if (operation.type === 'document') {
    return (operation.data.related_objects ?? [])
      .filter(({ object_type }) => object_type === 'DOCUMENT')
      .map(({ object_id }) => object_id);
  }
  return [];
}

/**
 * Group operations so that each group follows the groups it refers to, and otherwise in the given order. Operations
 * that refer to each other in a cycle form one group.
 */
function groupByReference(operations: readonly OcfCreateOperation[]): OcfCreateOperation[][] {
  const positions = new Map(operations.map(({ type, data }, position) => [`${type}:${data.id}`, position]));
  const targets = new Map(
    operations.map((operation, position) => [
      position,
      referencesWithinType(operation)
        .map((id) => positions.get(`${operation.type}:${id}`))
        .filter((target) => target !== undefined),
    ])
  );
  return stronglyConnectedGroups(targets).map((members) =>
    members.sort((a, b) => a - b).flatMap((member) => operations[member] ?? [])
  );
}

/**
 * Split the creates of a first load into batches, so that each batch refers only to objects in it, in an earlier batch
 * or already on the cap table. Operations of one stage keep their given order.
 *
 * Splitting gives up atomicity: when a later batch fails, the earlier ones stay on the ledger. To resume, read the
 * state again, compute the diff again and plan what is left. Splitting does not raise the size a cap table can reach;
 * see `assessCapTableCapacity`.
 *
 * It is for a first load and plans creates only. Submit an update, whose creates, edits and deletes depend on each
 * other, as one `CapTableBatch`: the contract checks the references of the whole cap table after every batch, so it can
 * refuse a valid update that is split into one batch for each kind, whichever goes first.
 *
 * Classes that convert into each other, and documents that refer to each other, stay in one batch. Such a group, or a
 * single object, that is over a limit on its own gets a batch of its own.
 *
 * @throws OcpValidationError for an operation that cannot be written, before anything is submitted
 *
 * @example
 * ```typescript
 * let capTableContractId = cantonState.capTableContractId;
 * for (const { operations } of planCapTableCreateBatches(creates)) {
 *   // Each batch updates another contract, so this ID is stable for a retry and never repeats.
 *   const commandId = `load-${capTableContractId}`;
 *   const batch = ocp.OpenCapTable.capTable.update({ capTableContractId, actAs, commandId });
 *   operations.forEach((operation) => batch.createOperation(operation));
 *   capTableContractId = (await batch.execute()).updatedCapTableCid;
 * }
 * ```
 */
export function planCapTableCreateBatches(
  operations: readonly OcfCreateOperation[],
  options: PlanCreateBatchesOptions = {}
): PlannedCreateBatch[] {
  const maxOperations = requirePositiveInteger(options.maxOperations ?? DEFAULT_MAX_OPERATIONS, 'maxOperations');
  const maxBytes = requirePositiveInteger(options.maxBytes ?? DEFAULT_MAX_BYTES, 'maxBytes');

  // The list itself first, so that reading an operation twice gives the same one.
  assertSafeOcfJson({ operations }, 'plan', { envelopeDepth: 2 });
  for (const [index, operation] of operations.entries()) {
    assertExactBatchOperationEnvelope(operation, 'create', `operations[${index}]`);
  }
  // Converting also refuses an operation that has no stage.
  const sizes = new Map(
    operations.map((operation) => [
      operation,
      Buffer.byteLength(JSON.stringify(buildOcfCreateDataFromOperation(operation))),
    ])
  );
  const stages: OcfCreateOperation[][] = [];
  for (const operation of operations) (stages[CREATE_STAGES[operation.type]] ??= []).push(operation);

  const batches: PlannedCreateBatch[] = [];
  let current: PlannedCreateBatch | undefined;
  for (const group of stages.flatMap((stage) => groupByReference(stage))) {
    const commas = group.length - 1;
    const groupBytes = group.reduce((sum, operation) => sum + (sizes.get(operation) ?? 0), commas);
    if (
      current !== undefined &&
      current.operations.length + group.length <= maxOperations &&
      current.estimatedBytes + 1 + groupBytes <= maxBytes
    ) {
      current.operations.push(...group);
      current.estimatedBytes += 1 + groupBytes;
    } else {
      current = { operations: [...group], estimatedBytes: EMPTY_ARGUMENT_BYTES + groupBytes };
      batches.push(current);
    }
  }
  return batches;
}
