/**
 * Generated DAML ↔ native conversion for the register's own contracts: the `Context`, the `CapTable` anchor's status,
 * `StockLot`, `NonStockSecurity`, `StockClassSplits` and `OcfIdShard`, plus decoding of every register template's create argument
 * through its generated codec.
 *
 * Internal: the generated types stay behind the package boundary, and these functions are not part of the `register`
 * namespace.
 */

import { Fairmint } from '@fairmint/open-captable-protocol-daml-js';
import { OcpErrorCodes, OcpParseError } from '../errors';
import type { DamlDataTypeFor } from '../functions/OpenCapTable/capTable/batchTypes';
import { decodeDamlEntityData } from '../functions/OpenCapTable/capTable/decodeEntityData';
import type { OcfEntityType } from '../functions/OpenCapTable/capTable/entityTypes';
import type { Vesting } from '../types/native';
import type {
  CapTableStatus,
  Delivery,
  LotVesting,
  NonStockSecurityState,
  OcfIdShardState,
  OcfObjectKey,
  OpenHold,
  RecordedSplit,
  RegisterContext,
  StockClassSplitsState,
  StockLotState,
  VestedSnapshot,
} from '../types/register';
import { ocfEnumValue } from '../utils/damlEnums';
import {
  generatedCodec as codecOf,
  decodeGeneratedDaml,
  extractGeneratedCreateArgumentData,
  requireGeneratedRecord,
} from '../utils/generatedDamlValidation';
import { damlDateToDateString } from '../utils/typeConversions';
import { canonicalDecimal } from './numeric';

type GeneratedContext = Fairmint.OpenCapTable.Types.Core.Context;
type GeneratedCapTable = Fairmint.OpenCapTable.CapTable.CapTable;
type GeneratedStockLot = Fairmint.OpenCapTable.StockLot.StockLot;
type GeneratedNonStockSecurity = Fairmint.OpenCapTable.NonStockSecurity.NonStockSecurity;
type GeneratedStockClassSplits = Fairmint.OpenCapTable.StockClassSplits.StockClassSplits;
type GeneratedOcfIdShard = Fairmint.OpenCapTable.OcfIdShard.OcfIdShard;
type GeneratedObjectKey = Fairmint.OpenCapTable.Types.ObjectType.ObjectKey;

/** A decoded OCF record payload: its `Context` and its generated `ocf_data`. */
export interface DecodedRecordPayload<EntityType extends OcfEntityType> {
  context: GeneratedContext;
  ocf_data: DamlDataTypeFor<EntityType>;
}

/**
 * Decode an OCF record template's create argument through the generated codecs: the exact `{ context, ocf_data }`
 * wrapper, the `Context` and the record's `<Name>OcfData`, each losslessly.
 */
export function decodeRecordPayload<EntityType extends OcfEntityType>(
  entityType: EntityType,
  createArgument: unknown,
  source: string
): DecodedRecordPayload<EntityType> {
  const data = extractGeneratedCreateArgumentData(createArgument, source, { dataField: 'ocf_data' });
  const argument = requireGeneratedRecord(createArgument, source);
  const context = decodeGeneratedDaml(
    argument.context,
    codecOf(Fairmint.OpenCapTable.Types.Core.Context),
    `${source}.context`
  );
  return { context, ocf_data: decodeDamlEntityData(entityType, data) };
}

/** Decode the anchor's create argument through the generated `CapTable` codec. */
export function decodeCapTablePayload(createArgument: unknown, source: string): GeneratedCapTable {
  return decodeGeneratedDaml(createArgument, codecOf(Fairmint.OpenCapTable.CapTable.CapTable), source);
}

/** Decode a `StockLot` create argument through its generated codec. */
export function decodeStockLotPayload(createArgument: unknown, source: string): GeneratedStockLot {
  return decodeGeneratedDaml(createArgument, codecOf(Fairmint.OpenCapTable.StockLot.StockLot), source);
}

/** Decode a `NonStockSecurity` create argument through its generated codec. */
export function decodeNonStockSecurityPayload(createArgument: unknown, source: string): GeneratedNonStockSecurity {
  return decodeGeneratedDaml(createArgument, codecOf(Fairmint.OpenCapTable.NonStockSecurity.NonStockSecurity), source);
}

/** Decode a `StockClassSplits` create argument through its generated codec. */
export function decodeStockClassSplitsPayload(createArgument: unknown, source: string): GeneratedStockClassSplits {
  return decodeGeneratedDaml(createArgument, codecOf(Fairmint.OpenCapTable.StockClassSplits.StockClassSplits), source);
}

/** Decode an `OcfIdShard` create argument through its generated codec. */
export function decodeOcfIdShardPayload(createArgument: unknown, source: string): GeneratedOcfIdShard {
  return decodeGeneratedDaml(createArgument, codecOf(Fairmint.OpenCapTable.OcfIdShard.OcfIdShard), source);
}

/** Decode an `OcfObject` interface view through its generated codec. */
export function decodeOcfObjectView(
  viewValue: unknown,
  source: string
): Fairmint.OpenCapTableApi.OcfObject.OcfObjectView {
  return decodeGeneratedDaml(viewValue, codecOf(Fairmint.OpenCapTableApi.OcfObject.OcfObjectView), source);
}

/** Decode a `RegisterContract` interface view through its generated codec. */
export function decodeRegisterContractView(
  viewValue: unknown,
  source: string
): Fairmint.OpenCapTableApi.RegisterContract.RegisterContractView {
  return decodeGeneratedDaml(
    viewValue,
    codecOf(Fairmint.OpenCapTableApi.RegisterContract.RegisterContractView),
    source
  );
}

// ===== Generated → native =====

/** A Daml `Int` as a safe JavaScript integer. */
export function damlIntToNumber(value: string, source: string): number {
  if (!/^(0|-?[1-9][0-9]*)$/.test(value)) {
    throw new OcpParseError(`Expected a Daml Int at ${source}`, {
      source,
      code: OcpErrorCodes.SCHEMA_MISMATCH,
      context: { receivedValue: value },
    });
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) {
    throw new OcpParseError(`Daml Int at ${source} is beyond a safe JavaScript integer`, {
      source,
      code: OcpErrorCodes.SCHEMA_MISMATCH,
      context: { receivedValue: value },
    });
  }
  return parsed;
}

/** The native `Context`. */
export function contextToNative(context: GeneratedContext): RegisterContext {
  return {
    cap_table_id: context.cap_table_id,
    issuer: context.issuer,
    system_operator: context.system_operator,
    transfer_agent: context.transfer_agent,
  };
}

/** The anchor's native status, with its open batch's ID while one is open. */
export function capTableStatusToNative(status: Fairmint.OpenCapTable.CapTable.CapTableStatus): {
  status: CapTableStatus;
  batchId: string | null;
} {
  switch (status.tag) {
    case 'CapTableStatusActive':
      return { status: 'ACTIVE', batchId: null };
    case 'CapTableStatusBatching':
      return { status: 'BATCHING', batchId: status.value.batch_id };
    case 'CapTableStatusTearingDown':
      return { status: 'TEARING_DOWN', batchId: null };
    case 'CapTableStatusClosed':
      return { status: 'CLOSED', batchId: null };
  }
}

function vestingTranchesToNative(
  tranches: Fairmint.OpenCapTable.Types.Vesting.OcfVesting[],
  source: string
): Vesting[] {
  return tranches.map((tranche, index) => ({
    date: damlDateToDateString(tranche.date, `${source}[${index}].date`),
    amount: canonicalDecimal(tranche.amount, `${source}[${index}].amount`),
  }));
}

function lotVestingToNative(vesting: Fairmint.OpenCapTable.StockLot.LotVesting, source: string): LotVesting {
  switch (vesting.tag) {
    case 'LotVestingNone':
      return { kind: 'none' };
    case 'LotVestingTranches':
      return { kind: 'tranches', tranches: vestingTranchesToNative(vesting.value, `${source}.tranches`) };
    case 'LotVestingOnTerms':
      return { kind: 'on_terms', vesting_terms_id: vesting.value };
  }
}

/** A generated `ObjectKey` as the native {@link OcfObjectKey}. */
export function objectKeyToNative(key: GeneratedObjectKey, source: string): OcfObjectKey {
  return {
    objectType: ocfEnumValue('OcfObjectType', key.object_type, `${source}.object_type`),
    objectId: key.object_id,
  };
}

function openHoldToNative(hold: Fairmint.OpenCapTable.StockLot.OpenHold, source: string): OpenHold {
  return {
    hold_id: hold.hold_id,
    hold_type: ocfEnumValue('OcfHoldType', hold.hold_type, `${source}.hold_type`),
    reference: hold.reference,
    date: damlDateToDateString(hold.date, `${source}.date`),
    quantity: hold.quantity === null ? null : canonicalDecimal(hold.quantity, `${source}.quantity`),
    void: hold.void,
  };
}

function deliveryToNative(delivery: Fairmint.OpenCapTable.StockLot.Delivery): Delivery {
  return {
    reference: delivery.reference,
    seller_stakeholder_id: delivery.seller_stakeholder_id,
    transfer_id: delivery.transfer_id,
  };
}

function snapshotToNative(snapshot: Fairmint.OpenCapTable.StockLot.VestedSnapshot, source: string): VestedSnapshot {
  return {
    as_of: damlDateToDateString(snapshot.as_of, `${source}.as_of`),
    vested: canonicalDecimal(snapshot.vested, `${source}.vested`),
  };
}

function recordedSplitsToNative(
  splits: readonly Fairmint.OpenCapTable.StockClassSplits.RecordedSplit[],
  source: string
): RecordedSplit[] {
  return splits.map((split, index) => ({
    split_id: split.split_id,
    date: damlDateToDateString(split.date, `${source}[${index}].date`),
    ratio: {
      numerator: canonicalDecimal(split.ratio.numerator, `${source}[${index}].ratio.numerator`),
      denominator: canonicalDecimal(split.ratio.denominator, `${source}[${index}].ratio.denominator`),
    },
  }));
}

/** A `StockLot` as the native {@link StockLotState}. */
export function stockLotToNative(lot: GeneratedStockLot, source: string): StockLotState {
  return {
    context: contextToNative(lot.context),
    security_id: lot.security_id,
    issuance_id: lot.issuance_id,
    written_by: lot.written_by === null ? null : objectKeyToNative(lot.written_by, `${source}.written_by`),
    stakeholder_id: lot.stakeholder_id,
    stock_class_id: lot.stock_class_id,
    quantity: canonicalDecimal(lot.quantity, `${source}.quantity`),
    vesting: lotVestingToNative(lot.vesting, `${source}.vesting`),
    snapshot: lot.snapshot === null ? null : snapshotToNative(lot.snapshot, `${source}.snapshot`),
    last_event_date: damlDateToDateString(lot.last_event_date, `${source}.last_event_date`),
    splits_applied: recordedSplitsToNative(lot.splits_applied, `${source}.splits_applied`),
    holds: lot.holds.map((hold, index) => openHoldToNative(hold, `${source}.holds[${index}]`)),
    hold_events_through:
      lot.hold_events_through === null
        ? null
        : damlDateToDateString(lot.hold_events_through, `${source}.hold_events_through`),
    settlement_history: lot.settlement_history,
    delivery: lot.delivery === null ? null : deliveryToNative(lot.delivery),
    seq: damlIntToNumber(lot.seq, `${source}.seq`),
    references: damlIntToNumber(lot.references, `${source}.references`),
    also_from: lot.also_from.map((event, index) => objectKeyToNative(event, `${source}.also_from[${index}]`)),
    ended:
      lot.ended === null
        ? null
        : {
            ended_by: objectKeyToNative(lot.ended.ended_by, `${source}.ended.ended_by`),
            wrote: [...lot.ended.wrote],
            accelerated_since: lot.ended.accelerated_since,
          },
  };
}

/** A `NonStockSecurity` as the native {@link NonStockSecurityState}. */
export function nonStockSecurityToNative(security: GeneratedNonStockSecurity, source: string): NonStockSecurityState {
  return {
    context: contextToNative(security.context),
    security_id: security.security_id,
    issuance: objectKeyToNative(security.issuance, `${source}.issuance`),
    stakeholder_id: security.stakeholder_id,
    written_by: security.written_by === null ? null : objectKeyToNative(security.written_by, `${source}.written_by`),
    ended:
      security.ended === null
        ? null
        : {
            ended_by: objectKeyToNative(security.ended.ended_by, `${source}.ended.ended_by`),
            date: damlDateToDateString(security.ended.date, `${source}.ended.date`),
          },
    references: damlIntToNumber(security.references, `${source}.references`),
  };
}

/** A `StockClassSplits` as the native {@link StockClassSplitsState}. */
export function stockClassSplitsToNative(
  classSplits: GeneratedStockClassSplits,
  source: string
): StockClassSplitsState {
  return {
    context: contextToNative(classSplits.context),
    stock_class_id: classSplits.stock_class_id,
    splits: recordedSplitsToNative(classSplits.splits, `${source}.splits`),
  };
}

// The generated declarations of the bundled `DA.Set` do not resolve, so the decoded set is read defensively.
function damlTextSetToArray(set: unknown, source: string): string[] {
  const map: unknown = typeof set === 'object' && set !== null ? (set as { map?: unknown }).map : undefined;
  const entriesArray: unknown =
    typeof map === 'object' && map !== null ? (map as { entriesArray?: unknown }).entriesArray : undefined;
  if (typeof entriesArray !== 'function') {
    throw new OcpParseError(`Expected a decoded Daml Set at ${source}`, {
      source,
      code: OcpErrorCodes.SCHEMA_MISMATCH,
    });
  }
  const entries: unknown = entriesArray.call(map);
  if (!Array.isArray(entries)) {
    throw new OcpParseError(`Expected a decoded Daml Set at ${source}`, {
      source,
      code: OcpErrorCodes.SCHEMA_MISMATCH,
    });
  }
  return entries.map((entry: unknown, index) => {
    const key: unknown = Array.isArray(entry) ? entry[0] : undefined;
    if (typeof key !== 'string') {
      throw new OcpParseError(`Expected Text in the Daml Set at ${source}[${index}]`, {
        source: `${source}[${index}]`,
        code: OcpErrorCodes.SCHEMA_MISMATCH,
      });
    }
    return key;
  });
}

/** An `OcfIdShard` as the native {@link OcfIdShardState}, its claimed hashes sorted. */
export function ocfIdShardToNative(shard: GeneratedOcfIdShard, source: string): OcfIdShardState {
  return {
    context: contextToNative(shard.context),
    prefix: shard.prefix,
    claimed: damlTextSetToArray(shard.claimed, `${source}.claimed`).sort(),
  };
}
