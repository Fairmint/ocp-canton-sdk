/**
 * Native → generated Daml encoders for the arguments of the `CapTable` anchor's choices: book inputs, update
 * operations, hold lots, settlement lots and purge targets.
 *
 * Internal: the generated types stay behind the package boundary. Every encoder validates the native value it reads and
 * refuses, with the ledger's own message, what the ledger refuses for the argument alone.
 */

import type { ContractId } from '@daml/types';
import type { Fairmint } from '@fairmint/open-captable-protocol-daml-js';
import { OcpErrorCodes, OcpValidationError } from '../../../errors';
import type { HoldType, Monetary, OcfStockIssuance, Vesting } from '../../../types/native';
import type {
  BookInputs,
  CancelHold,
  CreateOperation,
  DrawLot,
  LotCorrection,
  LotVesting,
  OcfObjectKey,
  PlaceHoldLot,
  PurgeTarget,
  RegisterRecordRef,
  SettleBuyer,
  SettleLot,
  StockEventWithOutputs,
  UpdateOperation,
  VestedSnapshot,
} from '../../../types/register';
import { damlEnumConstructor } from '../../../utils/damlEnums';
import { normalizeObjectType } from '../../../utils/planSecurityAliases';
import { requireChoiceDate, requireDecimal, requireText } from './anchorCommand';
import { ENTITY_REGISTRY } from './batchTypes';
import {
  isOcfCreatableEntityType,
  isOcfDeletableEntityType,
  isOcfEditableEntityType,
  isOcfEntityType,
  type OcfEntityType,
} from './entityTypes';
import { convertToDaml, convertToDamlData } from './ocfToDaml';

type DamlBookInputs = Fairmint.OpenCapTable.Book.BookInputs;
type DamlOcfRecordCid = Fairmint.OpenCapTable.OcfRecords.OcfRecordCid;
type DamlObjectKey = Fairmint.OpenCapTable.Types.ObjectType.ObjectKey;
type DamlUpdateOperation = Fairmint.OpenCapTable.Update.UpdateOperation;
type DamlLotCorrection = Fairmint.OpenCapTable.Corrections.LotCorrection;
type DamlLotVesting = Fairmint.OpenCapTable.StockLot.LotVesting;
type DamlVestedSnapshot = Fairmint.OpenCapTable.StockLot.VestedSnapshot;
type DamlOcfVesting = Fairmint.OpenCapTable.Types.Vesting.OcfVesting;
type DamlOcfMonetary = Fairmint.OpenCapTable.Types.Monetary.OcfMonetary;
type DamlPlaceHoldLot = Fairmint.OpenCapTable.Holds.PlaceHoldLot;
type DamlCancelHold = Fairmint.OpenCapTable.Holds.CancelHold;
type DamlDrawLot = Fairmint.OpenCapTable.Holds.DrawLot;
type DamlSettleLot = Fairmint.OpenCapTable.Holds.SettleLot;
type DamlSettleBuyer = Fairmint.OpenCapTable.Holds.SettleBuyer;
type DamlPurgeTarget = Fairmint.OpenCapTable.CapTable.PurgeTarget;
type DamlStockIssuanceOcfData = Fairmint.OpenCapTable.OCF.StockIssuance.StockIssuanceOcfData;

/** A contract ID argument: a non-empty string, typed for the template the choice fetches it as. */
export function contractIdArgument<Template>(value: unknown, fieldPath: string): ContractId<Template> {
  // A contract ID is an opaque string on the wire; the brand only types it for the template.
  return requireText(value, fieldPath) as ContractId<Template>;
}

function requireArray<Item>(value: readonly Item[], fieldPath: string): readonly Item[] {
  if (!Array.isArray(value)) {
    throw new OcpValidationError(fieldPath, 'Expected an array', {
      code: OcpErrorCodes.INVALID_TYPE,
      expectedType: 'array',
      receivedValue: value,
    });
  }
  return value;
}

function requireRecord(value: unknown, fieldPath: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new OcpValidationError(fieldPath, 'Expected an object', {
      code: OcpErrorCodes.INVALID_TYPE,
      expectedType: 'object',
      receivedValue: value,
    });
  }
  return value as Record<string, unknown>;
}

function contractIds<Template>(values: readonly string[], fieldPath: string): Array<ContractId<Template>> {
  return requireArray(values, fieldPath).map((value, index) =>
    contractIdArgument<Template>(value, `${fieldPath}[${index}]`)
  );
}

// ===== Inputs =====

/** An OCF record contract as the `OcfRecordCid` variant of its entity kind. */
export function recordCidToDaml(ref: RegisterRecordRef, fieldPath: string): DamlOcfRecordCid {
  const { entityType } = requireRecord(ref, fieldPath);
  if (typeof entityType !== 'string' || !isOcfEntityType(entityType)) {
    throw new OcpValidationError(`${fieldPath}.entityType`, 'Unknown OCF entity type', {
      code: OcpErrorCodes.UNKNOWN_ENUM_VALUE,
      receivedValue: entityType,
    });
  }
  // The tag and the contract ID come from the same entity kind; the union of variants cannot be correlated by type.
  return {
    tag: ENTITY_REGISTRY[entityType].cidTag,
    value: requireText(ref.contractId, `${fieldPath}.contractId`),
  } as DamlOcfRecordCid;
}

/** The existing contracts a write reads or changes. */
export function bookInputsToDaml(inputs: BookInputs, fieldPath = 'inputs'): DamlBookInputs {
  requireRecord(inputs, fieldPath);
  return {
    lots: contractIds(inputs.lots, `${fieldPath}.lots`),
    non_stock: contractIds(inputs.nonStock, `${fieldPath}.nonStock`),
    class_splits: contractIds(inputs.classSplits, `${fieldPath}.classSplits`),
    shards: contractIds(inputs.shards, `${fieldPath}.shards`),
    records: requireArray(inputs.records, `${fieldPath}.records`).map((ref, index) =>
      recordCidToDaml(ref, `${fieldPath}.records[${index}]`)
    ),
  };
}

// ===== Shared records =====

function monetaryToDaml(value: Monetary, fieldPath: string): DamlOcfMonetary {
  requireRecord(value, fieldPath);
  return {
    amount: requireDecimal(value.amount, `${fieldPath}.amount`),
    currency: requireText(value.currency, `${fieldPath}.currency`),
  };
}

function vestingsToDaml(vestings: readonly Vesting[], fieldPath: string): DamlOcfVesting[] {
  return requireArray(vestings, fieldPath).map((tranche, index) => {
    requireRecord(tranche, `${fieldPath}[${index}]`);
    return {
      amount: requireDecimal(tranche.amount, `${fieldPath}[${index}].amount`),
      date: requireChoiceDate(tranche.date, `${fieldPath}[${index}].date`),
    };
  });
}

function lotVestingToDaml(vesting: LotVesting, fieldPath: string): DamlLotVesting {
  const record = requireRecord(vesting, fieldPath);
  const { kind } = record;
  switch (vesting.kind) {
    case 'none':
      return { tag: 'LotVestingNone', value: {} };
    case 'tranches':
      return { tag: 'LotVestingTranches', value: vestingsToDaml(vesting.tranches, `${fieldPath}.tranches`) };
    case 'on_terms':
      return {
        tag: 'LotVestingOnTerms',
        value: requireText(vesting.vesting_terms_id, `${fieldPath}.vesting_terms_id`),
      };
    default:
      throw new OcpValidationError(`${fieldPath}.kind`, 'Unknown lot vesting kind', {
        code: OcpErrorCodes.UNKNOWN_ENUM_VALUE,
        expectedType: "'none' | 'tranches' | 'on_terms'",
        receivedValue: kind,
      });
  }
}

function snapshotToDaml(snapshot: VestedSnapshot, fieldPath: string): DamlVestedSnapshot {
  requireRecord(snapshot, fieldPath);
  return {
    as_of: requireChoiceDate(snapshot.as_of, `${fieldPath}.as_of`),
    vested: requireDecimal(snapshot.vested, `${fieldPath}.vested`),
  };
}

// ===== CapTable_Update =====

const STOCK_EVENTS_WITH_OUTPUTS: ReadonlySet<OcfEntityType> = new Set<StockEventWithOutputs>([
  'stockTransfer',
  'stockCancellation',
  'stockRepurchase',
  'stockConversion',
  'stockReissuance',
  'stockConsolidation',
]);

const REFUSED_CREATE_RECORDS: Readonly<Record<string, string>> = {
  issuer: 'the issuer record is written when the cap table is created and corrected by an edit operation',
  stockHold: 'holds are placed by CapTable_PlaceHolds',
  stockHoldCancellation: 'holds are canceled by CapTable_CancelHolds or CapTable_Settle',
};

function issuanceToDaml(issuance: OcfStockIssuance, fieldPath: string): DamlStockIssuanceOcfData {
  requireRecord(issuance, fieldPath);
  return convertToDamlData('stockIssuance', issuance);
}

function issuancesToDaml(issuances: readonly OcfStockIssuance[], fieldPath: string): DamlStockIssuanceOcfData[] {
  return requireArray(issuances, fieldPath).map((issuance, index) =>
    issuanceToDaml(issuance, `${fieldPath}[${index}]`)
  );
}

function shardPrefix(value: unknown, fieldPath: string): string {
  const prefix = requireText(value, fieldPath);
  if (!/^[01]{8,256}$/.test(prefix)) {
    throw new OcpValidationError(fieldPath, 'A shard prefix is 8 to 256 bits, as "0" and "1"', {
      code: OcpErrorCodes.INVALID_FORMAT,
      receivedValue: prefix,
    });
  }
  return prefix;
}

/** A create. A record that the ledger writes only another way is refused with the ledger's message. */
function createOperationToDaml(operation: CreateOperation, fieldPath: string): DamlUpdateOperation {
  const { type, outputs } = requireRecord(operation, fieldPath);
  if (typeof type === 'string' && Object.prototype.hasOwnProperty.call(REFUSED_CREATE_RECORDS, type)) {
    throw new OcpValidationError(`${fieldPath}.type`, REFUSED_CREATE_RECORDS[type] ?? type, {
      code: OcpErrorCodes.INVALID_TYPE,
      receivedValue: type,
    });
  }
  if (typeof type !== 'string' || !isOcfCreatableEntityType(type)) {
    throw new OcpValidationError(`${fieldPath}.type`, 'Unknown OCF entity type', {
      code: OcpErrorCodes.UNKNOWN_ENUM_VALUE,
      receivedValue: type,
    });
  }
  requireRecord(operation.data, `${fieldPath}.data`);
  if (Array.isArray(outputs) && outputs.length > 0 && !STOCK_EVENTS_WITH_OUTPUTS.has(type)) {
    throw new OcpValidationError(`${fieldPath}.outputs`, `a ${type} is not a stock event and takes no outputs`, {
      code: OcpErrorCodes.INVALID_FORMAT,
    });
  }
  return {
    tag: 'UpdateCreate',
    value: {
      record: convertToDaml(operation.type, operation.data),
      outputs: issuancesToDaml(operation.outputs ?? [], `${fieldPath}.outputs`),
    },
  };
}

function objectKeyToDaml(key: OcfObjectKey, fieldPath: string): DamlObjectKey {
  requireRecord(key, fieldPath);
  return {
    object_type: damlEnumConstructor('OcfObjectType', normalizeObjectType(key.objectType), `${fieldPath}.objectType`),
    object_id: requireText(key.objectId, `${fieldPath}.objectId`),
  };
}

/** What a write states of a lot. */
export function lotCorrectionToDaml(lot: LotCorrection, fieldPath: string): DamlLotCorrection {
  requireRecord(lot, fieldPath);
  const { vesting, snapshot } = lot;
  return {
    security_id: requireText(lot.security_id, `${fieldPath}.security_id`),
    last_event_date: requireChoiceDate(lot.last_event_date, `${fieldPath}.last_event_date`),
    vesting: vesting === null ? null : lotVestingToDaml(vesting, `${fieldPath}.vesting`),
    snapshot: snapshot === null ? null : snapshotToDaml(snapshot, `${fieldPath}.snapshot`),
  };
}

/** One operation of a `CapTable_Update`. */
export function updateOperationToDaml(operation: UpdateOperation, fieldPath: string): DamlUpdateOperation {
  const { kind, type } = requireRecord(operation, fieldPath);
  switch (operation.kind) {
    case 'create':
      return createOperationToDaml(operation, fieldPath);
    case 'edit':
      if (typeof type !== 'string' || !isOcfEditableEntityType(type)) {
        throw new OcpValidationError(
          `${fieldPath}.type`,
          type === 'stockHold' || type === 'stockHoldCancellation'
            ? 'hold records are never corrected'
            : 'Unknown OCF entity type',
          { code: OcpErrorCodes.INVALID_TYPE, receivedValue: type }
        );
      }
      requireRecord(operation.data, `${fieldPath}.data`);
      return { tag: 'UpdateEdit', value: { record: convertToDaml(operation.type, operation.data) } };
    case 'delete': {
      if (typeof type !== 'string' || !isOcfDeletableEntityType(type)) {
        throw new OcpValidationError(`${fieldPath}.type`, 'Not an entity type an update deletes', {
          code: OcpErrorCodes.INVALID_TYPE,
          receivedValue: type,
        });
      }
      const { objectType } = ENTITY_REGISTRY[type];
      return {
        tag: 'UpdateDelete',
        value: { object: objectKeyToDaml({ objectType, objectId: operation.objectId }, fieldPath) },
      };
    }
    case 'correctLot':
      return { tag: 'UpdateCorrectLot', value: lotCorrectionToDaml(operation.lot, `${fieldPath}.lot`) };
    case 'vestingSnapshot':
      return {
        tag: 'UpdateVestingSnapshot',
        value: {
          security_id: requireText(operation.securityId, `${fieldPath}.securityId`),
          as_of: requireChoiceDate(operation.asOf, `${fieldPath}.asOf`),
          vested: requireDecimal(operation.vested, `${fieldPath}.vested`),
        },
      };
    case 'splitShard':
      return { tag: 'UpdateSplitShard', value: { prefix: shardPrefix(operation.prefix, `${fieldPath}.prefix`) } };
    default:
      throw new OcpValidationError(`${fieldPath}.kind`, 'Unknown CapTable_Update operation kind', {
        code: OcpErrorCodes.UNKNOWN_ENUM_VALUE,
        receivedValue: kind,
      });
  }
}

// ===== Holds and settlement =====

/** A lot of a hold placement, checked against the hold type as the ledger checks it before it reads the lot. */
export function placeHoldLotToDaml(lot: PlaceHoldLot, holdType: HoldType, fieldPath: string): DamlPlaceHoldLot {
  requireRecord(lot, fieldPath);
  const securityId = requireText(lot.security_id, `${fieldPath}.security_id`);
  const quantity = lot.quantity ?? null;
  const issuance = (lot as { issuance_cid?: string | null }).issuance_cid ?? null;
  if (issuance === null) {
    throw new OcpValidationError(`${fieldPath}.issuance_cid`, "a hold needs the security's stock issuance", {
      code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
    });
  }
  if (holdType === 'REGISTER_SETTLEMENT') {
    if (quantity === null) {
      throw new OcpValidationError(`${fieldPath}.quantity`, 'a settlement hold needs a quantity', {
        code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
      });
    }
  } else if (quantity !== null) {
    throw new OcpValidationError(`${fieldPath}.quantity`, 'a stop holds the whole security and takes no quantity', {
      code: OcpErrorCodes.INVALID_FORMAT,
      receivedValue: quantity,
    });
  }
  return {
    security_id: securityId,
    quantity: quantity === null ? null : requireDecimal(quantity, `${fieldPath}.quantity`),
    issuance_cid: contractIdArgument(issuance, `${fieldPath}.issuance_cid`),
  };
}

/** A hold to cancel; the ledger refuses a cancellation without a reason. */
export function cancelHoldToDaml(hold: CancelHold, fieldPath: string): DamlCancelHold {
  requireRecord(hold, fieldPath);
  const reasonText: unknown = hold.reason_text;
  if (typeof reasonText !== 'string' || reasonText === '') {
    throw new OcpValidationError(`${fieldPath}.reason_text`, 'a hold cancellation needs a reason', {
      code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
      receivedValue: reasonText,
    });
  }
  return {
    security_id: requireText(hold.security_id, `${fieldPath}.security_id`),
    hold_id: requireText(hold.hold_id, `${fieldPath}.hold_id`),
    reason_text: reasonText,
  };
}

/** A draw lot. */
export function drawLotToDaml(lot: DrawLot, fieldPath: string): DamlDrawLot {
  requireRecord(lot, fieldPath);
  return {
    security_id: requireText(lot.security_id, `${fieldPath}.security_id`),
    hold_id: requireText(lot.hold_id, `${fieldPath}.hold_id`),
    quantity: requireDecimal(lot.quantity, `${fieldPath}.quantity`),
    custom_id: requireText(lot.custom_id, `${fieldPath}.custom_id`),
    share_price: monetaryToDaml(lot.share_price, `${fieldPath}.share_price`),
    buyer_cost_basis: monetaryToDaml(lot.buyer_cost_basis, `${fieldPath}.buyer_cost_basis`),
    balance_cost_basis:
      lot.balance_cost_basis === null
        ? null
        : monetaryToDaml(lot.balance_cost_basis, `${fieldPath}.balance_cost_basis`),
    balance_vestings: vestingsToDaml(lot.balance_vestings, `${fieldPath}.balance_vestings`),
    issuance_cid: contractIdArgument(lot.issuance_cid, `${fieldPath}.issuance_cid`),
  };
}

/** A settlement lot: a draw or a cancellation. */
export function settleLotToDaml(lot: SettleLot, fieldPath: string): DamlSettleLot {
  const record = requireRecord(lot, fieldPath);
  const { kind } = record;
  switch (lot.kind) {
    case 'draw':
      return { tag: 'SettleDraw', value: drawLotToDaml(lot.lot, `${fieldPath}.lot`) };
    case 'cancel':
      return { tag: 'SettleCancel', value: cancelHoldToDaml(lot.hold, `${fieldPath}.hold`) };
    default:
      throw new OcpValidationError(`${fieldPath}.kind`, 'Unknown settlement lot kind', {
        code: OcpErrorCodes.UNKNOWN_ENUM_VALUE,
        expectedType: "'draw' | 'cancel'",
        receivedValue: kind,
      });
  }
}

/** The buyer's stakeholder: an existing record's contract, or a new stakeholder the settlement creates. */
export function settleBuyerToDaml(buyer: SettleBuyer, fieldPath: string): DamlSettleBuyer {
  const record = requireRecord(buyer, fieldPath);
  const { kind } = record;
  switch (buyer.kind) {
    case 'existing':
      return { tag: 'SettleBuyerExisting', value: contractIdArgument(buyer.contractId, `${fieldPath}.contractId`) };
    case 'new':
      requireRecord(buyer.stakeholder, `${fieldPath}.stakeholder`);
      return { tag: 'SettleBuyerNew', value: convertToDamlData('stakeholder', buyer.stakeholder) };
    default:
      throw new OcpValidationError(`${fieldPath}.kind`, 'Unknown settlement buyer kind', {
        code: OcpErrorCodes.UNKNOWN_ENUM_VALUE,
        expectedType: "'existing' | 'new'",
        receivedValue: kind,
      });
  }
}

/** The Daml `OcfHoldType` of a native hold type. */
export function holdTypeToDaml(holdType: HoldType, fieldPath: string): Fairmint.OpenCapTable.Types.Stock.OcfHoldType {
  return damlEnumConstructor('OcfHoldType', holdType, fieldPath);
}

// ===== Teardown =====

/** A contract `CapTable_Purge` archives. */
export function purgeTargetToDaml(target: PurgeTarget, fieldPath: string): DamlPurgeTarget {
  const record = requireRecord(target, fieldPath);
  const { kind } = record;
  switch (target.kind) {
    case 'record':
      return {
        tag: 'PurgeRecord',
        value: recordCidToDaml({ entityType: target.entityType, contractId: target.contractId }, fieldPath),
      };
    case 'lot':
      return { tag: 'PurgeLot', value: contractIdArgument(target.contractId, `${fieldPath}.contractId`) };
    case 'nonStock':
      return { tag: 'PurgeNonStock', value: contractIdArgument(target.contractId, `${fieldPath}.contractId`) };
    case 'classSplits':
      return { tag: 'PurgeClassSplits', value: contractIdArgument(target.contractId, `${fieldPath}.contractId`) };
    case 'shard':
      return { tag: 'PurgeShard', value: contractIdArgument(target.contractId, `${fieldPath}.contractId`) };
    default:
      throw new OcpValidationError(`${fieldPath}.kind`, 'Unknown purge target kind', {
        code: OcpErrorCodes.UNKNOWN_ENUM_VALUE,
        expectedType: "'record' | 'lot' | 'nonStock' | 'classSplits' | 'shard'",
        receivedValue: kind,
      });
  }
}
