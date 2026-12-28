/**
 * Fluent builder for `CapTable_Update`: one transaction of creates, edits and deletes in the order given, submitted by
 * the transfer agent, alone or as one update of an open batch (`batchId`).
 *
 * It only builds the command. The caller submits it, lets one writer at a time work on a book, and brings its key index
 * current with the transaction (`RegisterIndex.applyTransaction`) before it builds the next one.
 */

import { OCP_TEMPLATES, type Fairmint } from '@fairmint/open-captable-protocol-daml-js';
import { OcpErrorCodes, OcpValidationError } from '../../../errors';
import { findOrphanedReferences } from '../../../register/deletedReferences';
import { describeMissingInput, resolveUpdateInputs } from '../../../register/inputs';
import type { RegisterIndex } from '../../../register/registerIndex';
import type { SubmitAndWaitForTransactionResponse } from '../../../types/common';
import type { OcfStockIssuance } from '../../../types/native';
import type {
  BookInputs,
  BookWriteResult,
  CapTableCommand,
  CapTableOperationMeta,
  LotCorrection,
  StockEventWithOutputs,
  UpdateOperation,
} from '../../../types/register';
import { requireExerciseResult } from '../shared/exerciseResult';
import {
  anchorCommand,
  assertExactEnvelope,
  describeOperationAt,
  requireText,
  type CapTableAnchorRef,
  type EnvelopeFields,
} from './anchorCommand';
import { bookInputsToDaml, updateOperationToDaml } from './choiceArguments';
import type {
  OcfCreatableEntityType,
  OcfDataTypeFor,
  OcfDeletableEntityType,
  OcfEditableEntityType,
} from './entityTypes';
import { decodeUpdateResult } from './results';

const UPDATE_CHOICE = 'CapTable_Update';

/** Correlated entity-kind, native-data and output tuples `CapTableUpdate.create` takes. */
export type CreateRecordArguments = {
  [EntityType in OcfCreatableEntityType]: EntityType extends StockEventWithOutputs
    ? readonly [type: EntityType, data: OcfDataTypeFor<EntityType>, outputs?: readonly OcfStockIssuance[]]
    : readonly [type: EntityType, data: OcfDataTypeFor<EntityType>];
}[OcfCreatableEntityType];

/** Correlated entity-kind and native-data tuples `CapTableUpdate.edit` takes. */
export type EditRecordArguments = {
  [EntityType in OcfEditableEntityType]: readonly [type: EntityType, data: OcfDataTypeFor<EntityType>];
}[OcfEditableEntityType];

/** Parameters of a `CapTable_Update`. */
export interface CapTableUpdateParams extends CapTableAnchorRef {
  /** The transfer agent: the only controller of the anchor's writes */
  transferAgent: string;
  /** The open batch the update belongs to; omit outside a batch */
  batchId?: string | null;
  /** The existing contracts the update reads or changes; resolved from `index` when omitted */
  inputs?: BookInputs;
  /**
   * The book's key index, current at the update's submission. When `inputs` are omitted, `build()` resolves them from it
   * (`register.resolveUpdateInputs`), refusing an operation on something the book does not hold and a delete of
   * something its other records name
   */
  index?: RegisterIndex;
}

/** What `buildUpdateCommand` needs: the anchor, the transfer agent, and the inputs or an index to resolve them from. */
export type BuildUpdateCommandParams = CapTableUpdateParams;

const UPDATE_ENVELOPES: Readonly<Record<UpdateOperation['kind'], EnvelopeFields>> = {
  create: { required: ['kind', 'type', 'data'], optional: ['outputs'] },
  edit: { required: ['kind', 'type', 'data'], optional: [] },
  delete: { required: ['kind', 'type', 'objectId'], optional: [] },
  correctLot: { required: ['kind', 'lot'], optional: [] },
  vestingSnapshot: { required: ['kind', 'securityId', 'asOf', 'vested'], optional: [] },
  splitShard: { required: ['kind', 'prefix'], optional: [] },
};

function stringField(value: unknown, field: string): string | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const fieldValue: unknown = (value as Record<string, unknown>)[field];
  return typeof fieldValue === 'string' ? fieldValue : undefined;
}

function metaOf(index: number, operation: UpdateOperation): CapTableOperationMeta {
  const { kind } = operation;
  switch (operation.kind) {
    case 'create':
    case 'edit': {
      const id = stringField(operation.data, 'id');
      const securityId = stringField(operation.data, 'security_id');
      return {
        index,
        kind,
        entityType: operation.type,
        ...(id !== undefined ? { id } : {}),
        ...(securityId !== undefined ? { securityId } : {}),
      };
    }
    case 'delete':
      return { index, kind, entityType: operation.type, id: operation.objectId };
    case 'correctLot':
      return { index, kind, securityId: operation.lot.security_id };
    case 'vestingSnapshot':
      return { index, kind, securityId: operation.securityId };
    case 'splitShard':
      return { index, kind, id: operation.prefix };
  }
}

/**
 * Fluent `CapTable_Update` builder, build-only (see the module notes).
 * Each operation is converted when it is added, so a malformed record fails at its call; `build()` resolves the inputs
 * from the key index when the parameters give an index and no inputs. An update has no limit on its operations but the
 * synchronizer's request size.
 *
 * @example
 * ```typescript
 * const { command, disclosedContracts, actAs } = new CapTableUpdate({ capTableContractId, transferAgent, index })
 *   .create('stakeholder', stakeholder)
 *   .create('stockIssuance', issuance)
 *   .create('stockTransfer', transfer, [toBuyer, balance])
 *   .build();
 * ```
 */
export class CapTableUpdate {
  private readonly params: CapTableUpdateParams;
  private encoded: Fairmint.OpenCapTable.Update.UpdateOperation[] = [];
  private operations: UpdateOperation[] = [];
  private metas: CapTableOperationMeta[] = [];

  constructor(params: CapTableUpdateParams) {
    this.params = params;
  }

  /**
   * Write an OCF record: any kind but the issuer and the hold pair. A stock event ends the lots it is on and takes the
   * issuances it writes as `outputs`: its resulting ones in its order, then, when shares remain, its balance.
   */
  create(...args: CreateRecordArguments): this {
    const [type, data, outputs] = args;
    // The tuple is correlated by construction; the union of tuples cannot be re-correlated by type.
    return this.add({ kind: 'create', type, data, ...(outputs !== undefined ? { outputs } : {}) } as UpdateOperation);
  }

  /** Record the TA's vested quantity of a security on vesting terms as of a date. */
  vestingSnapshot(snapshot: { securityId: string; asOf: string; vested: string }): this {
    return this.add({ kind: 'vestingSnapshot', ...snapshot });
  }

  /** Split an ID shard by its next bit. */
  splitShard(prefix: string): this {
    return this.add({ kind: 'splitShard', prefix });
  }

  /** Replace a record with new data under the same type and OCF ID. */
  edit(...args: EditRecordArguments): this {
    const [type, data] = args;
    return this.add({ kind: 'edit', type, data } as UpdateOperation);
  }

  /** Delete a record and release its IDs. Deleting a stock event reopens the lots it ended. */
  delete(type: OcfDeletableEntityType, objectId: string): this {
    return this.add({ kind: 'delete', type, objectId });
  }

  /** State a lot's vesting and last event date, brought up to its class's splits (`register.withLotCorrections`). */
  correctLot(lot: LotCorrection): this {
    return this.add({ kind: 'correctLot', lot });
  }

  /** Add a pre-built operation, checked exactly (its kind's fields, nothing else) for untyped callers. */
  operation(operation: UpdateOperation): this {
    const path = `operations[${this.encoded.length}]`;
    const kind = stringField(operation, 'kind');
    const envelope =
      kind !== undefined && Object.prototype.hasOwnProperty.call(UPDATE_ENVELOPES, kind)
        ? UPDATE_ENVELOPES[kind as UpdateOperation['kind']]
        : undefined;
    if (envelope === undefined) {
      throw new OcpValidationError(`${path}.kind`, 'Unknown CapTable_Update operation kind', {
        code: OcpErrorCodes.UNKNOWN_ENUM_VALUE,
        expectedType: Object.keys(UPDATE_ENVELOPES).join(' | '),
        receivedValue: kind,
      });
    }
    assertExactEnvelope(operation, kind ?? 'update', envelope, path);
    return this.add(operation);
  }

  /** The number of queued operations. */
  get size(): number {
    return this.encoded.length;
  }

  /** Whether no operation is queued. */
  get isEmpty(): boolean {
    return this.size === 0;
  }

  /**
   * Build the `CapTable_Update` command without submitting it: submit it as `actAs` (the transfer agent).
   *
   * @throws OcpValidationError for an update without operations, as the ledger refuses it, for a payload that is not
   * JSON-safe, when neither inputs nor an index are given, for an operation on something the book does not hold, and for
   * a delete of a record that others still name, both when the inputs come from the index
   */
  build(): CapTableCommand {
    if (this.encoded.length === 0) {
      throw new OcpValidationError('operations', 'CapTable_Update needs at least one operation', {
        code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
      });
    }
    const { batchId } = this.params;
    const choiceArgument: Fairmint.OpenCapTable.CapTable.CapTable_Update = {
      batch_id: batchId === undefined || batchId === null ? null : requireText(batchId, 'batchId'),
      inputs: bookInputsToDaml(this.inputs()),
      operations: [...this.encoded],
    };
    return anchorCommand(
      this.params,
      UPDATE_CHOICE,
      choiceArgument,
      requireText(this.params.transferAgent, 'transferAgent'),
      describeOperationAt(this.metas)
    );
  }

  /** Per-operation metadata (kind, entity kind, IDs), for debugging and error reports. */
  getDetailedSummary(): CapTableOperationMeta[] {
    return this.metas.map((meta) => ({ ...meta }));
  }

  /** Remove every queued operation so the builder can be reused. */
  clear(): this {
    this.encoded = [];
    this.operations = [];
    this.metas = [];
    return this;
  }

  private add(operation: UpdateOperation): this {
    const index = this.encoded.length;
    this.encoded.push(updateOperationToDaml(operation, `operations[${index}]`));
    this.operations.push(operation);
    this.metas.push(metaOf(index, operation));
    return this;
  }

  private inputs(): BookInputs {
    const { inputs, index } = this.params;
    if (inputs !== undefined) return inputs;
    if (index === undefined) {
      throw new OcpValidationError('inputs', 'Give the update its inputs, or a key index to resolve them from', {
        code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
      });
    }
    const { inputs: resolved, missing } = resolveUpdateInputs(index, this.operations);
    if (missing.length > 0) {
      throw new OcpValidationError(
        'operations',
        `The update needs what neither the book nor the update holds: ${missing.map(describeMissingInput).join('; ')}`,
        {
          code: OcpErrorCodes.CONTRACT_NOT_FOUND,
          classification: 'register_inputs_missing',
          receivedValue: missing,
        }
      );
    }
    const orphaned = findOrphanedReferences(index, this.operations);
    if (orphaned.length > 0) {
      const names = orphaned
        .slice(0, 5)
        .map(({ from, to }) => `${from.entityType} ${from.objectId} names ${to.entityType} ${to.objectId}`);
      throw new OcpValidationError(
        'operations',
        `The update deletes what other records still name: ${names.join('; ')}${orphaned.length > 5 ? ` (and ${orphaned.length - 5} more)` : ''}`,
        { code: OcpErrorCodes.INVALID_FORMAT, classification: 'referenced_record_deleted', receivedValue: orphaned }
      );
    }
    return resolved;
  }
}

/**
 * Build a `CapTable_Update` command from a list of operations, without the fluent builder.
 *
 * @throws OcpValidationError as `CapTableUpdate` does
 */
export function buildUpdateCommand(
  params: BuildUpdateCommandParams,
  operations: readonly UpdateOperation[]
): CapTableCommand {
  const update = new CapTableUpdate(params);
  for (const operation of operations) update.operation(operation);
  return update.build();
}

/**
 * Read what `CapTable_Update` created from the submission's ledger-effects transaction.
 *
 * @throws OcpContractError (`RESULT_NOT_FOUND`) when the transaction carries no `CapTable_Update` result
 * @throws OcpParseError when the result does not decode
 */
export function readUpdateResult(
  response: SubmitAndWaitForTransactionResponse,
  options: { capTableContractId?: string } = {}
): BookWriteResult {
  return decodeUpdateResult(
    requireExerciseResult(response, {
      templateId: OCP_TEMPLATES.capTable,
      choice: UPDATE_CHOICE,
      ...(options.capTableContractId !== undefined ? { contractId: options.capTableContractId } : {}),
    }),
    `${UPDATE_CHOICE}.exerciseResult`
  );
}
