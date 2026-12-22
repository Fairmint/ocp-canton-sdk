import type { Command, DisclosedContract, LedgerJsonApiClient } from '@fairmint/canton-node-sdk';
// Re-exported so consumers do not need deep imports into canton-node-sdk.

export type { Command, DisclosedContract };

export type { ClientConfig, LedgerJsonApiClient, ValidatorApiClient } from '@fairmint/canton-node-sdk';

/**
 * The response of `LedgerJsonApiClient.submitAndWaitForTransaction`. Derived from the client's signature because
 * canton-node-sdk exports this type by name only from 0.0.266, and this SDK accepts canton-node-sdk from 0.0.223.
 */
export type SubmitAndWaitForTransactionResponse = Awaited<
  ReturnType<LedgerJsonApiClient['submitAndWaitForTransaction']>
>;

/** A ledger command together with the contracts disclosed for its execution. */
export interface CommandWithDisclosedContracts {
  command: Command;
  disclosedContracts: DisclosedContract[];
}

/**
 * Canton read scope for ledger reads.
 *
 * Pass `readAs` when the authenticated party differs from the party that can see the contract, for example a portal
 * client reading issuer-scoped contracts.
 */
export interface ReadScopeParams {
  readAs?: string[];
}

/** Parameters for reading an entity by its contract ID. */
export interface GetByContractIdParams extends ReadScopeParams {
  contractId: string;
}

/**
 * Result of reading a single OCF entity.
 *
 * @typeParam T - The OCF entity type (e.g., `OcfIssuerOutput`)
 *
 * @example
 * ```typescript
 * const { data: issuer, contractId } = await ocp.OpenCapTable.issuer.get({ contractId: '00abc123...' });
 * console.log(issuer.legal_name);
 * ```
 */
export interface ContractResult<T> {
  /** The OCF entity data with `object_type` discriminant */
  readonly data: T;
  readonly contractId: string;
}

/** Add a readonly `object_type` discriminant to an OCF type. */
export type WithObjectType<T, OT extends string> = T & { readonly object_type: OT };
