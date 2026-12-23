/* eslint @typescript-eslint/no-redundant-type-constituents: off */
/** Compile-time smoke tests for declarations exported by the built SDK. */

import {
  CapTableUpdate,
  OcpClient,
  OcpContextManager,
  OcpErrorCodes,
  OcpValidationError,
  assertOpenCapTableV36Network,
  buildCancelHoldsCommand,
  buildPlaceHoldsCommand,
  buildPurgeCommand,
  buildSettleCommand,
  buildUpdateCommand,
  findSettleResults,
  readPlaceHoldsResult,
  readSettleResult,
  readUpdateResult,
  register,
  resolveFactoryIdentity,
  type AcceptIssuerAuthorizationResult,
  type AdmittedRegisterContract,
  type AuthorizeIssuerResult,
  type BookInputs,
  type BookWriteResult,
  type BundledOcpFactoryIdentities,
  type CapTableCommand,
  type ConversionTriggerFor,
  type ConversionTriggerRight,
  type ConvertibleConversionRight,
  type ConvertibleConversionTrigger,
  type CreateCapTableCommand,
  type CreateCapTableResult,
  type CreateFactoryResult,
  type DeliveredTerms,
  type IssuerAuthorizationRef,
  type IssuerDataInput,
  type LedgerJsonApiClient,
  type LiveOcpFactory,
  type OcfEntityDataMap,
  type OcfEntityType,
  type OcfIssuer,
  type OcfObject,
  type OcfStockAcceptance,
  type OcpFactoryIdentity,
  type PlaceHoldsResult,
  type PlannedDraw,
  type RatioConversionMechanism,
  type RecordedSplit,
  type RegisterIndexFlag,
  type RegisterOpenHold,
  type RegisterRecord,
  type RegisterRejectedContract,
  type RegisterResult,
  type RegisterTransactionResult,
  type SettlementInTransaction,
  type StateRestatement,
  type StockClassConversionRight,
  type StockSecurityState,
  type SubmitAndWaitForTransactionResponse,
  type UpdateOperation,
  type WarrantExerciseTrigger,
  type WithdrawAuthorizationResult,
} from '../../dist';
import {
  damlDateToDateString,
  dateStringToDAMLDate,
  isOcfEntityType as isOcfEntityTypeFromUtils,
  nullableDamlDateToDateString,
  nullableDateStringToDAMLDate,
  optionalDamlDateToDateString,
  optionalDateStringToDAMLDate,
} from '../../dist/utils';

type Assert<T extends true> = T;
type IsExactly<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type RemovedRootValue = Extract<
  keyof typeof import('../../dist'),
  | 'convertToDaml'
  | 'convertToDamlData'
  | 'convertToOcf'
  | 'decodeDamlEntityData'
  | 'ENTITY_REGISTRY'
  | 'OCF_DATA_FIELD'
  | 'damlEnumConstructor'
  | 'ocfEnumValue'
  | 'getIssuerAsOcf'
  | 'getStakeholderAsOcf'
>;
// This file is linted before `dist` exists in a clean checkout, so its declaration-only imports appear as error types.

type IntendedCanonicalOcfObject = OcfEntityDataMap[OcfEntityType];
type LegacyPlanSecurityObjectType =
  | 'TX_PLAN_SECURITY_ACCEPTANCE'
  | 'TX_PLAN_SECURITY_CANCELLATION'
  | 'TX_PLAN_SECURITY_EXERCISE'
  | 'TX_PLAN_SECURITY_ISSUANCE'
  | 'TX_PLAN_SECURITY_RELEASE'
  | 'TX_PLAN_SECURITY_RETRACTION'
  | 'TX_PLAN_SECURITY_TRANSFER';

const publishedOcfObjectIsExact: Assert<IsExactly<OcfObject, IntendedCanonicalOcfObject>> = true;
const publishedOcfObjectExcludesLegacyPlanSecurity: Assert<
  IsExactly<Extract<OcfObject, { readonly object_type: LegacyPlanSecurityObjectType }>, never>
> = true;
const generatedAndLegacyValuesAreNotRootExports: Assert<IsExactly<RemovedRootValue, never>> = true;
const issuerDataInputIsTheCanonicalIssuer: Assert<IsExactly<IssuerDataInput, OcfIssuer>> = true;
declare const unknownDateInput: unknown;
const validatedDamlDate: string = dateStringToDAMLDate(unknownDateInput, 'transaction.date');
const validatedOcfDate: string = damlDateToDateString(unknownDateInput, 'transaction.date');
const optionalDamlDate: string | null = optionalDateStringToDAMLDate(unknownDateInput, 'transaction.date');
const nullableDamlDate: string | null = nullableDateStringToDAMLDate(unknownDateInput, 'transaction.date');
const optionalOcfDate: string | undefined = optionalDamlDateToDateString(unknownDateInput, 'transaction.date');
const nullableOcfDate: string | null = nullableDamlDateToDateString(unknownDateInput, 'transaction.date');

// @ts-expect-error every public date conversion requires an entity-specific field path
dateStringToDAMLDate(unknownDateInput);
// @ts-expect-error every public date conversion requires an entity-specific field path
damlDateToDateString(unknownDateInput);
// @ts-expect-error every public date conversion requires an entity-specific field path
optionalDamlDateToDateString(unknownDateInput);
// @ts-expect-error every public date conversion requires an entity-specific field path
nullableDamlDateToDateString(unknownDateInput);
// @ts-expect-error every public date conversion requires an entity-specific field path
optionalDateStringToDAMLDate(unknownDateInput);
// @ts-expect-error every public date conversion requires an entity-specific field path
nullableDateStringToDAMLDate(unknownDateInput);

void publishedOcfObjectIsExact;
void publishedOcfObjectExcludesLegacyPlanSecurity;
void generatedAndLegacyValuesAreNotRootExports;
void issuerDataInputIsTheCanonicalIssuer;
void validatedDamlDate;
void validatedOcfDate;
void optionalDamlDate;
void nullableDamlDate;
void optionalOcfDate;
void nullableOcfDate;
void OcpClient;
void OcpValidationError;

// @ts-expect-error generated DAML payload types are intentionally not root exports
type RemovedGeneratedWireType = import('../../dist').DamlDataTypeFor<'stakeholder'>;
declare const removedGeneratedWireType: RemovedGeneratedWireType;
void removedGeneratedWireType;

function verifyPublishedEntityTypes(stockAcceptance: OcfStockAcceptance): void {
  // @ts-expect-error published entity declarations require object_type
  const missingObjectType: OcfStockAcceptance = {
    id: 'acceptance-1',
    date: '2026-01-01',
    security_id: 'security-1',
  };
  void missingObjectType;

  const wrongObjectType: OcfStockAcceptance = {
    // @ts-expect-error published literal rejects another entity discriminator
    object_type: 'TX_WARRANT_ACCEPTANCE',
    id: 'acceptance-2',
    date: '2026-01-01',
    security_id: 'security-2',
  };
  void wrongObjectType;
  void stockAcceptance;
}

function verifyPublishedUtilsApi(candidateEntityType: string): void {
  if (isOcfEntityTypeFromUtils(candidateEntityType)) {
    const narrowedEntityType: OcfEntityType = candidateEntityType;
    void narrowedEntityType;
  }
}

void verifyPublishedEntityTypes;
void verifyPublishedUtilsApi;

type PublishedCanonicalConvertibleTrigger = ConversionTriggerFor<ConversionTriggerRight>;
type PublishedCanonicalWarrantTrigger = ConversionTriggerFor<ConversionTriggerRight>;

const publishedConvertibleTriggerIsCanonical: Assert<
  IsExactly<ConvertibleConversionTrigger, PublishedCanonicalConvertibleTrigger>
> = true;
const publishedWarrantTriggerIsCanonical: Assert<IsExactly<WarrantExerciseTrigger, PublishedCanonicalWarrantTrigger>> =
  true;

declare const publishedConvertibleRight: ConvertibleConversionRight;
declare const publishedWarrantRight: ConversionTriggerRight;

const publishedValidConditionTrigger: ConvertibleConversionTrigger = {
  type: 'AUTOMATIC_ON_CONDITION',
  trigger_id: 'convertible-trigger-1',
  conversion_right: publishedConvertibleRight,
  trigger_condition: 'qualified financing',
};
const publishedValidAtWillTrigger: WarrantExerciseTrigger = {
  type: 'ELECTIVE_AT_WILL',
  trigger_id: 'warrant-trigger-1',
  conversion_right: publishedWarrantRight,
};

const publishedMixedRangeTrigger = {
  type: 'ELECTIVE_IN_RANGE',
  trigger_id: 'warrant-trigger-mixed',
  conversion_right: publishedWarrantRight,
  start_date: '2026-01-01',
  end_date: '2026-02-01',
  trigger_date: '2026-01-15',
} as const;
// @ts-expect-error built declarations forbid fields from another discriminator variant
const publishedInvalidMixedRangeTrigger: WarrantExerciseTrigger = publishedMixedRangeTrigger;

// @ts-expect-error built declarations require trigger_condition for condition triggers
const publishedMissingCondition: ConvertibleConversionTrigger = {
  type: 'ELECTIVE_ON_CONDITION',
  trigger_id: 'convertible-trigger-missing-condition',
  conversion_right: publishedConvertibleRight,
};

// @ts-expect-error built declarations require trigger_id
const publishedMissingTriggerId: WarrantExerciseTrigger = {
  type: 'UNSPECIFIED',
  conversion_right: publishedWarrantRight,
};

// @ts-expect-error built declarations require conversion_right
const publishedMissingConversionRight: ConvertibleConversionTrigger = {
  type: 'ELECTIVE_AT_WILL',
  trigger_id: 'convertible-trigger-missing-right',
};

// @ts-expect-error published API does not accept a bare trigger discriminator
const publishedBareTriggerString: WarrantExerciseTrigger = 'AUTOMATIC_ON_DATE';

void publishedConvertibleTriggerIsCanonical;
void publishedWarrantTriggerIsCanonical;
void publishedValidConditionTrigger;
void publishedValidAtWillTrigger;
void publishedInvalidMixedRangeTrigger;
void publishedMissingCondition;
void publishedMissingTriggerId;
void publishedMissingConversionRight;
void publishedBareTriggerString;

interface PublishedRatioConversionMechanism {
  type: 'RATIO_CONVERSION';
  ratio: { numerator: string; denominator: string };
  conversion_price: { amount: string; currency: string };
  rounding_type: 'CEILING' | 'FLOOR' | 'NORMAL';
}
interface PublishedStockClassConversionRight {
  type: 'STOCK_CLASS_CONVERSION_RIGHT';
  conversion_mechanism: PublishedRatioConversionMechanism;
  converts_to_stock_class_id?: string;
  converts_to_future_round?: boolean;
}

const publishedRatioMechanismIsExact: Assert<IsExactly<RatioConversionMechanism, PublishedRatioConversionMechanism>> =
  true;
const publishedStockClassRightIsExact: Assert<
  IsExactly<StockClassConversionRight, PublishedStockClassConversionRight>
> = true;

const publishedStockClassRight: StockClassConversionRight = {
  type: 'STOCK_CLASS_CONVERSION_RIGHT',
  conversion_mechanism: {
    type: 'RATIO_CONVERSION',
    ratio: { numerator: '1', denominator: '1' },
    conversion_price: { amount: '1', currency: 'USD' },
    rounding_type: 'NORMAL',
  },
  converts_to_stock_class_id: 'common',
};
const publishedInvalidStockClassType: StockClassConversionRight = {
  ...publishedStockClassRight,
  // @ts-expect-error built declarations preserve the exact stock-class-right tag
  type: 'NOT_THE_SCHEMA_TAG',
};
const publishedInvalidScalarTrigger: StockClassConversionRight = {
  ...publishedStockClassRight,
  // @ts-expect-error built declarations do not expose the DAML-only trigger artifact
  conversion_trigger: 'AUTOMATIC_ON_DATE',
};

void publishedRatioMechanismIsExact;
void publishedStockClassRightIsExact;
void publishedStockClassRight;
void publishedInvalidStockClassType;
void publishedInvalidScalarTrigger;

// ── Register primitives (the `register` namespace) and the native ledger-state types ─────────────────────────────

declare const publishedState: StockSecurityState;
declare const publishedSplits: RecordedSplit[];

const publishedDerivedId: string = register.deriveId({
  capTableId: 'test-1',
  securityId: 'S-A1',
  seq: 0,
  role: 'resulting_security',
  index: 0,
});
// @ts-expect-error derived-ID roles are a fixed vocabulary
register.deriveId({ capTableId: 'test-1', securityId: 'S-A1', seq: 0, role: 'issuance', index: 0 });
const publishedApplied: RegisterResult<StockSecurityState> = register.applySplits(
  publishedSplits,
  '2025-01-10',
  publishedState
);
const publishedFloor: string = register.floorMulDiv('1000', '250', '1000');
const publishedUnits: bigint = register.floorMulDivUnits(1n, 1n, 3n);
const publishedCap: number = register.MAX_CONTRACTS_PER_PURGE;
const publishedVestingIsTagged: StockSecurityState['vesting'] = { kind: 'on_terms', vesting_terms_id: 'VT-1' };
// @ts-expect-error vesting on terms names its vesting terms
const publishedVestingMissingTerms: StockSecurityState['vesting'] = { kind: 'on_terms' };
if (publishedApplied.ok) {
  const appliedQuantity: string = publishedApplied.value.quantity;
  void appliedQuantity;
} else {
  const refusal: string = publishedApplied.message;
  void refusal;
}

void publishedDerivedId;
void publishedFloor;
void publishedUnits;
void publishedCap;
void publishedVestingIsTagged;
void publishedVestingMissingTerms;

// ── Register reader and key index ──────────────────────────────────────────────────────────────────────────────

declare const publishedLedger: LedgerJsonApiClient;
declare const publishedIndex: register.RegisterIndex;
declare const publishedResponse: SubmitAndWaitForTransactionResponse;

const publishedSnapshot: Promise<register.RegisterSnapshot> = register.readRegister(publishedLedger, {
  readAs: 'issuer::1220',
  capTableId: 'test-1',
  retainPayloads: false,
  onContract: async (contract: AdmittedRegisterContract) => {
    if (contract.kind === 'record' && contract.contract.entityType === 'stockIssuance') {
      const quantity: string | undefined = contract.contract.data?.quantity;
      void quantity;
    }
    await Promise.resolve();
  },
});
// @ts-expect-error the reader reads as one party
void register.readRegister(publishedLedger, { readAs: ['issuer::1220'] });
const publishedViaClient: Promise<register.RegisterSnapshot> = new OcpClient({
  ledger: publishedLedger,
}).OpenCapTable.register.read({ readAs: 'issuer::1220' });
const publishedCapTables: Promise<register.FoundCapTables> = register.findCapTables(publishedLedger, {
  party: 'issuer::1220',
});
// An ID is one object's of its type, so a record is found by both, and its data has the type's shape
const publishedStakeholderType: string | undefined = publishedIndex.record('stakeholder', 'ID-1')?.data
  ?.stakeholder_type;
// @ts-expect-error an ID alone names no record
publishedIndex.record('ID-1');
const publishedFlags: RegisterIndexFlag[] = publishedIndex.flags();
const publishedHolds: RegisterOpenHold[] = publishedIndex.openHolds('S-A1', '2025-01-10');
const publishedQuantity: string = publishedIndex.currentQuantity('S-A1', '2025-01-10');
// A ledger-effects transaction from the Ledger API client applies as it is.
const publishedApplyResult: RegisterTransactionResult = publishedIndex.applyTransaction(publishedResponse.transaction);
const publishedRejections: RegisterRejectedContract[] = publishedApplyResult.rejected;
const publishedFormat: register.RegisterEventFormat = register.registerEventFormat('issuer::1220');

void publishedSnapshot;
void publishedViaClient;
void publishedCapTables;
void publishedStakeholderType;
void publishedFlags;
void publishedHolds;
void publishedQuantity;
void publishedRejections;
void publishedFormat;

// ── Three-step cap table setup and the factory identity ───────────────────────────────────────────────────────────

declare const publishedAuthorization: IssuerAuthorizationRef;
declare const publishedIssuerData: IssuerDataInput;

const publishedFactoryIdentity: OcpFactoryIdentity = { factoryId: 'acme', systemOperator: 'so::1220' };
// @ts-expect-error a factory is its identity, not the v34 contract coordinates
const publishedFactoryCoordinates: OcpFactoryIdentity = { contractId: 'factory-cid', templateId: 'factory-tid' };
const publishedSetupClient = new OcpClient({ ledger: publishedLedger, factory: publishedFactoryIdentity });
const publishedResolvedFactory: OcpFactoryIdentity = resolveFactoryIdentity('devnet', publishedFactoryIdentity);
const publishedBundledIdentities: BundledOcpFactoryIdentities = {};
void resolveFactoryIdentity('devnet', undefined, publishedBundledIdentities);
assertOpenCapTableV36Network('devnet');

const publishedCreateFactory: Promise<CreateFactoryResult> = publishedSetupClient.OpenCapTable.setup.createFactory();
const publishedFindFactory: Promise<LiveOcpFactory> = publishedSetupClient.OpenCapTable.setup.findFactory();
const publishedAuthorize: Promise<AuthorizeIssuerResult> = publishedSetupClient.OpenCapTable.setup.authorizeIssuer({
  issuer: 'issuer::1220',
  transferAgent: 'ta::1220',
  factoryContractId: 'factory-cid',
});
// @ts-expect-error the factory's identity comes from the client, not from the call
void publishedSetupClient.OpenCapTable.setup.authorizeIssuer({ issuer: 'i', transferAgent: 't', factoryId: 'acme' });
const publishedAccept: Promise<AcceptIssuerAuthorizationResult> =
  publishedSetupClient.OpenCapTable.setup.acceptAuthorization({
    authorizationContractId: 'authorization-cid',
    transferAgent: 'ta::1220',
    expected: { issuer: 'issuer::1220', capTableId: 'acme-1' },
  });
// The transfer agent states which book it consents to sign; the factory's system_operator comes from the client
// @ts-expect-error expected is required
void publishedSetupClient.OpenCapTable.setup.acceptAuthorization({ authorizationContractId: 'a', transferAgent: 't' });
void publishedSetupClient.OpenCapTable.setup.acceptAuthorization({
  authorizationContractId: 'a',
  transferAgent: 't',
  // @ts-expect-error the system_operator comes from the client's factory identity, not from the call
  expected: { issuer: 'i', systemOperator: 'so' },
});
const publishedCreateCapTable: CreateCapTableCommand = publishedSetupClient.OpenCapTable.setup.buildCreateCapTable({
  authorization: publishedAuthorization,
  transferAgent: 'ta::1220',
  issuerData: publishedIssuerData,
});
const publishedCreateCapTableResult: CreateCapTableResult =
  publishedSetupClient.OpenCapTable.setup.readCreateCapTableResult(publishedResponse);
const publishedWithdraw: Promise<WithdrawAuthorizationResult> =
  publishedSetupClient.OpenCapTable.setup.withdrawAuthorization({
    authorizationContractId: 'authorization-cid',
  });
// The authorization is disclosed: it carries the fields of a disclosed contract and the issuer who submits the choice
const publishedAuthorizationBlob: string = publishedAuthorization.createdEventBlob;
const publishedActAs: string[] = publishedCreateCapTable.actAs;
const publishedShardContractId: string | undefined = publishedCreateCapTableResult.shards.get('00000000');

const publishedContext = new OcpContextManager();
publishedContext.setTransferAgentParty('ta::1220');
publishedContext.setCapTableId('acme-1');
const publishedContextCapTableId: string = publishedContext.requireCapTableId();
const publishedContextTransferAgent: string = publishedContext.requireTransferAgentParty();

void publishedFactoryCoordinates;
void publishedResolvedFactory;
void publishedCreateFactory;
void publishedFindFactory;
void publishedAuthorize;
void publishedAccept;
void publishedWithdraw;
void publishedAuthorizationBlob;
void publishedActAs;
void publishedShardContractId;
void publishedContextCapTableId;
void publishedContextTransferAgent;

// ── The anchor's choices: builders, results and delivered terms ──────────────────────────────────────────────────

declare const publishedStakeholder: OcfEntityDataMap['stakeholder'];
declare const publishedIssuance: OcfEntityDataMap['stockIssuance'];
declare const publishedTransfer: OcfEntityDataMap['stockTransfer'];
declare const publishedIssuer: OcfIssuer;
declare const publishedRestated: StateRestatement;

const publishedInputs: BookInputs = {
  states: ['state-1'],
  epochs: ['epoch-1'],
  shards: ['shard-1'],
  records: [{ entityType: 'stakeholder', contractId: 'cid-1' }],
};
const publishedAnchor = { capTableContractId: 'anchor-1', transferAgent: 'ta::1220', inputs: publishedInputs };
const publishedUpdate: CapTableCommand = new CapTableUpdate(publishedAnchor)
  .create('stakeholder', publishedStakeholder)
  .stockTransfer({ transfer: publishedTransfer, resulting: [publishedIssuance], balance: null })
  .vestingSnapshot({ securityId: 'S-1', asOf: '2025-01-01', vested: '10' })
  .edit('issuer', publishedIssuer)
  .delete('stakeholder', 'SH-1')
  .setState(publishedRestated)
  .build();
// @ts-expect-error the issuer is written with the cap table, and only edited
new CapTableUpdate(publishedAnchor).create('issuer', publishedIssuer);
// @ts-expect-error a bundled stock event is written with its output issuances, never as a plain record
const publishedPlainTransfer: UpdateOperation = { kind: 'record', type: 'stockTransfer', data: publishedTransfer };
const publishedOperations: UpdateOperation[] = [
  { kind: 'freezeClass', stockClassId: 'CLS-A' },
  { kind: 'splitUnitsIssuance', splitId: 'SPLIT-1', issuanceId: 'ISS-1', mode: 'stated' },
  { kind: 'unfreezeClass', stockClassId: 'CLS-A' },
];
const publishedBuilt: CapTableCommand = buildUpdateCommand(
  { ...publishedAnchor, batchId: 'batch-1' },
  publishedOperations
);
const publishedWritten: BookWriteResult = readUpdateResult(publishedResponse, { capTableContractId: 'anchor-1' });
const publishedRecordRef: string | undefined = publishedWritten.records[0]?.entityType;
// @ts-expect-error a builder only builds: the register writer submits, under its lock and checks
void new CapTableUpdate(publishedAnchor).preSplitShard('00000000').execute();
// @ts-expect-error a restated state always states accelerated_since_snapshot
const publishedUnstated: StateRestatement = { ...publishedRestated, accelerated_since_snapshot: undefined };
// @ts-expect-error and whether the register ever chose an ID under its security
const publishedUnsure: StateRestatement = { ...publishedRestated, derived_ids: undefined };
const publishedPlaceHolds: CapTableCommand = buildPlaceHoldsCommand({
  ...publishedAnchor,
  holdType: 'REGISTER_SETTLEMENT',
  reference: 'T-1',
  date: '2025-06-02',
  reasonText: 'Trade T-1',
  lots: [{ security_id: 'S-1', quantity: '100', origin_issuance: 'cid-ISS' }],
});
const publishedHoldResults: PlaceHoldsResult = readPlaceHoldsResult(publishedResponse);
const publishedCancel: CapTableCommand = buildCancelHoldsCommand({
  ...publishedAnchor,
  date: '2025-06-02',
  holds: [{ security_id: 'S-1', hold_id: 'H-1', reason_text: 'released' }],
});
const publishedPurge: CapTableCommand = buildPurgeCommand({
  capTableContractId: 'anchor-1',
  systemOperator: 'so::1220',
  targets: [
    { kind: 'record', entityType: 'stakeholder', contractId: 'cid-1' },
    { kind: 'shard', contractId: 's-1' },
  ],
});

declare const publishedPlanState: StockSecurityState;
const publishedPlanned: PlannedDraw = register.planDraw({
  state: publishedPlanState,
  epochSplits: publishedSplits,
  settlementId: 'T-1',
  holdId: 'H-1',
  quantity: '750',
  sharePrice: { amount: '2', currency: 'USD' },
  customId: 'BUY-1',
  originIssuance: { contractId: 'cid-ISS', data: publishedIssuance },
  date: '2025-06-02',
  capTableId: 'test-1',
});
const publishedSettle: CapTableCommand = buildSettleCommand({
  ...publishedAnchor,
  settlementId: 'T-1',
  date: '2025-06-02',
  buyer: { kind: 'existing', contractId: 'cid-SH-B' },
  lots: [
    { kind: 'draw', lot: publishedPlanned.lot },
    { kind: 'cancel', hold: { security_id: 'S-2', hold_id: 'H-2', reason_text: 'undrawn' } },
  ],
});
const publishedTerms: DeliveredTerms = readSettleResult(publishedResponse);
const publishedFound: SettlementInTransaction[] = findSettleResults(publishedResponse.transaction);
const publishedFirstLot = publishedTerms.lots[0];
if (publishedFirstLot?.kind === 'draw') {
  const buyerState: string = publishedFirstLot.buyer_state;
  const balanceState: string | null = publishedFirstLot.balance_state;
  void buyerState;
  void balanceState;
}
const publishedViaClientUpdate: CapTableUpdate = new OcpClient({
  ledger: publishedLedger,
}).OpenCapTable.capTable.update(publishedAnchor);

void publishedUpdate;
void publishedPlainTransfer;
void publishedBuilt;
void publishedRecordRef;
void publishedUnstated;
void publishedUnsure;
void publishedPlaceHolds;
void publishedHoldResults;
void publishedCancel;
void publishedPurge;
void publishedSettle;
void publishedFound;
void publishedViaClientUpdate;

// ── Inputs, the writer, its check and the plan of a whole book ───────────────────────────────────────────────────

const publishedOperation: UpdateOperation = { kind: 'record', type: 'stakeholder', data: publishedStakeholder };
const publishedResolved: register.ResolvedInputs = register.resolveUpdateInputs(publishedIndex, [publishedOperation]);
const publishedResolvedInputs: BookInputs = publishedResolved.inputs;
const publishedMissing: register.MissingInput[] = publishedResolved.missing;

const publishedLocks: register.WriterLockProvider = new register.InProcessLockProvider();
const publishedWriter = new register.RegisterWriter({
  ledger: publishedLedger,
  index: publishedIndex,
  locks: publishedLocks,
  outcome: { timeoutMs: 60_000, pollMs: 500 },
});
const publishedViaClientWriter: register.RegisterWriter = new OcpClient({
  ledger: publishedLedger,
}).OpenCapTable.register.writer({ index: publishedIndex });
const publishedCommitted: Promise<register.RegisterCommitted<BookWriteResult>> = publishedWriter.update(
  [publishedOperation],
  { checks: { scope: 'partial' } }
);
// @ts-expect-error a check is configured or turned off with `false`
void publishedWriter.update([publishedOperation], { checks: true });
const publishedSubmitted: Promise<number> = publishedWriter
  .submit({ build: () => publishedPlaceHolds, decode: (response) => readPlaceHoldsResult(response).lots.length })
  .then((committed) => committed.result);
const publishedSession: Promise<number> = publishedWriter.session(async (session) => {
  await session.beginBatch('batch-1');
  await session.update([publishedOperation], { batchId: 'batch-1', checks: false });
  return (await session.endBatch('batch-1')).offset;
});
const publishedUnresolved: register.UnresolvedCommand | null = publishedWriter.unresolved();
const publishedReconciled: Promise<register.ReconcileResult> = publishedWriter.reconcile('absent');
const publishedOutcomeCode: string = OcpErrorCodes.OUTCOME_UNKNOWN;
declare const publishedCheckFailure: register.OcpBookUpdateError;
const publishedCheckRule: string | undefined = publishedCheckFailure.violations[0]?.rule;

const publishedPlan: register.BookPlan = register.planBook([publishedIssuer, publishedStakeholder], {
  maxUpdateBytes: 250_000,
});
const publishedPlannedUpdates: UpdateOperation[][] = publishedPlan.updates;
const publishedNaming: RegisterRecord[] = publishedIndex.recordsNaming('S-A1');
const publishedClassStates: number = publishedIndex.statesOfClass('CLS-A').length;

void publishedResolvedInputs;
void publishedMissing;
void publishedViaClientWriter;
void publishedCommitted;
void publishedSubmitted;
void publishedSession;
void publishedUnresolved;
void publishedReconciled;
void publishedOutcomeCode;
void publishedCheckRule;
void publishedPlannedUpdates;
void publishedNaming;
void publishedClassStates;
