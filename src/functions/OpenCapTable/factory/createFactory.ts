import type { LedgerJsonApiClient } from '@fairmint/canton-node-sdk';
import { findCreatedEventByTemplateId } from '@fairmint/canton-node-sdk';
import { OCP_TEMPLATES, type Fairmint } from '@fairmint/open-captable-protocol-daml-js';
import { OcpContractError, OcpErrorCodes } from '../../../errors';
import { submitObservedTransaction, type CommandObservabilityOptions } from '../../../observability';

export interface CreateFactoryParams extends CommandObservabilityOptions {
  /** Party that will own the factory; the create is submitted as this party. */
  systemOperator: string;
  /** Overrides the bundled `OcpFactory` template id (`OCP_TEMPLATES.ocpFactory`). */
  templateId?: string;
}

export interface CreateFactoryResult {
  contractId: string;
  templateId: string;
  updateId: string;
}

/**
 * Deploy a new OCP Factory contract.
 *
 * Only needed on networks without a bundled factory: mainnet and devnet already have one. Pass the result as
 * `factory` to `new OcpClient({ ledger, factory: result })`.
 */
export async function createFactory(
  client: LedgerJsonApiClient,
  params: CreateFactoryParams
): Promise<CreateFactoryResult> {
  const templateId = params.templateId ?? OCP_TEMPLATES.ocpFactory;
  const createArguments: Fairmint.OpenCapTable.OcpFactory.OcpFactory = {
    system_operator: params.systemOperator,
  };

  const response = await submitObservedTransaction(
    client,
    {
      commands: [
        {
          CreateCommand: {
            templateId,
            createArguments,
          },
        },
      ],
      actAs: [params.systemOperator],
    },
    params,
    { operation: 'createFactory', templateId, choice: 'Create' }
  );

  const created = findCreatedEventByTemplateId(response, templateId);
  if (!created) {
    throw new OcpContractError('Expected CreatedEvent not found for OcpFactory', {
      templateId,
      code: OcpErrorCodes.RESULT_NOT_FOUND,
    });
  }

  return {
    contractId: created.contractId,
    templateId: created.templateId,
    updateId: response.transaction.updateId,
  };
}
