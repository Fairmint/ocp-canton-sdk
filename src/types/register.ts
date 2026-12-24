/**
 * Native mirrors of the OpenCapTable-v36 register's ledger state.
 *
 * Each type keeps the Daml field names of its template or record in `Fairmint.OpenCapTable.State` (snake_case, as
 * the native OCF types do), so a reader can compare it with the ledger field by field. Decimals are canonical decimal
 * strings, dates are `YYYY-MM-DD`, Daml `Int`s are safe integers and a Daml `Optional` is `null` when absent. The
 * generated Daml types stay behind the package boundary; `src/register` holds the rules that operate on these.
 *
 * Source: https://github.com/Fairmint/open-captable-protocol-daml/blob/main/OpenCapTable-v36/daml/Fairmint/OpenCapTable/State.daml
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
  OcfStockCancellation,
  OcfStockConsolidation,
  OcfStockConversion,
  OcfStockIssuance,
  OcfStockReissuance,
  OcfStockRepurchase,
  OcfStockTransfer,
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
 * The namespaces of the hashes an `OcfIdShard` holds (`Fairmint.OpenCapTable.Ids.IdNamespace`, by its tag). Writers
 * claim only OCF object IDs, unique within their object type, and security IDs, unique across instruments. The rest are
 * the register's own marks:
 *
 * - `hold_history`, `settlement_history`, `class_settlement_history`: a security that ever carried a hold, one that
 *   ever carried a settlement hold, a class whose lots did
 * - `hold_history_end`: the end of a state with hold history by a record a correction may delete
 * - `split_scaled`, `split_stated`, `split_offset`: how a record's units were settled for a split, and at which offset
 * - `unwritten_balance`, `unwritten_output`: a balance or a resulting security a stock event names without writing it
 * - `written_output`, `retired_output`: a security a stock event wrote under a writer-chosen issuance ID, and one of
 *   those whose issuance a correction deleted while the event stayed
 */
export type IdNamespace =
  | 'object'
  | 'security'
  | 'hold_history'
  | 'hold_history_end'
  | 'settlement_history'
  | 'class_settlement_history'
  | 'split_scaled'
  | 'split_stated'
  | 'split_offset'
  | 'unwritten_balance'
  | 'written_output'
  | 'retired_output'
  | 'unwritten_output';

/** What identifies an OCF object on the ledger (`ObjectKey`): IDs are unique within an object type, not across types. */
export interface OcfObjectKey {
  objectType: OcfObjectType;
  objectId: string;
}

/**
 * The fixed vocabulary of derived-ID roles (`Fairmint.OpenCapTable.Ids.DerivedRole`, by its tag). An event on a stock
 * security's state derives each ID it writes from the state's security ID and `seq`, the role and an index.
 */
export type DerivedRole =
  | 'event'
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
  /** The class's splits dated on or before the hold's date that its quantity reflects */
  split_epoch: number;
  /** Positive for `REGISTER_SETTLEMENT`, `null` for `STOP_TRANSFER` */
  quantity: string | null;
}

/** Set only on the buyer's state that `CapTable_Settle` creates; every successor clears it (`Delivery`). */
export interface Delivery {
  /** The settlement ID */
  reference: string;
  /** The stakeholder that delivered the shares */
  seller_stakeholder_id: string;
  /** The `TX_STOCK_TRANSFER` that delivered them */
  transfer_id: string;
}

/**
 * How a security vests (`StockVesting`): fully vested, explicit OCF tranches sorted by date, or vesting terms whose
 * vested quantity is the TA's snapshot.
 */
export type StockVesting =
  { kind: 'none' } | { kind: 'tranches'; tranches: Vesting[] } | { kind: 'on_terms'; vesting_terms_id: string };

/**
 * The TA's record of how much of a security on vesting terms has vested (`VestedSnapshot`): monotone, at most the
 * quantity, in the security's current units.
 */
export interface VestedSnapshot {
  as_of: string;
  vested: string;
}

/**
 * The one consumable state of an outstanding stock security (the `StockSecurity` template). Every event on the
 * security consumes it and creates at most one successor; it names a stakeholder, never a holder party.
 */
export interface StockSecurityState {
  context: RegisterContext;
  security_id: string;
  issue_date: string;
  /** The date its quantity, tranches and snapshot are stated at; acceptances and vesting starts and events do not move it */
  last_event_date: string;
  /** The `TX_STOCK_ISSUANCE` that created this security */
  origin_transaction_id: string;
  /** Never negative, in the units of the splits the state has applied */
  quantity: string;
  /** Security-level events so far */
  seq: number;
  /** The class's splits dated on or before `last_event_date` */
  split_epoch: number;
  stakeholder_id: string;
  stock_class_id: string;
  vesting: StockVesting;
  /** With distinct references, voided ones included; at most one `REGISTER_SETTLEMENT` */
  holds: OpenHold[];
  delivery: Delivery | null;
  snapshot: VestedSnapshot | null;
  /** On vesting terms: shares accelerated since the snapshot, which bound later accelerations until the next one */
  accelerated_since_snapshot: string | null;
  /** Whether an event derived an ID from this security, which a reissue under the same security ID would derive again */
  derived_ids: boolean;
  /** The date of the latest hold placement or cancellation on it; `null` before the first */
  hold_events_through: string | null;
  /** Whether a settlement hold was ever placed on it */
  settlement_history: boolean;
}

/** A split recorded on a class's epoch (`RecordedSplit`). */
export interface RecordedSplit {
  /** The `TX_STOCK_CLASS_SPLIT` */
  split_id: string;
  date: string;
  ratio: SplitRatio;
  /** Its place in the order the class's splits were recorded, which the date order alone cannot tell */
  recorded: number;
}

/**
 * The window of a split being recorded (`SplitWindow`): from the split's record until its class unfreezes. Records of
 * the class dated on or after the split that exist while it is open were written before the split.
 */
export interface SplitWindow {
  split_id: string;
  /** True once a record's units were settled for the split; the split can then no longer be withdrawn */
  converted: boolean;
}

/**
 * A class's split list and freeze flag (the `StockClassEpoch` template), kept apart from its `StockClass` so that a
 * class edit does not fail trades in flight.
 */
export interface StockClassEpochState {
  context: RegisterContext;
  stock_class_id: string;
  frozen: boolean;
  /** In date order; splits on one date in the order they were recorded */
  splits: RecordedSplit[];
  /** The split whose window is open; only a frozen class has one */
  split_window: SplitWindow | null;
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

/** What `deriveId` hashes: the event's security, the state's `seq` before the event, the role and an index. */
export interface DeriveIdInput {
  capTableId: string;
  securityId: string;
  /** The state's `seq` before the event; a non-negative safe integer */
  seq: number;
  role: DerivedRole;
  /** The output's position for the resulting roles, otherwise 0; a non-negative safe integer */
  index: number;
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

/** An active `StockSecurity`: the one consumable state of an outstanding stock security. */
export interface RegisterState extends RegisterContractRef {
  state: StockSecurityState;
}

/** An active `StockClassEpoch`: a class's split list and freeze flag. */
export interface RegisterEpoch extends RegisterContractRef {
  epoch: StockClassEpochState;
}

/** An active `OcfIdShard`: one cell of the partition of claimed IDs. */
export interface RegisterShard extends RegisterContractRef {
  shard: OcfIdShardState;
}

/** A hold open on a security, with whether a split dated on or before the read date voids it. */
export interface RegisterOpenHold extends OpenHold {
  voided: boolean;
}

/** A contract the reader admitted, with the `Context` of the book it belongs to. */
export type AdmittedRegisterContract =
  | { readonly kind: 'anchor'; readonly context: RegisterContext; readonly contract: RegisterAnchor }
  | { readonly kind: 'record'; readonly context: RegisterContext; readonly contract: RegisterRecord }
  | { readonly kind: 'state'; readonly context: RegisterContext; readonly contract: RegisterState }
  | { readonly kind: 'epoch'; readonly context: RegisterContext; readonly contract: RegisterEpoch }
  | { readonly kind: 'shard'; readonly context: RegisterContext; readonly contract: RegisterShard };

/**
 * Why the reader indexed a contract in no book. Any package can implement the reader interfaces with a copied view,
 * so the reader admits a contract only if every rule holds:
 *
 * - `invalid_event`: the created event is not a well-formed Ledger API created event.
 * - `wrong_package`: its package name is not `OpenCapTable-v36`.
 * - `unknown_template`: its module and entity are none of the register's 55 templates.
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
  /** More than one active state for one security */
  | { readonly kind: 'duplicate_state'; readonly securityId: string; readonly contractIds: string[] }
  /** More than one epoch for one class */
  | { readonly kind: 'duplicate_epoch'; readonly stockClassId: string; readonly contractIds: string[] }
  /** Two shards cover overlapping parts of the claim-hash space (one prefix starts the other, or they are equal) */
  | { readonly kind: 'overlapping_shards'; readonly prefixes: [string, string]; readonly contractIds: [string, string] }
  /** The shards' prefixes leave part of the claim-hash space uncovered */
  | { readonly kind: 'incomplete_shard_partition'; readonly shardCount: number }
  /** A state whose `origin_transaction_id` names no stock issuance on the book */
  | {
      readonly kind: 'missing_origin';
      readonly securityId: string;
      readonly originTransactionId: string;
      readonly contractId: string;
    }
  /** A state whose `seq` is below the number of holds placed on its security, each of which raised it by one */
  | {
      readonly kind: 'seq_below_hold_records';
      readonly securityId: string;
      readonly seq: number;
      readonly holdRecords: number;
      readonly contractId: string;
    }
  /**
   * A lot that has not taken every split of its class dated on or before its last event, so its next event is refused.
   * It is to be settled for the split (`splitUnitsState`) before its class is unfrozen
   */
  | {
      readonly kind: 'stale_split_epoch';
      readonly securityId: string;
      readonly splitEpoch: number;
      /** The number of splits it should have taken */
      readonly expectedSplitEpoch: number;
      readonly contractId: string;
    }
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
// The arguments and results of the `CapTable` anchor's choices (`CapTable.daml`, `Update.daml`, `Apply.daml`,
// `Restate.daml`, `Holds.daml`). Daml records the choices take or return keep their Daml field names; the SDK's own envelopes around
// them (operation kinds, builder parameters) are camelCase. Contract IDs are strings.

/**
 * A built anchor command, ready to submit as `actAs`. Every anchor choice has one controller and fetches only contracts
 * its controller signs, so none is disclosed.
 */
export interface CapTableCommand extends CommandWithDisclosedContracts {
  /** The choice's controller: the transfer agent, or `system_operator` for `CapTable_Purge` and `CapTable_Close` */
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
  /** `StockSecurity` states the write consumes or reads */
  states: string[];
  /** `StockClassEpoch`s of the classes whose stock states, splits or quantity-carrying records the write touches */
  epochs: string[];
  /** The `OcfIdShard`s that cover the IDs the write claims or releases and the marks it reads or writes */
  shards: string[];
  /** OCF records the write's references point at, and the records a correction edits, deletes or reads */
  records: RegisterRecordRef[];
}

/**
 * The stock events an update writes only with their output issuances, so each consumes its source's state and
 * creates its outputs atomically. None is ever written as a plain record.
 */
export type BundledStockEventEntityType =
  | 'stockTransfer'
  | 'stockCancellation'
  | 'stockRepurchase'
  | 'stockConversion'
  | 'stockReissuance'
  | 'stockConsolidation';

/**
 * The entity kinds an update writes as a plain record (`ApplyRecord`): every kind but the issuer (written with
 * the cap table, edited by an `edit` operation), the hold pair (the hold choices write it) and the bundled stock events.
 */
export type CreateRecordEntityType = Exclude<OcfCreatableEntityType, BundledStockEventEntityType>;

/** A plain OCF record: definitions, issuances, class- and plan-level records and events. */
export type CreateRecordOperation = {
  [EntityType in CreateRecordEntityType]: { kind: 'record'; type: EntityType; data: OcfDataTypeFor<EntityType> };
}[CreateRecordEntityType];

/** A stock transfer with its resulting issuances, in the transfer's order, and its balance when shares remain. */
export interface CreateStockTransferOperation {
  kind: 'stockTransfer';
  transfer: OcfStockTransfer;
  resulting: OcfStockIssuance[];
  balance?: OcfStockIssuance | null;
}

/** A stock cancellation, with its balance when shares remain. */
export interface CreateStockCancellationOperation {
  kind: 'stockCancellation';
  cancellation: OcfStockCancellation;
  balance?: OcfStockIssuance | null;
}

/** A stock repurchase, with its balance when shares remain. */
export interface CreateStockRepurchaseOperation {
  kind: 'stockRepurchase';
  repurchase: OcfStockRepurchase;
  balance?: OcfStockIssuance | null;
}

/** A stock conversion with the stock issuances it results in, in its order, and its balance when shares remain. */
export interface CreateStockConversionOperation {
  kind: 'stockConversion';
  conversion: OcfStockConversion;
  resulting: OcfStockIssuance[];
  balance?: OcfStockIssuance | null;
}

/** A stock reissuance of a whole security, with the stock issuances it results in, in its order. */
export interface CreateStockReissuanceOperation {
  kind: 'stockReissuance';
  reissuance: OcfStockReissuance;
  resulting: OcfStockIssuance[];
}

/** A stock consolidation of any number of securities, with its one resulting issuance. */
export interface CreateStockConsolidationOperation {
  kind: 'stockConsolidation';
  consolidation: OcfStockConsolidation;
  resultingIssuance: OcfStockIssuance;
}

/** The TA's vested quantity of a security on vesting terms as of a date (`ApplyVestingSnapshot`). Monotone. */
export interface CreateVestingSnapshotOperation {
  kind: 'vestingSnapshot';
  securityId: string;
  /** `YYYY-MM-DD` */
  asOf: string;
  vested: string;
}

/** Splits an ID shard by its next bit, ahead of a large book's replication (`ApplyPreSplitShard`). */
export interface CreatePreSplitShardOperation {
  kind: 'preSplitShard';
  /** The shard's prefix: at least 8 bits, as "0" and "1" */
  prefix: string;
}

/** A create: a new record, or a stock event with the records it bundles (`Apply.ApplyOperation`). */
export type CreateOperation =
  | CreateRecordOperation
  | CreateStockTransferOperation
  | CreateStockCancellationOperation
  | CreateStockRepurchaseOperation
  | CreateStockConversionOperation
  | CreateStockReissuanceOperation
  | CreateStockConsolidationOperation
  | CreateVestingSnapshotOperation
  | CreatePreSplitShardOperation;

/**
 * A stock state as a correction sets it (`Restate.StateRestatement`), in the units of the splits on or before its
 * `last_event_date`.
 */
export interface StateRestatement {
  security_id: string;
  issue_date: string;
  last_event_date: string;
  origin_transaction_id: string;
  quantity: string;
  stakeholder_id: string;
  stock_class_id: string;
  vesting: StockVesting;
  snapshot: VestedSnapshot | null;
  /**
   * Always stated, as the snapshot it adds to is: the shares of a lot on vesting terms accelerated since the snapshot,
   * which bound later accelerations; `null` for none.
   */
  accelerated_since_snapshot: string | null;
  /**
   * Whether the register ever chose an ID under this security: a settlement hold, a delivery, or an event written
   * under the ID it derives. A recreated security with `true` never has its security ID released, so no later security
   * derives the same IDs again. Where the ledger's history does not say, state `true` and give the security that
   * replaces it a new security ID. A successor keeps its state's own, whatever this says.
   */
  derived_ids: boolean;
  /**
   * Only to recreate the state of a security whose consuming record the update deletes: it must exceed every `seq` the
   * security ever used, that of the event that ended it included, read from the ledger (exactly one past the ended
   * state's for a security ever held). Omitted (or `null`) for the successor of an active state.
   */
  seq?: number | null;
  /** Only with a `seq`, for a security ever held: the ended state's `hold_events_through` */
  hold_events_through?: string | null;
}

/** Whether a record dated on or after a split and written before it is in pre-split units (scaled) or already stated in post-split ones. */
export type SplitMode = 'scaled' | 'stated';

/**
 * Settles a lineage root for a split in its window (`SplitUnitsIssuance`): a primary stock issuance, or one a register
 * choice wrote (`writtenBy`), dated on or after the split.
 */
export interface SplitUnitsIssuanceOperation {
  kind: 'splitUnitsIssuance';
  splitId: string;
  issuanceId: string;
  mode: SplitMode;
  /** For an issuance under a derived ID: the event that wrote it and the `seq` its first source had then */
  writtenBy?: { event: OcfObjectKey; sourceSeq: number } | null;
}

/** Settles a stock event with its outputs in the split's class (`SplitUnitsEvent`), as its sources were settled. */
export interface SplitUnitsEventOperation {
  kind: 'splitUnitsEvent';
  splitId: string;
  event: OcfObjectKey;
  /** The issuance of each security the event consumed or is on, in order */
  originIssuanceIds: string[];
  /** The offset each origin was scaled at, in the same order: `0` for one dated before the split or stated */
  originOffsets: string[];
  /** The issuances in the class the event wrote, resulting ones in order, then its balance */
  outputIssuanceIds: string[];
}

/** Settles a closed settlement hold's record (`SplitUnitsHold`). */
export interface SplitUnitsHoldOperation {
  kind: 'splitUnitsHold';
  splitId: string;
  holdId: string;
  originIssuanceId: string;
  /** The offset its origin was scaled at */
  originOffset: string;
}

/** Brings a state the split left stale, and its open holds, into the split's units (`SplitUnitsState`). */
export interface SplitUnitsStateOperation {
  kind: 'splitUnitsState';
  splitId: string;
  securityId: string;
  /** The offset its origin issuance was scaled at, in pre-split units; `0` for one dated before the split or stated */
  offset: string;
}

/** An edit of a record (among the inputs) under its type and OCF ID (`RestateEdit`). */
export type EditOperation = {
  [EntityType in OcfEditableEntityType]: { kind: 'edit'; type: EntityType; data: OcfDataTypeFor<EntityType> };
}[OcfEditableEntityType];

/** A correction of what the book holds (`Restate.RestateOperation`). */
export type CorrectOperation =
  | EditOperation
  /** Deletes a record (among the inputs) by entity kind and object ID and releases the ID (`RestateDelete`) */
  | { kind: 'delete'; type: OcfDeletableEntityType; objectId: string }
  /** Replaces a security's state with its successor, or recreates one (`RestateSetState`) */
  | { kind: 'setState'; state: StateRestatement }
  /** Ends a security's state, with the deletion of its origin issuance in the update (`RestateEndState`) */
  | { kind: 'endState'; securityId: string }
  | SplitUnitsIssuanceOperation
  | SplitUnitsEventOperation
  | SplitUnitsHoldOperation
  | SplitUnitsStateOperation;

/**
 * The units of a valuation that a split found on the book and that is effective on or after the split, as its writer
 * knows them: `stated` when its price was for a share after the split already, `scaled` when it was for one before.
 */
export interface ValuationUnits {
  valuationId: string;
  mode: SplitMode;
  /** The amount of its price per share before the split was recorded. A `scaled` one is divided by an edit */
  priceBefore: string;
}

/**
 * Unfreezes a class, closing the window of its split (`UpdateUnfreezeClass`). `CapTableUpdate` refuses it while the
 * split has left anything unsettled (`register.findUnsettled`).
 */
export interface UnfreezeClassOperation {
  kind: 'unfreezeClass';
  stockClassId: string;
  /** One for each valuation of the class effective on or after the split. The SDK checks them; the ledger has none */
  valuations?: ValuationUnits[];
}

/** A split's bracket on its stock class. */
export type ClassOperation =
  /** Freezes the class ahead of recording a split (`UpdateFreezeClass`) */
  | { kind: 'freezeClass'; stockClassId: string }
  | UnfreezeClassOperation
  /** Withdraws the split whose window is open while nothing was settled for it (`UpdateWithdrawSplit`) */
  | { kind: 'withdrawSplit'; stockClassId: string };

/**
 * One operation of a `CapTable_Update` (`Update.UpdateOperation`): a create, a correction or a class operation. The
 * operations run in order on one working set, so a later one sees what earlier ones wrote; the references they make are
 * checked after the last one.
 */
export type UpdateOperation = CreateOperation | CorrectOperation | ClassOperation;

/** An operation's discriminant. */
export type UpdateOperationKind = UpdateOperation['kind'];

/** A lot to place one hold on (`Holds.PlaceHoldLot`). */
export interface PlaceHoldLot {
  security_id: string;
  /** `REGISTER_SETTLEMENT`: positive and at most the lot's vested shares; absent for `STOP_TRANSFER` */
  quantity?: string | null;
  /** The security's origin `TX_STOCK_ISSUANCE` contract */
  origin_issuance: string;
}

/** A whole hold to cancel, current or voided, settlement or stop (`Holds.CancelHold`). */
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
  /** The origin's cost basis times remaining / quantity, floored; `null` if the origin has none or nothing remains */
  balance_cost_basis: Monetary | null;
  /** A lot on vesting terms: the balance's remaining vesting as explicit tranches; otherwise empty */
  balance_vestings: Vesting[];
  /** The lot's origin `TX_STOCK_ISSUANCE` contract */
  origin_issuance: string;
}

/** One lot of a settlement: a draw, or the cancellation of a hold the trade does not draw (`Holds.SettleLot`). */
export type SettleLot = { kind: 'draw'; lot: DrawLot } | { kind: 'cancel'; hold: CancelHold };

/** The buyer's stakeholder: an existing record, or a new one the settlement creates and claims (`Holds.SettleBuyer`). */
export type SettleBuyer = { kind: 'existing'; contractId: string } | { kind: 'new'; stakeholder: OcfStakeholder };

/** A contract `CapTable_Purge` archives (`CapTable.PurgeTarget`). */
export type PurgeTarget =
  | { kind: 'record'; entityType: OcfEntityType; contractId: string }
  | { kind: 'state' | 'epoch' | 'shard'; contractId: string };

/** An OCF record a write created: its entity kind and object ID identify it, its contract is new. */
export interface CreatedRecord extends RegisterRecordRef {
  objectId: string;
}

/** What a write created (`Book.BookResult`), each in key order. */
export interface BookWriteResult {
  /** The OCF records created */
  records: readonly CreatedRecord[];
  /** The stock states created, by security ID */
  states: ReadonlyMap<string, string>;
  /** The epochs created, by stock class ID */
  epochs: ReadonlyMap<string, string>;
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
  /** The OCF object ID it writes, deletes or settles, the stock class it is on, or the shard prefix it splits */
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
  /** The class's splits dated on or before the hold's date */
  split_epoch: number;
  /** `REGISTER_SETTLEMENT`: the origin issuance's legends, for the desk's restriction-bucket check; else empty */
  stock_legend_ids: string[];
  /** `REGISTER_SETTLEMENT`: the origin issuance's exemptions; else empty */
  security_law_exemptions: SecurityExemption[];
  /** `STOP_TRANSFER`: the settlement hold it canceled, so the TA releases that trade; else `null` */
  canceled_settlement_hold: CanceledSettlementHold | null;
  /** The security's new state */
  state: string;
}

/** What `CapTable_PlaceHolds` did (`PlaceHoldsResult`). */
export interface PlaceHoldsResult {
  /** One placed hold per lot, in the lots' order */
  lots: PlaceHoldResult[];
  /** Every contract the write created; never an epoch */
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
  /** The new states, by security ID */
  states: ReadonlyMap<string, string>;
  /** Every contract the write created: the states, the hold cancellation records and the shards; never an epoch */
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
  /** The buyer's new state, carrying the delivery record */
  buyer_state: string;
  balance_issuance_id: string | null;
  balance_security_id: string | null;
  balance_state: string | null;
  /** The origin issuance's legends and exemptions, copied to the buyer's issuance */
  stock_legend_ids: string[];
  security_law_exemptions: SecurityExemption[];
}

/** A hold the settlement canceled (`SettleCancelResult`). */
export interface DeliveredCancel {
  kind: 'cancel';
  security_id: string;
  hold_id: string;
  hold_cancellation_id: string;
  state: string;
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
  /** Every contract the settlement created; never an epoch */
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
  /** The lot's active state, as the book holds it (splits are applied to it here) */
  state: StockSecurityState;
  /** The splits recorded on the lot's class epoch */
  epochSplits: readonly RecordedSplit[];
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
  /** The lot's origin `TX_STOCK_ISSUANCE`: its contract and its OCF data */
  originIssuance: { contractId: string; data: OcfStockIssuance };
  /** The settlement's date, the ledger date it is submitted on (`YYYY-MM-DD`) */
  date: string;
  capTableId: string;
  /** A lot on vesting terms: the balance's remaining vesting as explicit tranches; omit for any other lot */
  balanceVestings?: readonly Vesting[];
}

/** The seller's balance a partial draw leaves. */
export interface PlannedBalance {
  quantity: string;
  cost_basis: Monetary | null;
  /** The balance issuance's tranches: computed by the ledger for a tranche lot, the caller's for a lot on terms */
  vestings: Vesting[];
}

/** A drawn lot's delivered terms before the settlement commits: all but the new states' contract IDs. */
export type ExpectedDeliveredDraw = Omit<DeliveredDraw, 'buyer_state' | 'balance_state'>;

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
