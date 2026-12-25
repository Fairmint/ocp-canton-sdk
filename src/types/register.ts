/**
 * Native mirrors of the OpenCapTable-v36 register's ledger state.
 *
 * Each type keeps the Daml field names of its template or record in `Fairmint.OpenCapTable` (snake_case, as the native
 * OCF types do), so a reader can compare it with the ledger field by field. Decimals are canonical decimal
 * strings, dates are `YYYY-MM-DD`, Daml `Int`s are safe integers and a Daml `Optional` is `null` when absent. The
 * generated Daml types stay behind the package boundary; `src/register` holds the rules that operate on these.
 *
 * Source: https://github.com/Fairmint/open-captable-protocol-daml/blob/main/OpenCapTable-v36/daml/Fairmint/OpenCapTable
 */

import type {
  OcfCreatableEntityType,
  OcfDataTypeFor,
  OcfDeletableEntityType,
  OcfEditableEntityType,
  OcfEntityType,
} from '../functions/OpenCapTable/capTable/entityTypes';
import type { CommandWithDisclosedContracts } from './common';
import type {
  HoldType,
  Monetary,
  OcfObjectType,
  OcfStakeholder,
  OcfStockIssuance,
  SecurityExemption,
  Vesting,
} from './native';

/** The identity every register contract carries (`Fairmint.OpenCapTable.Types.Core.Context`). */
export interface RegisterContext {
  /** `<factory_id>-<n>-<t>`, from the factory's counter and the ledger time of the authorization in µs */
  cap_table_id: string;
  issuer: string;
  system_operator: string;
  transfer_agent: string;
}

/**
 * The namespaces of the hashes an `OcfIdShard` holds (`Fairmint.OpenCapTable.Ids.IdNamespace`, by its tag): OCF object
 * IDs, unique within their object type, and security IDs, unique across instruments.
 */
export type IdNamespace = 'object' | 'security';

/** What identifies an OCF object on the ledger (`ObjectKey`): IDs are unique within an object type, not across types. */
export interface OcfObjectKey {
  objectType: OcfObjectType;
  objectId: string;
}

/**
 * The fixed vocabulary of derived-ID roles (`Fairmint.OpenCapTable.Ids.DerivedRole`, by its tag). An event on a stock
 * lot derives each ID it writes from the lot's security ID and `seq` and the role.
 */
export type DerivedRole =
  | 'transfer'
  | 'hold'
  | 'hold_cancellation'
  | 'resulting_issuance'
  | 'resulting_security'
  | 'balance_issuance'
  | 'balance_security';

/** A split ratio: new shares per old share (`OcfRatio`). Both sides are positive on a recorded split. */
export interface SplitRatio {
  numerator: string;
  denominator: string;
}

/**
 * A hold open on a stock security (`OpenHold`). A `REGISTER_SETTLEMENT` hold puts some of the security's vested shares
 * on hold for one trade; a `STOP_TRANSFER` hold holds the whole security for a case or order.
 */
export interface OpenHold {
  /** The `TX_STOCK_HOLD` that placed it */
  hold_id: string;
  hold_type: HoldType;
  /** The settlement ID, or the stop's case or order reference */
  reference: string;
  /** The `TX_STOCK_HOLD`'s date */
  date: string;
  /** Positive for `REGISTER_SETTLEMENT`, `null` for `STOP_TRANSFER` */
  quantity: string | null;
  /** Whether a split or a correction changed the lot since: a void hold can only be canceled */
  void: boolean;
}

/** Set only on the buyer's lot that `CapTable_Settle` creates; the lot's next event clears it (`Delivery`). */
export interface Delivery {
  /** The settlement ID */
  reference: string;
  /** The stakeholder that delivered the shares */
  seller_stakeholder_id: string;
  /** The `TX_STOCK_TRANSFER` that delivered them */
  transfer_id: string;
}

/**
 * How a lot vests (`LotVesting`): fully vested, explicit OCF tranches sorted by date, or vesting terms whose
 * vested quantity is the TA's snapshot.
 */
export type LotVesting =
  { kind: 'none' } | { kind: 'tranches'; tranches: Vesting[] } | { kind: 'on_terms'; vesting_terms_id: string };

/**
 * The TA's record of how much of a lot on vesting terms has vested (`VestedSnapshot`): monotone, at most the quantity,
 * in the lot's current units.
 */
export interface VestedSnapshot {
  as_of: string;
  vested: string;
}

/** What ended a lot (`LotEnd`). */
export interface LotEnd {
  /** The stock event that consumed it */
  ended_by: OcfObjectKey;
  /** The security IDs of the issuances the event wrote, its resulting ones in order and then its balance */
  wrote: string[];
  /** Whether an acceleration was recorded on the lot after it ended, so reopening it takes a `correctLot` */
  accelerated_since: boolean;
}

/**
 * What the book holds of one stock issuance (the `StockLot` template), for as long as the issuance is on the book.
 * Every event on the security consumes the contract and creates its successor. An ended lot keeps its figures as they
 * were before the event that ended it.
 */
export interface StockLotState {
  context: RegisterContext;
  security_id: string;
  /** Its `TX_STOCK_ISSUANCE` */
  issuance_id: string;
  /** The stock event that wrote its issuance; `null` for a primary issuance */
  written_by: OcfObjectKey | null;
  stakeholder_id: string;
  stock_class_id: string;
  /** In the units of the splits it has applied */
  quantity: string;
  vesting: LotVesting;
  snapshot: VestedSnapshot | null;
  /** The date its quantity, tranches and snapshot are stated at */
  last_event_date: string;
  /** The class's splits it has applied: those dated on or before `last_event_date` */
  splits_applied: RecordedSplit[];
  /** With distinct references, void ones included; at most one `REGISTER_SETTLEMENT` */
  holds: OpenHold[];
  /** The date of the latest hold placement or cancellation on it; `null` before the first */
  hold_events_through: string | null;
  /** Whether a settlement hold was ever placed on it */
  settlement_history: boolean;
  delivery: Delivery | null;
  /** Changes so far, except of `references` alone. Holds and draws derive their IDs from it */
  seq: number;
  /** The records on the book that name its security, other than its issuance and the event that ended it */
  references: number;
  /** Those of them that result in the security, as the event in `written_by` does, which wrote it */
  also_from: OcfObjectKey[];
  /** `null` while the lot is outstanding */
  ended: LotEnd | null;
}

/** What ended a security that is no stock (`SecurityEnd`). */
export interface SecurityEnd {
  ended_by: OcfObjectKey;
  /** The event's date */
  date: string;
}

/**
 * What the book holds of one convertible, warrant or equity compensation issuance besides its record (the
 * `NonStockSecurity` template), for as long as the issuance is on the book. It states no quantity: a transfer, a
 * retraction, a conversion or a cancellation that names a balance ends it, and no other event does.
 */
export interface NonStockSecurityState {
  context: RegisterContext;
  security_id: string;
  issuance: OcfObjectKey;
  stakeholder_id: string;
  /** The event that names the security as a result or its balance; `null` for a primary issuance */
  written_by: OcfObjectKey | null;
  ended: SecurityEnd | null;
  /** The records on the book that name the security, other than its issuance */
  references: number;
}

/** A split recorded on a stock class (`RecordedSplit`). */
export interface RecordedSplit {
  /** The `TX_STOCK_CLASS_SPLIT` */
  split_id: string;
  date: string;
  ratio: SplitRatio;
}

/**
 * A stock class's recorded splits (the `StockClassSplits` template), kept apart from its `StockClass` so that a class
 * edit does not fail trades in flight.
 */
export interface StockClassSplitsState {
  context: RegisterContext;
  stock_class_id: string;
  /** In date order; splits on one date in the order they were recorded */
  splits: RecordedSplit[];
}

/** One cell of the partition of the claim-hash space by bit prefix (the `OcfIdShard` template). */
export interface OcfIdShardState {
  context: RegisterContext;
  /** Leading bits of the hashes it covers, as "0" and "1"; at least 8 */
  prefix: string;
  /** Claim hashes, each 64 lowercase hex characters */
  claimed: string[];
}

/**
 * The anchor's status (`CapTableStatus`): active; writing a batch, whose updates become visible together when it ends;
 * tearing down; closed.
 */
export type CapTableStatus = 'ACTIVE' | 'BATCHING' | 'TEARING_DOWN' | 'CLOSED';

/** What `deriveId` hashes: the event's security, its lot's `seq` before the event and the role. */
export interface DeriveIdInput {
  capTableId: string;
  securityId: string;
  /** The lot's `seq` before the event; a non-negative safe integer */
  seq: number;
  role: DerivedRole;
}

/** The outcome of a register rule the ledger evaluates to `Either Text a`: its value, or the ledger's refusal. */
export type RegisterResult<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly message: string };

// ===== Reader and key index =====

/** Where a register contract sits on the ledger: its contract, template and the offset that created it. */
export interface RegisterContractRef {
  contractId: string;
  /** As the Ledger API returns it (package-id form) */
  templateId: string;
  /** The offset of the transaction that created the contract */
  createdOffset: number;
}

/** A cap table's anchor (the `CapTable` template): its identity is the book's `Context`. */
export interface RegisterAnchor extends RegisterContractRef {
  status: CapTableStatus;
  /** The open batch's ID while the status is `BATCHING`, else `null` */
  batchId: string | null;
}

/** One OCF record of a book, keyed by its object type and ID. */
export type RegisterRecord = {
  [EntityType in OcfEntityType]: RegisterRecordOf<EntityType>;
}[OcfEntityType];

/** One OCF record of a given entity kind. */
export interface RegisterRecordOf<EntityType extends OcfEntityType> extends RegisterContractRef {
  entityType: EntityType;
  objectId: string;
  objectType: OcfObjectType;
  /** Every security ID the record names, as its `OcfObject` view lists them */
  securityIds: string[];
  /** The record as native OCF; `null` when the index was read with `retainPayloads: false` */
  data: OcfDataTypeFor<EntityType> | null;
}

/** An active `StockLot`: a stock issuance's lot, outstanding or ended. */
export interface RegisterLot extends RegisterContractRef {
  lot: StockLotState;
}

/** An active `NonStockSecurity`: a convertible, warrant or equity compensation security, outstanding or ended. */
export interface RegisterNonStock extends RegisterContractRef {
  security: NonStockSecurityState;
}

/** An active `StockClassSplits`: a class's recorded splits. */
export interface RegisterClassSplits extends RegisterContractRef {
  classSplits: StockClassSplitsState;
}

/** An active `OcfIdShard`: one cell of the partition of claimed IDs. */
export interface RegisterShard extends RegisterContractRef {
  shard: OcfIdShardState;
}

/** A contract the reader admitted, with the `Context` of the book it belongs to. */
export type AdmittedRegisterContract =
  | { readonly kind: 'anchor'; readonly context: RegisterContext; readonly contract: RegisterAnchor }
  | { readonly kind: 'record'; readonly context: RegisterContext; readonly contract: RegisterRecord }
  | { readonly kind: 'lot'; readonly context: RegisterContext; readonly contract: RegisterLot }
  | { readonly kind: 'nonStock'; readonly context: RegisterContext; readonly contract: RegisterNonStock }
  | { readonly kind: 'classSplits'; readonly context: RegisterContext; readonly contract: RegisterClassSplits }
  | { readonly kind: 'shard'; readonly context: RegisterContext; readonly contract: RegisterShard };

/**
 * Why the reader indexed a contract in no book. Any package can implement the reader interfaces with a copied view,
 * so the reader admits a contract only if every rule holds:
 *
 * - `invalid_event`: the created event is not a well-formed Ledger API created event.
 * - `wrong_package`: its package name is not `OpenCapTable-v36`.
 * - `unknown_template`: its module and entity are none of the register's templates.
 * - `invalid_payload`: its payload does not decode through its generated codec, or not to native types.
 * - `missing_view`, `invalid_view`: the matching `OcfObject` or `RegisterContract` view is absent, failed, or does not
 *   decode.
 * - `view_mismatch`: the view's `cap_table_id` (or a register contract's `kind` and `key`) differs from the payload.
 * - `wrong_signatories`: its signatories are not exactly the issuer, `system_operator` and TA of its `Context`, three
 *   distinct parties.
 * - `record_mismatch`: an OCF record's view names another object ID, object type or set of security IDs.
 * - `foreign_context`: its `cap_table_id` is a book's, but its parties are not that book's anchor's.
 * - `duplicate_anchor`: two anchors share its `cap_table_id`, so no book under it is trusted.
 */
export type RegisterRejectionReason =
  | 'invalid_event'
  | 'wrong_package'
  | 'unknown_template'
  | 'invalid_payload'
  | 'missing_view'
  | 'invalid_view'
  | 'view_mismatch'
  | 'wrong_signatories'
  | 'record_mismatch'
  | 'foreign_context'
  | 'duplicate_anchor';

/** A contract the reader read but indexed in no book. */
export interface RegisterRejectedContract {
  contractId: string;
  templateId: string | null;
  packageName: string | null;
  /** The cap table its payload or view names, when either is readable */
  capTableId: string | null;
  reason: RegisterRejectionReason;
  message: string;
}

/**
 * Something the reader noticed that does not stop it from indexing a contract:
 *
 * - `package_id`: a contract of a package ID other than the bundled one (an upgrade keeps the package name).
 * - `incomplete_reassignment`: a contract the snapshot shows mid-reassignment between synchronizers, left out.
 */
export interface RegisterReadWarning {
  kind: 'package_id' | 'incomplete_reassignment';
  contractId: string;
  templateId: string | null;
  message: string;
}

/**
 * Something the key index found wrong with a book. A genuine book has none: each one means a write outside the package
 * choices, a faulty writer, or a reader that cannot decode part of the book.
 */
export type RegisterIndexFlag =
  /** No anchor carries this `Context` */
  | { readonly kind: 'missing_anchor' }
  /** More than one anchor carries this `Context` */
  | { readonly kind: 'duplicate_anchor'; readonly contractIds: string[] }
  /** Two records of one object type share an object ID */
  | {
      readonly kind: 'duplicate_object_id';
      readonly objectType: OcfObjectType;
      readonly objectId: string;
      readonly contractIds: string[];
    }
  /** Two issuances, of any instruments, share a security ID */
  | { readonly kind: 'duplicate_security_id'; readonly securityId: string; readonly contractIds: string[] }
  /** More than one lot or other security contract for one security */
  | { readonly kind: 'duplicate_security'; readonly securityId: string; readonly contractIds: string[] }
  /** More than one list of splits for one class */
  | { readonly kind: 'duplicate_class_splits'; readonly stockClassId: string; readonly contractIds: string[] }
  /** Two shards cover overlapping parts of the claim-hash space (one prefix starts the other, or they are equal) */
  | { readonly kind: 'overlapping_shards'; readonly prefixes: [string, string]; readonly contractIds: [string, string] }
  /** The shards' prefixes leave part of the claim-hash space uncovered */
  | { readonly kind: 'incomplete_shard_partition'; readonly shardCount: number }
  /** A lot, or another security's contract, whose issuance is not on the book */
  | {
      readonly kind: 'missing_issuance';
      readonly securityId: string;
      readonly issuanceId: string;
      readonly contractId: string;
    }
  /** An issuance whose security has no lot, or no contract of the other instruments, on the book */
  | {
      readonly kind: 'missing_security';
      readonly securityId: string;
      readonly issuanceId: string;
      readonly contractId: string;
    }
  /** A lot whose `seq` is below the number of holds placed on its security, each of which raised it by one */
  | {
      readonly kind: 'seq_below_hold_records';
      readonly securityId: string;
      readonly seq: number;
      readonly holdRecords: number;
      readonly contractId: string;
    }
  /**
   * An outstanding lot whose applied splits are not its class's dated on or before its last event, because a split was
   * recorded, corrected or deleted behind it. Its next event is refused until a `correctLot` brings it up to date
   */
  | { readonly kind: 'stale_lot'; readonly securityId: string; readonly contractId: string }
  /** A contract signed by this book's three parties that the reader could not admit, so the book reads incomplete */
  | {
      readonly kind: 'unreadable_contract';
      readonly contractId: string;
      readonly templateId: string | null;
      readonly reason: RegisterRejectionReason;
      readonly message: string;
    };

/** A Ledger API created event, as the active contract set and ledger-effects transactions deliver it. */
export interface RegisterCreatedEvent {
  contractId: string;
  templateId: string;
  packageName?: string;
  createArgument: unknown;
  signatories: readonly string[];
  /** The offset of the transaction that created the contract */
  offset: number;
  interfaceViews?: ReadonlyArray<{
    interfaceId: string;
    viewStatus?: { code: number; message?: string };
    viewValue?: unknown;
  }>;
}

/**
 * A ledger-effects transaction, read with the reader's event format (both reader interfaces, views included), whose
 * created and consumed contracts `register.RegisterIndex.applyTransaction` applies. The Ledger API client's
 * `SubmitAndWaitForTransactionResponse['transaction']` is one.
 */
export interface RegisterTransaction {
  offset: number;
  updateId?: string;
  events: ReadonlyArray<
    | { CreatedEvent: RegisterCreatedEvent }
    | { ArchivedEvent: { contractId: string } }
    | { ExercisedEvent: { contractId: string; consuming: boolean } }
  >;
}

/** What applying a transaction changed in a key index. */
export interface RegisterTransactionResult {
  /** False when the transaction's offset is not after the index's, so it was already applied */
  applied: boolean;
  /** Contracts of this book the transaction created and the index admitted */
  created: number;
  /** Contracts of this book the transaction consumed */
  consumed: number;
  /** Contracts of this book's cap table the transaction created that the index did not admit */
  rejected: RegisterRejectedContract[];
}

// ===== Anchor choices =====
//
// The arguments and results of the `CapTable` anchor's choices (`CapTable.daml`, `Update.daml`, `Holds.daml`). Daml records the choices take or return keep their Daml field names; the SDK's own envelopes around
// them (operation kinds, builder parameters) are camelCase. Contract IDs are strings.

/**
 * A built anchor command, ready to submit as `actAs`. Every anchor choice has one controller and fetches only contracts
 * its controller signs, so none is disclosed.
 */
export interface CapTableCommand extends CommandWithDisclosedContracts {
  /** The choice's controller: the transfer agent, or `system_operator` for a purge, close or removal */
  readonly actAs: string[];
}

/** An OCF record contract of a book (`OcfRecordCid`): its entity kind names the template. */
export interface RegisterRecordRef {
  entityType: OcfEntityType;
  contractId: string;
}

/**
 * The existing contracts a write reads or changes (`Book.BookInputs`). Operations name everything else by OCF ID, and
 * the ledger fetches each contract here by its template and checks it belongs to the cap table.
 */
export interface BookInputs {
  /** `StockLot`s the write changes or reads */
  lots: string[];
  /** `NonStockSecurity` contracts of the other securities its records name */
  nonStock: string[];
  /** `StockClassSplits` of the classes whose lots or splits the write touches */
  classSplits: string[];
  /** The `OcfIdShard`s that cover the IDs the write claims or releases */
  shards: string[];
  /** OCF records the write's references point at, and the records a correction edits, deletes or reads */
  records: RegisterRecordRef[];
}

/** The stock events that write issuances: each consumes its sources' lots and creates its outputs' in one operation. */
export type StockEventWithOutputs =
  | 'stockTransfer'
  | 'stockCancellation'
  | 'stockRepurchase'
  | 'stockConversion'
  | 'stockReissuance'
  | 'stockConsolidation';

/**
 * Writes an OCF record (`UpdateCreate`). A stock event ends the lots it is on and writes `outputs`, the issuances it
 * names: its resulting ones in its order, then its balance. Leave out one the book is not to hold. No other record has
 * outputs. The issuer is written with the cap table and the hold pair by the hold choices.
 */
export type CreateOperation = {
  [EntityType in OcfCreatableEntityType]: {
    kind: 'create';
    type: EntityType;
    data: OcfDataTypeFor<EntityType>;
  } & (EntityType extends StockEventWithOutputs ? { outputs?: readonly OcfStockIssuance[] } : { outputs?: undefined });
}[OcfCreatableEntityType];

/** Replaces a record (among the inputs) under its type and OCF ID (`UpdateEdit`). */
export type EditOperation = {
  [EntityType in OcfEditableEntityType]: { kind: 'edit'; type: EntityType; data: OcfDataTypeFor<EntityType> };
}[OcfEditableEntityType];

/**
 * Deletes a record (among the inputs) and releases its IDs (`UpdateDelete`). Deleting a stock event reopens the lots it
 * ended; delete what it wrote after it, in the same update.
 */
export interface DeleteOperation {
  kind: 'delete';
  type: OcfDeletableEntityType;
  objectId: string;
}

/**
 * What the TA states of a lot (`LotCorrection`), in the units of the splits on or before `last_event_date`. Its
 * quantity, holder and class are always its issuance's, brought through those splits.
 */
export interface LotCorrection {
  security_id: string;
  /** Not before the issuance. A lot on hold keeps its own */
  last_event_date: string;
  /** Of the kind the issuance gives; `null` for exactly what the issuance gives */
  vesting: LotVesting | null;
  /** Only on vesting terms */
  snapshot: VestedSnapshot | null;
}

/** States a lot's vesting and last event date, and brings it up to its class's splits (`UpdateCorrectLot`). */
export interface CorrectLotOperation {
  kind: 'correctLot';
  lot: LotCorrection;
}

/** The TA's vested quantity of a lot on vesting terms as of a date (`UpdateVestingSnapshot`). Monotone. */
export interface VestingSnapshotOperation {
  kind: 'vestingSnapshot';
  securityId: string;
  /** `YYYY-MM-DD` */
  asOf: string;
  vested: string;
}

/** Splits an ID shard by its next bit, ahead of a large book's replication (`UpdateSplitShard`). */
export interface SplitShardOperation {
  kind: 'splitShard';
  /** The shard's prefix: at least 8 bits, as "0" and "1" */
  prefix: string;
}

/**
 * One operation of a `CapTable_Update` (`Update.UpdateOperation`). The operations run in order on one working set, so a
 * later one sees what earlier ones wrote; the references they make are checked after the last one.
 */
export type UpdateOperation =
  | CreateOperation
  | EditOperation
  | DeleteOperation
  | CorrectLotOperation
  | VestingSnapshotOperation
  | SplitShardOperation;

/** An operation's discriminant. */
export type UpdateOperationKind = UpdateOperation['kind'];

/** A lot to place one hold on (`Holds.PlaceHoldLot`). */
export interface PlaceHoldLot {
  security_id: string;
  /** `REGISTER_SETTLEMENT`: positive and at most the lot's vested shares; absent for `STOP_TRANSFER` */
  quantity?: string | null;
  /** The security's `TX_STOCK_ISSUANCE` contract */
  issuance_cid: string;
}

/** A whole hold to cancel, current or void, settlement or stop (`Holds.CancelHold`). */
export interface CancelHold {
  security_id: string;
  hold_id: string;
  reason_text: string;
}

/** A draw of shares on hold under a settlement (`Holds.DrawLot`); {@link PlannedDraw} computes one. */
export interface DrawLot {
  security_id: string;
  /** The lot's `REGISTER_SETTLEMENT` hold under the settlement */
  hold_id: string;
  /** Shares drawn: positive, at most the hold's quantity */
  quantity: string;
  /** The buyer's issuance's custom ID */
  custom_id: string;
  /** Price per share, in the trade's currency */
  share_price: Monetary;
  /** The share price times the quantity, rounded half-even at scale 10, in the share price's currency */
  buyer_cost_basis: Monetary;
  /** The issuance's cost basis times remaining / quantity, floored; `null` if it has none or nothing remains */
  balance_cost_basis: Monetary | null;
  /** A lot on vesting terms: the balance's remaining vesting as explicit tranches; otherwise empty */
  balance_vestings: Vesting[];
  /** The lot's `TX_STOCK_ISSUANCE` contract */
  issuance_cid: string;
}

/** One lot of a settlement: a draw, or the cancellation of a hold the trade does not draw (`Holds.SettleLot`). */
export type SettleLot = { kind: 'draw'; lot: DrawLot } | { kind: 'cancel'; hold: CancelHold };

/** The buyer's stakeholder: an existing record, or a new one the settlement creates and claims (`Holds.SettleBuyer`). */
export type SettleBuyer = { kind: 'existing'; contractId: string } | { kind: 'new'; stakeholder: OcfStakeholder };

/** A contract `CapTable_Purge` archives (`CapTable.PurgeTarget`). */
export type PurgeTarget =
  | { kind: 'record'; entityType: OcfEntityType; contractId: string }
  | { kind: 'lot' | 'nonStock' | 'classSplits' | 'shard'; contractId: string };

/** An OCF record a write created: its entity kind and object ID identify it, its contract is new. */
export interface CreatedRecord extends RegisterRecordRef {
  objectId: string;
}

/** What a write created (`Book.BookResult`), each in key order. */
export interface BookWriteResult {
  /** The OCF records created */
  records: readonly CreatedRecord[];
  /** The stock lots created, by security ID */
  lots: ReadonlyMap<string, string>;
  /** The other securities' contracts created, by security ID */
  nonStock: ReadonlyMap<string, string>;
  /** The classes' split lists created, by stock class ID */
  classSplits: ReadonlyMap<string, string>;
  /** The ID shards created, by prefix */
  shards: ReadonlyMap<string, string>;
}

/** Debugging metadata of one queued operation of a `CapTable_Update`. */
export interface CapTableOperationMeta {
  /** The operation's position in the update */
  index: number;
  kind: UpdateOperationKind;
  /** The OCF entity kind the operation writes, when it writes one */
  entityType?: OcfEntityType;
  /** The OCF object ID it writes or deletes, or the shard prefix it splits */
  id?: string;
  /** The security it is on */
  securityId?: string;
}

/** The settlement hold a stop canceled (`Holds.CanceledSettlementHold`). */
export interface CanceledSettlementHold {
  hold_id: string;
  reference: string;
  hold_cancellation_id: string;
}

/** One placed hold (`Holds.PlaceHoldResult`). */
export interface PlaceHoldResult {
  hold_id: string;
  security_id: string;
  stakeholder_id: string;
  stock_class_id: string;
  /** `REGISTER_SETTLEMENT`: the issuance's legends, for the desk's restriction-bucket check; else empty */
  stock_legend_ids: string[];
  /** `REGISTER_SETTLEMENT`: the issuance's exemptions; else empty */
  security_law_exemptions: SecurityExemption[];
  /** `STOP_TRANSFER`: the settlement hold it canceled, so the TA releases that trade; else `null` */
  canceled_settlement_hold: CanceledSettlementHold | null;
  /** The security's new lot contract */
  lot: string;
}

/** What `CapTable_PlaceHolds` did (`PlaceHoldsResult`). */
export interface PlaceHoldsResult {
  /** One placed hold per lot, in the lots' order */
  lots: PlaceHoldResult[];
  /** Every contract the write created */
  created: BookWriteResult;
}

/** One canceled hold (`Holds.CancelHoldResult`). */
export interface CancelHoldResult {
  security_id: string;
  hold_id: string;
  hold_cancellation_id: string;
}

/** What `CapTable_CancelHolds` did (`CapTable_CancelHoldsResult`). */
export interface CancelHoldsResult {
  canceled: CancelHoldResult[];
  /** Every contract the write created: the lots and the hold cancellation records */
  created: BookWriteResult;
}

/** A drawn lot's delivered terms (`SettleDrawResult`). */
export interface DeliveredDraw {
  kind: 'draw';
  security_id: string;
  hold_id: string;
  quantity: string;
  share_price: Monetary;
  transfer_id: string;
  buyer_issuance_id: string;
  buyer_security_id: string;
  /** The buyer's new lot, carrying the delivery record */
  buyer_lot: string;
  balance_issuance_id: string | null;
  balance_security_id: string | null;
  balance_lot: string | null;
  /** The seller's issuance's legends and exemptions, copied to the buyer's issuance */
  stock_legend_ids: string[];
  security_law_exemptions: SecurityExemption[];
}

/** A hold the settlement canceled (`SettleCancelResult`). */
export interface DeliveredCancel {
  kind: 'cancel';
  security_id: string;
  hold_id: string;
  hold_cancellation_id: string;
  /** The security's new lot contract */
  lot: string;
}

/** One lot of a settlement's result. */
export type DeliveredLot = DeliveredDraw | DeliveredCancel;

/**
 * The delivered terms of one `CapTable_Settle` (`Holds.SettleResult`), which the desk checks against the accepted terms
 * before it pays. There is no delivery proof: these terms, in the settling transaction, are the record of delivery.
 */
export interface DeliveredTerms {
  context: RegisterContext;
  settlement_id: string;
  seller_stakeholder_id: string;
  buyer_stakeholder_id: string;
  stock_class_id: string;
  /** In the order the settlement named the lots */
  lots: DeliveredLot[];
  /** Total quantity delivered */
  quantity: string;
  /** Every contract the settlement created, the drawn lots it ended included */
  created: BookWriteResult;
}

/** A ledger-effects transaction's events, as `submitAndWaitForTransaction` and the update reads return them. */
export interface LedgerEffectsTransaction {
  readonly updateId?: string;
  readonly events: readonly unknown[];
}

/** One `CapTable_Settle` exercised on an OpenCapTable-v36 anchor in a transaction, with its delivered terms. */
export interface SettlementInTransaction {
  /** The anchor the settlement was exercised on */
  capTableContractId: string;
  templateId: string;
  /** The exercised event's node in the transaction, when the event carries one */
  nodeId: number | null;
  terms: DeliveredTerms;
}

/** What `register.planDraw` needs to draw one lot under a settlement. */
export interface PlanDrawInput {
  /** The lot, as the book holds it (splits are applied to it here) */
  lot: StockLotState;
  /** The splits recorded on the lot's class */
  splits: readonly RecordedSplit[];
  /** The settlement ID: the hold's reference */
  settlementId: string;
  /** The lot's `REGISTER_SETTLEMENT` hold under the settlement */
  holdId: string;
  /** Shares to draw */
  quantity: string;
  /** Price per share, in the trade's currency */
  sharePrice: Monetary;
  /** The buyer's issuance's custom ID */
  customId: string;
  /** The lot's `TX_STOCK_ISSUANCE`: its contract and its OCF data */
  issuance: { contractId: string; data: OcfStockIssuance };
  /** The settlement's date, the ledger date it is submitted on (`YYYY-MM-DD`) */
  date: string;
  capTableId: string;
  /** A lot on vesting terms: the balance's remaining vesting as explicit tranches; omit for any other lot */
  balanceVestings?: readonly Vesting[];
}

/** The seller's balance a partial draw leaves. */
export interface PlannedBalance {
  quantity: string;
  /** The issuance's price per share, divided by the splits between its date and the draw */
  share_price: Monetary;
  cost_basis: Monetary | null;
  /** The balance issuance's tranches: computed by the ledger for a tranche lot, the caller's for a lot on terms */
  vestings: Vesting[];
}

/** A drawn lot's delivered terms before the settlement commits: all but the new lots' contract IDs. */
export type ExpectedDeliveredDraw = Omit<DeliveredDraw, 'buyer_lot' | 'balance_lot'>;

/** One planned draw: the lot to settle and what the settlement will deliver for it. */
export interface PlannedDraw {
  /** The `SettleDraw` lot for `CapTable_Settle`, or the desk choice that calls it */
  lot: DrawLot;
  /** The delivered terms the settlement's result will carry for the lot */
  delivered: ExpectedDeliveredDraw;
  /** The seller's stakeholder and the class, which every draw of one settlement shares */
  seller_stakeholder_id: string;
  stock_class_id: string;
  /** The seller's balance when shares remain, else `null` */
  balance: PlannedBalance | null;
}
