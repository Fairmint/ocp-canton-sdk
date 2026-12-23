/**
 * Fluent builder for `CapTable_Update`: one transaction of creates, edits and deletes in the order given, submitted by
 * the transfer agent, alone or as one update of an open batch (`batchId`).
 *
 * It only builds the command. The caller submits it, lets one writer at a time work on a book, and brings its key index
 * current with the transaction (`RegisterIndex.applyTransaction`) before it builds the next one.
 */

import { OCP_TEMPLATES, type Fairmint } from '@fairmint/open-captable-protocol-daml-js';
import { OcpErrorCodes, OcpValidationError } from '../../../errors';
import { assertCorrections } from '../../../register/corrections';
import { describeMissingInput, resolveUpdateInputs } from '../../../register/inputs';
import type { RegisterIndex } from '../../../register/registerIndex';
import { assertSettled } from '../../../register/unsettled';
import type { SubmitAndWaitForTransactionResponse } from '../../../types/common';
import type {
  BookInputs,
  BookWriteResult,
  CapTableCommand,
  CapTableOperationMeta,
  CreateRecordEntityType,
  CreateStockCancellationOperation,
  CreateStockConsolidationOperation,
  CreateStockConversionOperation,
  CreateStockReissuanceOperation,
  CreateStockRepurchaseOperation,
  CreateStockTransferOperation,
  StateRestatement,
  UpdateOperation,
  ValuationUnits,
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
import type { OcfDataTypeFor, OcfDeletableEntityType, OcfEditableEntityType, OcfEntityType } from './entityTypes';
import { decodeUpdateResult } from './results';

const UPDATE_CHOICE = 'CapTable_Update';

/** Correlated entity-kind and native-data tuples `CapTableUpdate.create` takes. */
export type CreateRecordArguments = {
  [EntityType in CreateRecordEntityType]: readonly [type: EntityType, data: OcfDataTypeFor<EntityType>];
}[CreateRecordEntityType];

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
   * (`register.resolveUpdateInputs`), refusing an operation on something the book does not hold. It also refuses
   * corrections that do not hold together (`register.findCorrectionProblems`), and to unfreeze a class while its split
   * has left anything unsettled (`register.findUnsettled`). Without an index both are for the caller to see.
   */
  index?: RegisterIndex;
}

/** What `buildUpdateCommand` needs: the anchor, the transfer agent, and the inputs or an index to resolve them from. */
export type BuildUpdateCommandParams = CapTableUpdateParams;

const UPDATE_ENVELOPES: Readonly<Record<UpdateOperation['kind'], EnvelopeFields>> = {
  record: { required: ['kind', 'type', 'data'], optional: [] },
  stockTransfer: { required: ['kind', 'transfer', 'resulting'], optional: ['balance'] },
  stockCancellation: { required: ['kind', 'cancellation'], optional: ['balance'] },
  stockRepurchase: { required: ['kind', 'repurchase'], optional: ['balance'] },
  stockConversion: { required: ['kind', 'conversion', 'resulting'], optional: ['balance'] },
  stockReissuance: { required: ['kind', 'reissuance', 'resulting'], optional: [] },
  stockConsolidation: { required: ['kind', 'consolidation', 'resultingIssuance'], optional: [] },
  vestingSnapshot: { required: ['kind', 'securityId', 'asOf', 'vested'], optional: [] },
  preSplitShard: { required: ['kind', 'prefix'], optional: [] },
  edit: { required: ['kind', 'type', 'data'], optional: [] },
  delete: { required: ['kind', 'type', 'objectId'], optional: [] },
  setState: { required: ['kind', 'state'], optional: [] },
  endState: { required: ['kind', 'securityId'], optional: [] },
  splitUnitsIssuance: { required: ['kind', 'splitId', 'issuanceId', 'mode'], optional: ['writtenBy'] },
  splitUnitsEvent: {
    required: ['kind', 'splitId', 'event', 'originIssuanceIds', 'originOffsets', 'outputIssuanceIds'],
    optional: [],
  },
  splitUnitsHold: { required: ['kind', 'splitId', 'holdId', 'originIssuanceId', 'originOffset'], optional: [] },
  splitUnitsState: { required: ['kind', 'splitId', 'securityId', 'offset'], optional: [] },
  freezeClass: { required: ['kind', 'stockClassId'], optional: [] },
  unfreezeClass: { required: ['kind', 'stockClassId'], optional: ['valuations'] },
  withdrawSplit: { required: ['kind', 'stockClassId'], optional: [] },
};

function stringField(value: unknown, field: string): string | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const fieldValue: unknown = (value as Record<string, unknown>)[field];
  return typeof fieldValue === 'string' ? fieldValue : undefined;
}

function metaOf(index: number, operation: UpdateOperation): CapTableOperationMeta {
  const meta = (entityType: OcfEntityType | undefined, data: unknown, securityId?: string): CapTableOperationMeta => {
    const id = stringField(data, 'id');
    const security = securityId ?? stringField(data, 'security_id');
    return {
      index,
      kind: operation.kind,
      ...(entityType !== undefined ? { entityType } : {}),
      ...(id !== undefined ? { id } : {}),
      ...(security !== undefined ? { securityId: security } : {}),
    };
  };
  switch (operation.kind) {
    case 'record':
    case 'edit':
      return meta(operation.type, operation.data);
    case 'stockTransfer':
      return meta('stockTransfer', operation.transfer);
    case 'stockCancellation':
      return meta('stockCancellation', operation.cancellation);
    case 'stockRepurchase':
      return meta('stockRepurchase', operation.repurchase);
    case 'stockConversion':
      return meta('stockConversion', operation.conversion);
    case 'stockReissuance':
      return meta('stockReissuance', operation.reissuance);
    case 'stockConsolidation':
      return meta(
        'stockConsolidation',
        operation.consolidation,
        stringField(operation.resultingIssuance, 'security_id')
      );
    case 'preSplitShard':
      return { index, kind: operation.kind, id: operation.prefix };
    case 'delete':
      return { index, kind: operation.kind, entityType: operation.type, id: operation.objectId };
    case 'setState':
      return { index, kind: operation.kind, securityId: operation.state.security_id };
    case 'vestingSnapshot':
    case 'endState':
    case 'splitUnitsState':
      return { index, kind: operation.kind, securityId: operation.securityId };
    case 'splitUnitsIssuance':
      return { index, kind: operation.kind, id: operation.issuanceId };
    case 'splitUnitsEvent':
      return { index, kind: operation.kind, id: operation.event.objectId };
    case 'splitUnitsHold':
      return { index, kind: operation.kind, id: operation.holdId };
    case 'freezeClass':
    case 'unfreezeClass':
    case 'withdrawSplit':
      return { index, kind: operation.kind, id: operation.stockClassId };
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
 *   .stockTransfer({ transfer, resulting: [toBuyer], balance })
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

  /** Add an OCF record (`ApplyRecord`): any kind but the issuer, the hold pair and the bundled stock events. */
  create(...args: CreateRecordArguments): this {
    const [type, data] = args;
    // The tuple is correlated by construction; the union of tuples cannot be re-correlated by type.
    return this.add({ kind: 'record', type, data } as UpdateOperation);
  }

  /** Add a stock transfer with its resulting issuances and, when shares remain, its balance. */
  stockTransfer(operation: Omit<CreateStockTransferOperation, 'kind'>): this {
    return this.add({ ...operation, kind: 'stockTransfer' });
  }

  /** Add a stock cancellation with, when shares remain, its balance. */
  stockCancellation(operation: Omit<CreateStockCancellationOperation, 'kind'>): this {
    return this.add({ ...operation, kind: 'stockCancellation' });
  }

  /** Add a stock repurchase with, when shares remain, its balance. */
  stockRepurchase(operation: Omit<CreateStockRepurchaseOperation, 'kind'>): this {
    return this.add({ ...operation, kind: 'stockRepurchase' });
  }

  /** Add a stock conversion with its resulting issuances and, when shares remain, its balance. */
  stockConversion(operation: Omit<CreateStockConversionOperation, 'kind'>): this {
    return this.add({ ...operation, kind: 'stockConversion' });
  }

  /** Add a stock reissuance with its resulting issuances. */
  stockReissuance(operation: Omit<CreateStockReissuanceOperation, 'kind'>): this {
    return this.add({ ...operation, kind: 'stockReissuance' });
  }

  /** Add a stock consolidation with its resulting issuance. */
  stockConsolidation(operation: Omit<CreateStockConsolidationOperation, 'kind'>): this {
    return this.add({ ...operation, kind: 'stockConsolidation' });
  }

  /** Record the TA's vested quantity of a security on vesting terms as of a date. */
  vestingSnapshot(snapshot: { securityId: string; asOf: string; vested: string }): this {
    return this.add({ kind: 'vestingSnapshot', ...snapshot });
  }

  /** Split an ID shard by its next bit. */
  preSplitShard(prefix: string): this {
    return this.add({ kind: 'preSplitShard', prefix });
  }

  /** Replace a record with new data under the same type and OCF ID (`RestateEdit`). */
  edit(...args: EditRecordArguments): this {
    const [type, data] = args;
    return this.add({ kind: 'edit', type, data } as UpdateOperation);
  }

  /** Delete a record and release its ID (`RestateDelete`). */
  delete(type: OcfDeletableEntityType, objectId: string): this {
    return this.add({ kind: 'delete', type, objectId });
  }

  /** Replace a security's state with its successor, or recreate the state of one whose consuming record goes. */
  setState(state: StateRestatement): this {
    return this.add({ kind: 'setState', state });
  }

  /** End a security's state, with the deletion of its origin issuance in this update. */
  endState(securityId: string): this {
    return this.add({ kind: 'endState', securityId });
  }

  /** Freeze a stock class ahead of recording a split on it. */
  freezeClass(stockClassId: string): this {
    return this.add({ kind: 'freezeClass', stockClassId });
  }

  /** Unfreeze a stock class once every record its split left in pre-split units is settled. */
  unfreezeClass(stockClassId: string, valuations: ValuationUnits[] = []): this {
    return this.add({ kind: 'unfreezeClass', stockClassId, valuations });
  }

  /** Withdraw the split whose window is open on a stock class while nothing was settled for it. */
  withdrawSplit(stockClassId: string): this {
    return this.add({ kind: 'withdrawSplit', stockClassId });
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
   * JSON-safe, when neither inputs nor an index are given, as `register.resolveUpdateInputs` refuses an operation on
   * something the book does not hold, for corrections that do not hold together, and for a class unfrozen before its
   * split is settled
   */
  build(): CapTableCommand {
    if (this.encoded.length === 0) {
      throw new OcpValidationError('operations', 'CapTable_Update needs at least one operation', {
        code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
      });
    }
    const { batchId, index } = this.params;
    if (index !== undefined) {
      assertCorrections(index, this.operations);
      assertSettled(index, this.operations);
    }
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
