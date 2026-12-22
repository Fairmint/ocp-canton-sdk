import type { LedgerJsonApiClient } from '@fairmint/canton-node-sdk';
import { OcpErrorCodes, OcpValidationError } from '../../../errors';
import { submitObservedTransaction, type CommandObservabilityOptions } from '../../../observability';
import type { CommandWithDisclosedContracts } from '../../../types/common';
import { buildCapTableCommand } from './buildCapTableCommand';

export interface ArchiveCapTableParams extends CommandObservabilityOptions {
  capTableContractId: string;
  /** Supplies the CapTable's on-ledger templateId; defaults to the SDK's pinned template. */
  capTableContractDetails?: { templateId: string };
  /** Must include the system_operator party */
  actAs: string[];
  readAs?: string[];
}

export interface ArchiveCapTableResult {
  /** Ledger transaction ID */
  updateId: string;
}

/** Build an ArchiveCapTable command for a manual transaction batch; use {@link archiveCapTable} to submit directly. */
export function buildArchiveCapTableCommand(params: ArchiveCapTableParams): CommandWithDisclosedContracts {
  return buildCapTableCommand({
    capTableContractId: params.capTableContractId,
    capTableContractDetails: params.capTableContractDetails,
    choice: 'ArchiveCapTable',
    choiceArgument: {},
  });
}

/**
 * Archive a CapTable and its issuer contract by exercising ArchiveCapTable.
 *
 * The choice is controlled by `context.system_operator` and fails while any entity map is non-empty, so delete all
 * entities through UpdateCapTable first.
 *
 * @throws OcpValidationError if `capTableContractId` or `actAs` is missing or empty
 * @throws the ledger client's error, unchanged, when the ledger rejects the choice
 */
export async function archiveCapTable(
  client: LedgerJsonApiClient,
  params: ArchiveCapTableParams
): Promise<ArchiveCapTableResult> {
  if (!params.capTableContractId) {
    throw new OcpValidationError(
      'archiveCapTable.capTableContractId',
      'capTableContractId is required to archive a cap table.',
      { code: OcpErrorCodes.REQUIRED_FIELD_MISSING, receivedValue: params.capTableContractId }
    );
  }
  if (!Array.isArray(params.actAs) || params.actAs.length === 0) {
    throw new OcpValidationError('archiveCapTable.actAs', 'actAs must include at least the system_operator party.', {
      code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
      receivedValue: params.actAs,
    });
  }

  const { command, disclosedContracts } = buildArchiveCapTableCommand(params);

  const templateId = 'ExerciseCommand' in command ? command.ExerciseCommand.templateId : undefined;
  const result = await submitObservedTransaction(
    client,
    {
      actAs: params.actAs,
      readAs: params.readAs,
      commands: [command],
      disclosedContracts,
    },
    params,
    { operation: 'archiveCapTable', templateId, choice: 'ArchiveCapTable' }
  );

  return { updateId: result.transaction.updateId };
}
