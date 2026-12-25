import { findCreatedEventByTemplateId, type LedgerJsonApiClient } from '@fairmint/canton-node-sdk';
import { OCP_TEMPLATES, type Fairmint } from '@fairmint/open-captable-protocol-daml-js';
import { OcpContractError, OcpErrorCodes } from '../../../errors';
import { submitObservedTransaction, type CommandObservabilityOptions } from '../../../observability';
import type { CreateFactoryResult } from '../../../types/setup';
import { requireSetupParty, validateFactoryId } from './factoryIdentity';

export type { CreateFactoryResult } from '../../../types/setup';

export interface CreateFactoryParams extends CommandObservabilityOptions {
  /** Party that will own the factory; the create is submitted as this party. */
  systemOperator: string;
  /**
   * The factory's `factory_id`: non-empty with no `:`. A cap table's ID is `<factoryId>-<n>-<t>`, `t` the ledger time
   * of its authorization in microseconds, so a factory created again under a used ID issues no cap table ID twice.
   */
  factoryId: string;
  /**
   * Override when your ledger uses a different `OcpFactory` template ID than this SDK's bundled default
   * (`OCP_TEMPLATES.ocpFactory`).
   */
  templateId?: string;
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
  requireSetupParty(params.systemOperator, 'systemOperator');
  validateFactoryId(params.factoryId);

  const templateId = params.templateId ?? OCP_TEMPLATES.ocpFactory;
  const createArguments: Fairmint.OpenCapTable.OcpFactory.OcpFactory = {
    system_operator: params.systemOperator,
    factory_id: params.factoryId,
    next_cap_table_number: '1',
  };

  const response = await submitObservedTransaction(
    client,
    {
      commands: [{ CreateCommand: { templateId, createArguments } }],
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
    factoryId: params.factoryId,
    systemOperator: params.systemOperator,
    updateId: response.transaction.updateId,
  };
}
