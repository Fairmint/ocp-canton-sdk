import { Canton, TransactionBatch, type LedgerJsonApiClient, type ValidatorApiClient } from '@fairmint/canton-node-sdk';
import {
  loadEnvironmentConfigFromEnv,
  resolveEnvironmentConfig,
  toCantonNetwork,
  toResolvedCantonConfig,
  type EnvironmentConfig,
  type EnvironmentConfigInput,
  type OcpEnvironment,
} from './environment';
import { OcpErrorCodes, OcpValidationError } from './errors';
import {
  archiveCapTable,
  type ArchiveCapTableParams,
  type ArchiveCapTableResult,
} from './functions/OpenCapTable/capTable/archiveCapTable';
import { CapTableBatch, type CapTableBatchParams } from './functions/OpenCapTable/capTable/CapTableBatch';
import { getEntityAsOcf } from './functions/OpenCapTable/capTable/damlToOcf';
import {
  mapOcfObjectTypeToEntityType,
  type OcfDataTypeFor,
  type OcfEntityType,
  type OcfReadableDataForObjectType,
  type OcfReadableObjectType,
} from './functions/OpenCapTable/capTable/entityTypes';
import {
  classifyIssuerCapTables,
  getCapTableState,
  type CapTableState,
  type IssuerCapTableClassification,
} from './functions/OpenCapTable/capTable/getCapTableState';
import { buildCreateIssuerCommand } from './functions/OpenCapTable/issuer/api';
import type { CreateIssuerParams } from './functions/OpenCapTable/issuer/types';
import { authorizeIssuer } from './functions/OpenCapTable/issuerAuthorization/authorizeIssuer';
import type {
  AuthorizeIssuerParams,
  AuthorizeIssuerResult,
  WithdrawAuthorizationParams,
  WithdrawAuthorizationResult,
} from './functions/OpenCapTable/issuerAuthorization/types';
import { withdrawAuthorization } from './functions/OpenCapTable/issuerAuthorization/withdrawAuthorization';
import { mergeCommandContext, type CommandObservabilityOptions, type OcpObservabilityOptions } from './observability';
import type { CommandWithDisclosedContracts, ContractResult, GetByContractIdParams } from './types/common';
import type {
  OcfConvertibleAcceptanceOutput,
  OcfConvertibleCancellationOutput,
  OcfConvertibleConversionOutput,
  OcfConvertibleIssuanceOutput,
  OcfConvertibleRetractionOutput,
  OcfConvertibleTransferOutput,
  OcfDocumentOutput,
  OcfEquityCompensationAcceptanceOutput,
  OcfEquityCompensationCancellationOutput,
  OcfEquityCompensationExerciseOutput,
  OcfEquityCompensationIssuanceOutput,
  OcfEquityCompensationReleaseOutput,
  OcfEquityCompensationRepricingOutput,
  OcfEquityCompensationRetractionOutput,
  OcfEquityCompensationTransferOutput,
  OcfFinancingOutput,
  OcfIssuerAuthorizedSharesAdjustmentOutput,
  OcfIssuerOutput,
  OcfStakeholderOutput,
  OcfStakeholderRelationshipChangeEventOutput,
  OcfStakeholderStatusChangeEventOutput,
  OcfStockAcceptanceOutput,
  OcfStockCancellationOutput,
  OcfStockClassAuthorizedSharesAdjustmentOutput,
  OcfStockClassConversionRatioAdjustmentOutput,
  OcfStockClassOutput,
  OcfStockClassSplitOutput,
  OcfStockConsolidationOutput,
  OcfStockConversionOutput,
  OcfStockIssuanceOutput,
  OcfStockLegendTemplateOutput,
  OcfStockPlanOutput,
  OcfStockPlanPoolAdjustmentOutput,
  OcfStockPlanReturnToPoolOutput,
  OcfStockReissuanceOutput,
  OcfStockRepurchaseOutput,
  OcfStockRetractionOutput,
  OcfStockTransferOutput,
  OcfValuationOutput,
  OcfVestingAccelerationOutput,
  OcfVestingEventOutput,
  OcfVestingStartOutput,
  OcfVestingTermsOutput,
  OcfWarrantAcceptanceOutput,
  OcfWarrantCancellationOutput,
  OcfWarrantExerciseOutput,
  OcfWarrantIssuanceOutput,
  OcfWarrantRetractionOutput,
  OcfWarrantTransferOutput,
} from './types/output';

type WithClientObservability<T extends CommandObservabilityOptions> = Omit<T, keyof OcpObservabilityOptions> &
  OcpObservabilityOptions;

/**
 * Adapt an underlying read result to {@link ContractResult}, rejecting missing data.
 *
 * @internal
 */
function toContractResult<T>(data: T, contractId: string): ContractResult<T> {
  if (data == null) {
    throw new OcpValidationError(
      'toContractResult.data',
      `Expected entity data but received ${data === null ? 'null' : 'undefined'} (contractId: ${contractId})`,
      { code: OcpErrorCodes.REQUIRED_FIELD_MISSING, receivedValue: data }
    );
  }
  return { data, contractId };
}

function makeGenericEntityReader<T extends OcfEntityType>(
  client: LedgerJsonApiClient,
  entityType: T
): EntityReader<OcfDataTypeFor<T>> {
  return {
    get: async ({ contractId, ...options }) => {
      const r = await getEntityAsOcf(client, entityType, contractId, options);
      return toContractResult(r.data, r.contractId);
    },
  };
}

type OpenCapTableObjectReaderMap = {
  [ObjectType in OcfReadableObjectType]: EntityReader<OcfReadableDataForObjectType<ObjectType>>;
};

function selectObjectTypeReader<T extends OcfReadableObjectType>(
  readers: OpenCapTableObjectReaderMap,
  objectType: T
): OpenCapTableObjectReaderMap[T] {
  const runtimeObjectType: unknown = objectType;
  if (typeof runtimeObjectType !== 'string' || mapOcfObjectTypeToEntityType(runtimeObjectType) === null) {
    const detail = typeof runtimeObjectType === 'string' ? `: ${runtimeObjectType}` : '';
    throw new OcpValidationError('objectType', `Unsupported OCF object_type${detail}`, {
      code: OcpErrorCodes.UNKNOWN_ENUM_VALUE,
      receivedValue: objectType,
    });
  }

  return readers[runtimeObjectType as T];
}

/**
 * Context for OCP operations that can be cached and reused.
 *
 * @example
 * ```typescript
 * ocp.context.setIssuerParty(issuerPartyId);
 * ocp.context.setCapTableContractId(capTableContractId);
 *
 * const batch = ocp.OpenCapTable.capTable.update({
 *   capTableContractId: ocp.context.requireCapTableContractId(),
 *   actAs: [ocp.context.requireIssuerParty()],
 * });
 * ```
 */
export interface OcpContext {
  /** The cached issuer party ID */
  issuerParty: string | null;
  /** The cached cap table contract ID */
  capTableContractId: string | null;
}

/** Sets, reads, and clears the cached {@link OcpContext} values. */
export class OcpContextManager implements OcpContext {
  private _issuerParty: string | null = null;
  private _capTableContractId: string | null = null;

  get issuerParty(): string | null {
    return this._issuerParty;
  }

  get capTableContractId(): string | null {
    return this._capTableContractId;
  }

  /** Cache the issuer party ID. */
  setIssuerParty(partyId: string): void {
    this._issuerParty = partyId;
  }

  /** Cache the cap table contract ID. */
  setCapTableContractId(contractId: string): void {
    this._capTableContractId = contractId;
  }

  /** Set several context values at once; omitted or `undefined` values are left unchanged. */
  setAll(context: Partial<OcpContext>): void {
    if (context.issuerParty !== undefined) {
      this._issuerParty = context.issuerParty;
    }
    if (context.capTableContractId !== undefined) {
      this._capTableContractId = context.capTableContractId;
    }
  }

  /**
   * Get the cached issuer party ID.
   * @throws OcpValidationError if it has not been set
   */
  requireIssuerParty(): string {
    if (!this._issuerParty) {
      throw new OcpValidationError(
        'context.issuerParty',
        'Issuer party not set. Call context.setIssuerParty() first.',
        { code: OcpErrorCodes.REQUIRED_FIELD_MISSING }
      );
    }
    return this._issuerParty;
  }

  /**
   * Get the cached cap table contract ID.
   * @throws OcpValidationError if it has not been set
   */
  requireCapTableContractId(): string {
    if (!this._capTableContractId) {
      throw new OcpValidationError(
        'context.capTableContractId',
        'Cap table contract ID not set. Call context.setCapTableContractId() first.',
        { code: OcpErrorCodes.REQUIRED_FIELD_MISSING }
      );
    }
    return this._capTableContractId;
  }

  /** Clear all cached context values */
  clear(): void {
    this._issuerParty = null;
    this._capTableContractId = null;
  }

  /** Whether the cap table contract ID, required by batch operations, is set. */
  isReadyForBatchOperations(): boolean {
    return this._capTableContractId !== null;
  }
}

/**
 * High-level client for Open Cap Table Protocol (OCP) contracts on Canton.
 *
 * Cap table reads and writes live under {@link OcpClient.OpenCapTable}. Use {@link OcpClient.context} to cache the
 * issuer party and cap table contract ID across calls.
 *
 * @example Wire client, read issuer, batch cap table update
 * ```typescript
 * import { OcpClient } from '@open-captable-protocol/canton';
 * import { Canton } from '@fairmint/canton-node-sdk';
 *
 * const canton = new Canton({ network: 'localnet' });
 * const ocp = new OcpClient({
 *   ledger: canton.ledger,
 *   validator: canton.validator,
 * });
 *
 * // Reads return ContractResult<T>: { data, contractId }
 * const { data: issuer } = await ocp.OpenCapTable.issuer.get({
 *   contractId: '00abc123',
 * });
 * console.log(issuer.object_type); // 'ISSUER'
 *
 * const batch = ocp.OpenCapTable.capTable.update({
 *   capTableContractId: 'REPLACE_WITH_CAP_TABLE_CONTRACT_ID',
 *   actAs: ['issuer::namespace'],
 * });
 * batch.create('stakeholder', stakeholderData);
 * await batch.execute();
 * ```
 *
 * @example For localnet or custom factory deployments
 * ```typescript
 * const ocp = new OcpClient({
 *   ledger: canton.ledger,
 *   factory: {
 *     contractId: 'YOUR_FACTORY_CONTRACT_ID',
 *     templateId: 'YOUR_FACTORY_TEMPLATE_ID',
 *   },
 * });
 * ```
 *
 * @see https://github.com/Fairmint/ocp-canton-sdk/wiki
 */
export class OcpClient {
  /** The injected Ledger JSON API client for direct ledger access */
  public readonly ledger: LedgerJsonApiClient;

  /** Optional injected Validator API client for validator-backed workflows */
  public readonly validator?: ValidatorApiClient;

  /** Factory coordinates for networks other than the bundled mainnet/devnet config (e.g. localnet, staging). */
  public readonly factory?: OcpFactoryCoordinates;

  /** Logical Canton environment when this client was created through environment helpers. */
  public readonly environment?: OcpEnvironment;

  /** Optional logger, metrics, and default command context for OCP write operations. */
  public readonly observability: OcpObservabilityOptions;

  private productionSafetyChecksEnabled: boolean;

  /** Caches the issuer party and cap table contract ID for reuse across operations. */
  public readonly context: OcpContextManager = new OcpContextManager();

  /** Core cap table operations */
  public readonly OpenCapTable: OpenCapTableMethods;

  /**
   * @param dependencies - `ledger` is required; `validator` is optional because cap table operations do not use it.
   * @throws OcpValidationError if `environment` does not match the ledger's network, or `factory` is incomplete
   */
  constructor(dependencies: OcpClientDependencies) {
    validateInjectedEnvironment(dependencies.environment, dependencies.ledger);
    validateFactoryCoordinates(dependencies.factory);
    this.ledger = dependencies.ledger;
    this.validator = dependencies.validator;
    this.factory =
      dependencies.factory === undefined
        ? undefined
        : { contractId: dependencies.factory.contractId, templateId: dependencies.factory.templateId };
    this.environment = dependencies.environment;
    this.productionSafetyChecksEnabled = dependencies.productionSafetyChecks ?? false;
    const observability: OcpObservabilityOptions = {};
    if (dependencies.logger !== undefined) observability.logger = dependencies.logger;
    if (dependencies.metrics !== undefined) observability.metrics = dependencies.metrics;
    if (dependencies.defaultContext !== undefined) observability.defaultContext = dependencies.defaultContext;
    this.observability = observability;

    this.OpenCapTable = this.createOpenCapTableMethods();
  }

  private withObservability<T extends CommandObservabilityOptions>(params: T): WithClientObservability<T> {
    const { logger, metrics, defaultContext: paramsDefaultContext, ...commandParams } = params;
    const defaultContext = mergeCommandContext(this.observability.defaultContext, paramsDefaultContext);
    return {
      ...this.observability,
      ...commandParams,
      ...(logger !== undefined ? { logger } : {}),
      ...(metrics !== undefined ? { metrics } : {}),
      ...(defaultContext ? { defaultContext } : {}),
    };
  }

  /**
   * Create a client from an environment config, building the `Canton` clients for you.
   * Use the constructor instead to inject your own `ledger` / `validator` clients.
   */
  public static create(options: OcpClientEnvironmentOptions): OcpClient {
    return OcpClient.fromEnvironment(options);
  }

  /** Create a client using the LocalNet preset, including cn-quickstart app-provider ports. */
  public static forLocalNet(options: OcpClientPresetOptions = {}): OcpClient {
    return OcpClient.fromEnvironment({ ...options, environment: 'localnet' });
  }

  /** Create a client for DevNet with explicit API URLs and OAuth2 credentials. */
  public static forDevNet(options: OcpClientHostedPresetOptions): OcpClient {
    return OcpClient.fromEnvironment({ ...options, environment: 'devnet' });
  }

  /** Create a client for TestNet with explicit API URLs and OAuth2 credentials. */
  public static forTestNet(options: OcpClientHostedPresetOptions): OcpClient {
    return OcpClient.fromEnvironment({ ...options, environment: 'testnet' });
  }

  /** Create a client for MainNet with explicit API URLs and OAuth2 credentials. */
  public static forMainNet(options: OcpClientHostedPresetOptions): OcpClient {
    return OcpClient.fromEnvironment({ ...options, environment: 'mainnet' });
  }

  /** Create a client from `CANTON_*` environment variables, with optional per-call overrides. */
  public static fromEnv(options: OcpClientEnvOptions = {}): OcpClient {
    const { factory, productionSafetyChecks, ...overrides } = options;
    const config = loadEnvironmentConfigFromEnv(process.env, overrides);
    return OcpClient.fromEnvironment({ ...config, factory, productionSafetyChecks });
  }

  private static fromEnvironment(options: OcpClientEnvironmentOptions): OcpClient {
    const { factory, productionSafetyChecks, ...environmentInput } = options;
    const environmentConfig = resolveEnvironmentConfig(environmentInput);
    const canton = new Canton(toResolvedCantonConfig(environmentConfig));

    return new OcpClient({
      ledger: canton.ledger,
      validator: canton.validator,
      factory,
      environment: environmentConfig.environment,
      productionSafetyChecks,
    });
  }

  public isLocalNet(): boolean {
    return this.environment === 'localnet';
  }

  public isProduction(): boolean {
    return this.environment === 'mainnet';
  }

  public setProductionSafetyChecks(enabled = true): this {
    this.productionSafetyChecksEnabled = enabled;
    return this;
  }

  public areProductionSafetyChecksEnabled(): boolean {
    return this.productionSafetyChecksEnabled;
  }

  /**
   * Create a Canton {@link TransactionBatch} to submit multiple ledger commands in one transaction.
   *
   * For atomic cap table changes, prefer {@link OpenCapTableMethods.capTable.update} and {@link CapTableBatch}.
   *
   * @param params.actAs - Parties that authorize the submission.
   * @param params.readAs - Optional parties granted read access for contract resolution.
   *
   * @example
   * ```typescript
   * const batch = ocp.createBatch({ actAs: [issuerPartyId] });
   * const built = ocp.OpenCapTable.issuer.buildCreate({
   *   issuerAuthorizationContractDetails,
   *   issuerParty: issuerPartyId,
   *   issuerData: {
   *     object_type: 'ISSUER',
   *     id: 'i1',
   *     legal_name: 'Co',
   *     country_of_formation: 'US',
   *     formation_date: '2020-01-01',
   *   },
   * });
   * await batch.addBuiltCommand(built).submitAndWaitForTransaction();
   * ```
   */
  public createBatch(params: { actAs: string[]; readAs?: string[] }): TransactionBatch {
    return new TransactionBatch(this.ledger, params.actAs, params.readAs);
  }

  private createOpenCapTableMethods(): OpenCapTableMethods {
    const client = this.ledger;
    const genericEntity = <T extends OcfEntityType>(entityType: T): EntityReader<OcfDataTypeFor<T>> =>
      makeGenericEntityReader(client, entityType);

    const methods = {
      issuer: {
        ...genericEntity('issuer'),
        buildCreate: (params) => buildCreateIssuerCommand(params),
      },
      stakeholder: genericEntity('stakeholder'),
      stockClass: genericEntity('stockClass'),
      stockLegendTemplate: genericEntity('stockLegendTemplate'),
      stockPlan: genericEntity('stockPlan'),
      vestingTerms: genericEntity('vestingTerms'),
      valuation: genericEntity('valuation'),
      financing: genericEntity('financing'),
      document: genericEntity('document'),

      stockIssuance: genericEntity('stockIssuance'),
      equityCompensationIssuance: genericEntity('equityCompensationIssuance'),
      warrantIssuance: genericEntity('warrantIssuance'),
      convertibleIssuance: genericEntity('convertibleIssuance'),

      stockTransfer: genericEntity('stockTransfer'),
      warrantTransfer: genericEntity('warrantTransfer'),
      convertibleTransfer: genericEntity('convertibleTransfer'),
      equityCompensationTransfer: genericEntity('equityCompensationTransfer'),

      stockCancellation: genericEntity('stockCancellation'),
      warrantCancellation: genericEntity('warrantCancellation'),
      convertibleCancellation: genericEntity('convertibleCancellation'),
      equityCompensationCancellation: genericEntity('equityCompensationCancellation'),

      stockRetraction: genericEntity('stockRetraction'),
      warrantRetraction: genericEntity('warrantRetraction'),
      convertibleRetraction: genericEntity('convertibleRetraction'),
      equityCompensationRetraction: genericEntity('equityCompensationRetraction'),

      equityCompensationExercise: genericEntity('equityCompensationExercise'),
      warrantExercise: genericEntity('warrantExercise'),

      stockConversion: genericEntity('stockConversion'),
      convertibleConversion: genericEntity('convertibleConversion'),

      stockAcceptance: genericEntity('stockAcceptance'),
      warrantAcceptance: genericEntity('warrantAcceptance'),
      convertibleAcceptance: genericEntity('convertibleAcceptance'),
      equityCompensationAcceptance: genericEntity('equityCompensationAcceptance'),

      issuerAuthorizedSharesAdjustment: genericEntity('issuerAuthorizedSharesAdjustment'),
      stockClassAuthorizedSharesAdjustment: genericEntity('stockClassAuthorizedSharesAdjustment'),
      stockClassConversionRatioAdjustment: genericEntity('stockClassConversionRatioAdjustment'),
      stockClassSplit: genericEntity('stockClassSplit'),
      stockPlanPoolAdjustment: genericEntity('stockPlanPoolAdjustment'),
      stockPlanReturnToPool: genericEntity('stockPlanReturnToPool'),

      stockRepurchase: genericEntity('stockRepurchase'),
      stockConsolidation: genericEntity('stockConsolidation'),
      stockReissuance: genericEntity('stockReissuance'),
      equityCompensationRelease: genericEntity('equityCompensationRelease'),
      equityCompensationRepricing: genericEntity('equityCompensationRepricing'),

      vestingStart: genericEntity('vestingStart'),
      vestingEvent: genericEntity('vestingEvent'),
      vestingAcceleration: genericEntity('vestingAcceleration'),

      stakeholderRelationshipChangeEvent: genericEntity('stakeholderRelationshipChangeEvent'),
      stakeholderStatusChangeEvent: genericEntity('stakeholderStatusChangeEvent'),

      issuerAuthorization: {
        authorize: async (params: AuthorizeIssuerParams) => {
          const hasPerCallOverride = params.factoryContractId != null || params.factoryTemplateId != null;
          const clientFactory = hasCompleteFactoryCoordinates(this.factory) ? this.factory : undefined;
          if (!hasPerCallOverride && this.factory !== undefined && clientFactory === undefined) {
            throw new OcpValidationError('factory', 'factory override must include contractId and templateId', {
              code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
            });
          }
          if (!hasPerCallOverride && clientFactory === undefined && requiresExplicitFactory(this.environment)) {
            throw new OcpValidationError(
              'factory',
              `factory override is required for ${this.environment} issuer authorization`,
              { code: OcpErrorCodes.REQUIRED_FIELD_MISSING }
            );
          }

          return authorizeIssuer(
            client,
            this.withObservability({
              ...params,
              ...(hasPerCallOverride
                ? {}
                : {
                    factoryContractId: clientFactory?.contractId,
                    factoryTemplateId: clientFactory?.templateId,
                  }),
            })
          );
        },
        withdraw: async (params: WithdrawAuthorizationParams) =>
          withdrawAuthorization(client, this.withObservability(params)),
      },

      capTable: {
        classify: async (issuerPartyId: string) => classifyIssuerCapTables(client, issuerPartyId),
        getState: async (issuerPartyId: string) => getCapTableState(client, issuerPartyId),
        update: (params: CapTableUpdateParams) => new CapTableBatch(this.withObservability(params), client),
        archive: async (params: ArchiveCapTableParams) => archiveCapTable(client, this.withObservability(params)),
      },
    } satisfies Omit<OpenCapTableMethods, 'getByObjectType'>;

    const objectReaders = {
      CE_STAKEHOLDER_RELATIONSHIP: methods.stakeholderRelationshipChangeEvent,
      CE_STAKEHOLDER_STATUS: methods.stakeholderStatusChangeEvent,
      DOCUMENT: methods.document,
      FINANCING: methods.financing,
      ISSUER: methods.issuer,
      STAKEHOLDER: methods.stakeholder,
      STOCK_CLASS: methods.stockClass,
      STOCK_LEGEND_TEMPLATE: methods.stockLegendTemplate,
      STOCK_PLAN: methods.stockPlan,
      TX_CONVERTIBLE_ACCEPTANCE: methods.convertibleAcceptance,
      TX_CONVERTIBLE_CANCELLATION: methods.convertibleCancellation,
      TX_CONVERTIBLE_CONVERSION: methods.convertibleConversion,
      TX_CONVERTIBLE_ISSUANCE: methods.convertibleIssuance,
      TX_CONVERTIBLE_RETRACTION: methods.convertibleRetraction,
      TX_CONVERTIBLE_TRANSFER: methods.convertibleTransfer,
      TX_EQUITY_COMPENSATION_ACCEPTANCE: methods.equityCompensationAcceptance,
      TX_EQUITY_COMPENSATION_CANCELLATION: methods.equityCompensationCancellation,
      TX_EQUITY_COMPENSATION_EXERCISE: methods.equityCompensationExercise,
      TX_EQUITY_COMPENSATION_ISSUANCE: methods.equityCompensationIssuance,
      TX_EQUITY_COMPENSATION_RELEASE: methods.equityCompensationRelease,
      TX_EQUITY_COMPENSATION_REPRICING: methods.equityCompensationRepricing,
      TX_EQUITY_COMPENSATION_RETRACTION: methods.equityCompensationRetraction,
      TX_EQUITY_COMPENSATION_TRANSFER: methods.equityCompensationTransfer,
      TX_ISSUER_AUTHORIZED_SHARES_ADJUSTMENT: methods.issuerAuthorizedSharesAdjustment,
      TX_STOCK_ACCEPTANCE: methods.stockAcceptance,
      TX_STOCK_CANCELLATION: methods.stockCancellation,
      TX_STOCK_CLASS_AUTHORIZED_SHARES_ADJUSTMENT: methods.stockClassAuthorizedSharesAdjustment,
      TX_STOCK_CLASS_CONVERSION_RATIO_ADJUSTMENT: methods.stockClassConversionRatioAdjustment,
      TX_STOCK_CLASS_SPLIT: methods.stockClassSplit,
      TX_STOCK_CONSOLIDATION: methods.stockConsolidation,
      TX_STOCK_CONVERSION: methods.stockConversion,
      TX_STOCK_ISSUANCE: methods.stockIssuance,
      TX_STOCK_PLAN_POOL_ADJUSTMENT: methods.stockPlanPoolAdjustment,
      TX_STOCK_PLAN_RETURN_TO_POOL: methods.stockPlanReturnToPool,
      TX_STOCK_REISSUANCE: methods.stockReissuance,
      TX_STOCK_REPURCHASE: methods.stockRepurchase,
      TX_STOCK_RETRACTION: methods.stockRetraction,
      TX_STOCK_TRANSFER: methods.stockTransfer,
      TX_VESTING_ACCELERATION: methods.vestingAcceleration,
      TX_VESTING_EVENT: methods.vestingEvent,
      TX_VESTING_START: methods.vestingStart,
      TX_WARRANT_ACCEPTANCE: methods.warrantAcceptance,
      TX_WARRANT_CANCELLATION: methods.warrantCancellation,
      TX_WARRANT_EXERCISE: methods.warrantExercise,
      TX_WARRANT_ISSUANCE: methods.warrantIssuance,
      TX_WARRANT_RETRACTION: methods.warrantRetraction,
      TX_WARRANT_TRANSFER: methods.warrantTransfer,
      VALUATION: methods.valuation,
      VESTING_TERMS: methods.vestingTerms,
    } satisfies OpenCapTableObjectReaderMap;

    return {
      getByObjectType: async ({ objectType, ...params }) => {
        const reader = selectObjectTypeReader(objectReaders, objectType);
        return reader.get(params);
      },
      ...methods,
    };
  }
}

/** OCP Factory contract coordinates for custom deployments (localnet, staging, etc.). */
export interface OcpFactoryCoordinates {
  contractId: string;
  templateId: string;
}

/**
 * Clients consumed by {@link OcpClient}, usually `{ ledger: canton.ledger, validator: canton.validator }` from
 * `new Canton({ network })`. `validator` is optional: cap table operations do not use it.
 */
export interface OcpClientDependencies extends OcpObservabilityOptions {
  readonly ledger: LedgerJsonApiClient;
  readonly validator?: ValidatorApiClient;
  /** Overrides the bundled factory coordinates, e.g. for localnet, staging, or a custom network. */
  readonly factory?: OcpFactoryCoordinates;
  readonly environment?: OcpEnvironment;
  readonly productionSafetyChecks?: boolean;
}

export type OcpClientEnvironmentOptions = EnvironmentConfigInput & {
  readonly factory?: OcpFactoryCoordinates;
  readonly productionSafetyChecks?: boolean;
};

export type OcpClientPresetOptions = Omit<Partial<EnvironmentConfigInput>, 'environment'> & {
  readonly factory?: OcpFactoryCoordinates;
  readonly productionSafetyChecks?: boolean;
};

export type OcpClientHostedPresetOptions = OcpClientPresetOptions &
  Required<Pick<EnvironmentConfig, 'ledgerApiUrl' | 'authUrl' | 'clientId' | 'clientSecret'>>;

export type OcpClientEnvOptions = Partial<EnvironmentConfigInput> & {
  readonly factory?: OcpFactoryCoordinates;
  readonly productionSafetyChecks?: boolean;
};

function requiresExplicitFactory(environment: OcpEnvironment | undefined): boolean {
  return environment === 'localnet' || environment === 'custom' || environment === 'scratchnet';
}

function hasCompleteFactoryCoordinates(factory: OcpFactoryCoordinates | undefined): factory is OcpFactoryCoordinates {
  return (
    typeof factory?.contractId === 'string' &&
    factory.contractId.trim().length > 0 &&
    typeof factory.templateId === 'string' &&
    factory.templateId.trim().length > 0
  );
}

function validateFactoryCoordinates(factory: OcpFactoryCoordinates | undefined): void {
  if (factory !== undefined && !hasCompleteFactoryCoordinates(factory)) {
    throw new OcpValidationError('factory', 'factory override must include contractId and templateId', {
      code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
    });
  }
}

function validateInjectedEnvironment(environment: OcpEnvironment | undefined, ledger: LedgerJsonApiClient): void {
  if (environment === undefined) {
    return;
  }

  const ledgerNetwork = ledger.getNetwork();
  const expectedNetwork = toCantonNetwork(environment);
  if (ledgerNetwork !== expectedNetwork) {
    throw new OcpValidationError(
      'environment',
      `environment ${environment} does not match ledger network ${ledgerNetwork}`,
      {
        code: OcpErrorCodes.INVALID_FORMAT,
        expectedType: expectedNetwork,
        receivedValue: ledgerNetwork,
      }
    );
  }
}

/** Parameters for reading an OCF contract by its `object_type` and contract ID. */
export interface GetByObjectTypeParams<
  T extends OcfReadableObjectType = OcfReadableObjectType,
> extends GetByContractIdParams {
  /** OCF `object_type` discriminant, e.g. `STOCK_CLASS` or `TX_STOCK_ISSUANCE`. */
  objectType: T;
}

type CapTableUpdateParams = CapTableBatchParams;

interface EntityReader<T> {
  /** Retrieve a contract by ID and return its OCF data */
  get: (params: GetByContractIdParams) => Promise<ContractResult<T>>;
}

/** Core cap table operations, grouped by entity type. Each entity's `get()` returns {@link ContractResult}. */
interface OpenCapTableMethods {
  /** Read a contract by its OCF `object_type` instead of its entity namespace. */
  getByObjectType: <T extends OcfReadableObjectType>(
    params: GetByObjectTypeParams<T>
  ) => Promise<ContractResult<OcfReadableDataForObjectType<T>>>;

  issuer: EntityReader<OcfIssuerOutput> & {
    /** Build a CreateIssuer command (for use with transaction batches) */
    buildCreate: (params: CreateIssuerParams) => CommandWithDisclosedContracts;
  };
  stakeholder: EntityReader<OcfStakeholderOutput>;
  stockClass: EntityReader<OcfStockClassOutput>;
  stockLegendTemplate: EntityReader<OcfStockLegendTemplateOutput>;
  stockPlan: EntityReader<OcfStockPlanOutput>;
  vestingTerms: EntityReader<OcfVestingTermsOutput>;
  valuation: EntityReader<OcfValuationOutput>;
  financing: EntityReader<OcfFinancingOutput>;
  document: EntityReader<OcfDocumentOutput>;

  stockIssuance: EntityReader<OcfStockIssuanceOutput>;
  equityCompensationIssuance: EntityReader<OcfEquityCompensationIssuanceOutput>;
  warrantIssuance: EntityReader<OcfWarrantIssuanceOutput>;
  convertibleIssuance: EntityReader<OcfConvertibleIssuanceOutput>;

  stockTransfer: EntityReader<OcfStockTransferOutput>;
  warrantTransfer: EntityReader<OcfWarrantTransferOutput>;
  convertibleTransfer: EntityReader<OcfConvertibleTransferOutput>;
  equityCompensationTransfer: EntityReader<OcfEquityCompensationTransferOutput>;

  stockCancellation: EntityReader<OcfStockCancellationOutput>;
  warrantCancellation: EntityReader<OcfWarrantCancellationOutput>;
  convertibleCancellation: EntityReader<OcfConvertibleCancellationOutput>;
  equityCompensationCancellation: EntityReader<OcfEquityCompensationCancellationOutput>;

  stockRetraction: EntityReader<OcfStockRetractionOutput>;
  warrantRetraction: EntityReader<OcfWarrantRetractionOutput>;
  convertibleRetraction: EntityReader<OcfConvertibleRetractionOutput>;
  equityCompensationRetraction: EntityReader<OcfEquityCompensationRetractionOutput>;

  equityCompensationExercise: EntityReader<OcfEquityCompensationExerciseOutput>;
  warrantExercise: EntityReader<OcfWarrantExerciseOutput>;

  stockConversion: EntityReader<OcfStockConversionOutput>;
  convertibleConversion: EntityReader<OcfConvertibleConversionOutput>;

  stockAcceptance: EntityReader<OcfStockAcceptanceOutput>;
  warrantAcceptance: EntityReader<OcfWarrantAcceptanceOutput>;
  convertibleAcceptance: EntityReader<OcfConvertibleAcceptanceOutput>;
  equityCompensationAcceptance: EntityReader<OcfEquityCompensationAcceptanceOutput>;

  issuerAuthorizedSharesAdjustment: EntityReader<OcfIssuerAuthorizedSharesAdjustmentOutput>;
  stockClassAuthorizedSharesAdjustment: EntityReader<OcfStockClassAuthorizedSharesAdjustmentOutput>;
  stockClassConversionRatioAdjustment: EntityReader<OcfStockClassConversionRatioAdjustmentOutput>;
  stockClassSplit: EntityReader<OcfStockClassSplitOutput>;
  stockPlanPoolAdjustment: EntityReader<OcfStockPlanPoolAdjustmentOutput>;
  stockPlanReturnToPool: EntityReader<OcfStockPlanReturnToPoolOutput>;

  stockRepurchase: EntityReader<OcfStockRepurchaseOutput>;
  stockConsolidation: EntityReader<OcfStockConsolidationOutput>;
  stockReissuance: EntityReader<OcfStockReissuanceOutput>;
  equityCompensationRelease: EntityReader<OcfEquityCompensationReleaseOutput>;
  equityCompensationRepricing: EntityReader<OcfEquityCompensationRepricingOutput>;

  vestingStart: EntityReader<OcfVestingStartOutput>;
  vestingEvent: EntityReader<OcfVestingEventOutput>;
  vestingAcceleration: EntityReader<OcfVestingAccelerationOutput>;

  stakeholderRelationshipChangeEvent: EntityReader<OcfStakeholderRelationshipChangeEventOutput>;
  stakeholderStatusChangeEvent: EntityReader<OcfStakeholderStatusChangeEventOutput>;

  issuerAuthorization: {
    /** Authorize an issuer using the OCP Factory contract */
    authorize: (params: AuthorizeIssuerParams) => Promise<AuthorizeIssuerResult>;
    /** Withdraw an issuer's authorization */
    withdraw: (params: WithdrawAuthorizationParams) => Promise<WithdrawAuthorizationResult>;
  };

  capTable: {
    /**
     * Whether the issuer has an active CapTable on **this SDK's pinned OpenCapTable package line** only.
     * A `none` result does not rule out a CapTable on another package version; see {@link getCapTableState}.
     */
    classify: (issuerPartyId: string) => Promise<IssuerCapTableClassification>;
    /** Snapshot of the entity inventories of the pinned-template CapTable, or `null` if there is none on that line. */
    getState: (issuerPartyId: string) => Promise<CapTableState | null>;
    /** Start a fluent {@link CapTableBatch}: chain `create` / `edit` / `delete`, then `build` or `execute`. */
    update: (params: CapTableUpdateParams) => CapTableBatch;
    /**
     * Archive the CapTable and issuer as the system operator. Entity maps must be empty: delete entities with `update`
     * first, or the ledger rejects the archive.
     */
    archive: (params: ArchiveCapTableParams) => Promise<ArchiveCapTableResult>;
  };
}
