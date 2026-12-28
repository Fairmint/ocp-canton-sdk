/**
 * Canned Ledger API data for the register reader and key index: created events as the active contract set and
 * ledger-effects transactions deliver them (package-id template IDs, package name, signatories, interface views), for
 * one small but consistent OpenCapTable-v36 book.
 *
 * The book (`CONTEXT`, cap table `test-1`) holds an issuer, a stakeholder, a stock class and its splits, a stock
 * issuance with its lot, an acceptance and a settlement hold on that security, and the 256 initial shards, one of
 * which holds the stakeholder ID's claim.
 */

import { Fairmint } from '@fairmint/open-captable-protocol-daml-js';
import { ENTITY_REGISTRY } from '../../src/functions/OpenCapTable/capTable/batchTypes';
import type { OcfEditableEntityType, OcfEntityType } from '../../src/functions/OpenCapTable/capTable/entityTypes';
import { convertToDamlData } from '../../src/functions/OpenCapTable/capTable/ocfToDaml';
import { recordSecurityIds } from '../../src/register/admissionRules';
import { claimHash, coveringShardPrefix, INITIAL_SHARD_PREFIXES, objectClaimId } from '../../src/register/ids';
import { BUNDLED_OPEN_CAP_TABLE_PACKAGE_ID } from '../../src/register/templates';
import type { RegisterContext } from '../../src/types/register';
import { loadFixture } from '../utils/productionFixtures';
import { CONTEXT } from './registerFixtures';

export { CONTEXT };

/** The same cap table under another transfer agent: a foreign context. */
export const FOREIGN_CONTEXT: RegisterContext = { ...CONTEXT, transfer_agent: 'other-transfer-agent::1220' };

export const OCF_OBJECT_INTERFACE_ID = Fairmint.OpenCapTableApi.OcfObject.OcfObject.templateIdWithPackageId;
export const REGISTER_CONTRACT_INTERFACE_ID =
  Fairmint.OpenCapTableApi.RegisterContract.RegisterContract.templateIdWithPackageId;

/** A package-name template ID in the package-id form the Ledger API returns. */
export function packageIdForm(templateId: string, packageId = BUNDLED_OPEN_CAP_TABLE_PACKAGE_ID): string {
  return `${packageId}:${templateId.slice(templateId.indexOf(':') + 1)}`;
}

export function signatoriesOf(context: RegisterContext): string[] {
  return [context.issuer, context.system_operator, context.transfer_agent];
}

/** A JSON-wire copy, as the Ledger API returns values. */
function wire<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export interface CreatedEventOverrides {
  offset?: number;
  signatories?: string[];
  packageName?: string;
  templateId?: string;
  interfaceViews?: unknown[];
}

/** A Ledger API created event. */
export function createdEvent(
  contractId: string,
  templateId: string,
  createArgument: unknown,
  interfaceViews: unknown[],
  context: RegisterContext,
  overrides: CreatedEventOverrides = {}
): Record<string, unknown> {
  return {
    offset: overrides.offset ?? 10,
    nodeId: 0,
    contractId,
    templateId: overrides.templateId ?? packageIdForm(templateId),
    createArgument: wire(createArgument),
    createdEventBlob: '',
    interfaceViews: overrides.interfaceViews ?? interfaceViews,
    witnessParties: [context.issuer],
    signatories: overrides.signatories ?? signatoriesOf(context),
    observers: [],
    createdAt: '2026-10-01T00:00:00Z',
    packageName: overrides.packageName ?? 'OpenCapTable-v36',
  };
}

function view(interfaceId: string, viewValue: unknown): Record<string, unknown> {
  return {
    interfaceId,
    viewStatus: { code: 0, message: '', details: [] },
    viewValue,
    implementationPackageId: BUNDLED_OPEN_CAP_TABLE_PACKAGE_ID,
  };
}

export function ocfObjectView(value: {
  cap_table_id: string;
  object_type: string;
  object_id: string;
  security_ids: string[];
}): Record<string, unknown> {
  return view(OCF_OBJECT_INTERFACE_ID, value);
}

export function registerContractView(value: {
  cap_table_id: string;
  kind: string;
  key: string;
}): Record<string, unknown> {
  return view(REGISTER_CONTRACT_INTERFACE_ID, value);
}

/** An OCF record's created event, with its `OcfObject` view computed as its template computes it. */
export function recordEvent(
  contractId: string,
  entityType: OcfEntityType,
  ocfData: Record<string, unknown>,
  options: { context?: RegisterContext; viewOverrides?: Record<string, unknown> } & CreatedEventOverrides = {}
): Record<string, unknown> {
  const context = options.context ?? CONTEXT;
  const entry = ENTITY_REGISTRY[entityType];
  const recordView = ocfObjectView({
    cap_table_id: context.cap_table_id,
    object_type: entry.objectType,
    object_id: String(ocfData.id),
    security_ids: recordSecurityIds(entityType, ocfData),
    ...options.viewOverrides,
  });
  return createdEvent(contractId, entry.templateId, { context, ocf_data: ocfData }, [recordView], context, options);
}

/** The generated `ocf_data` of a native OCF record. */
export function damlData(entityType: OcfEditableEntityType, ocf: Record<string, unknown>): Record<string, unknown> {
  const { _source: _marker, ...record } = ocf;
  return wire<Record<string, unknown>>(convertToDamlData(entityType, record as never));
}

export function anchorEvent(
  contractId: string,
  context: RegisterContext = CONTEXT,
  options: { status?: { tag: string; value: unknown } } & CreatedEventOverrides = {}
): Record<string, unknown> {
  return createdEvent(
    contractId,
    Fairmint.OpenCapTable.CapTable.CapTable.templateId,
    { context, status: options.status ?? { tag: 'CapTableStatusActive', value: {} } },
    [registerContractView({ cap_table_id: context.cap_table_id, kind: 'CAP_TABLE', key: context.cap_table_id })],
    context,
    options
  );
}

export interface StockLotPayload {
  security_id: string;
  issuance_id: string;
  written_by: unknown;
  stakeholder_id: string;
  stock_class_id: string;
  quantity: string;
  vesting: unknown;
  snapshot: unknown;
  last_event_date: string;
  splits_applied: unknown[];
  holds: unknown[];
  hold_events_through: string | null;
  settlement_history: boolean;
  delivery: unknown;
  seq: string;
  references: string;
  also_from: unknown[];
  ended: unknown;
}

export function lotEvent(
  contractId: string,
  payload: Partial<StockLotPayload> = {},
  options: { context?: RegisterContext } & CreatedEventOverrides = {}
): Record<string, unknown> {
  const context = options.context ?? CONTEXT;
  const lot: StockLotPayload = {
    security_id: FOUNDERS_SECURITY_ID,
    issuance_id: 'test-stock-issuance-founders-001',
    written_by: null,
    stakeholder_id: 'test-stakeholder-individual-001',
    stock_class_id: COMMON_CLASS_ID,
    quantity: '5000000.0000000000',
    vesting: { tag: 'LotVestingNone', value: {} },
    snapshot: null,
    last_event_date: '2024-02-01',
    splits_applied: [],
    holds: [
      {
        hold_id: 'hold-1',
        hold_type: 'OcfHoldTypeRegisterSettlement',
        reference: 'settlement-1',
        date: '2024-02-01',
        quantity: '1500.0000000000',
        void: false,
      },
    ],
    hold_events_through: '2024-02-01',
    settlement_history: true,
    delivery: null,
    seq: '1',
    references: '2',
    also_from: [{ object_type: 'OcfObjectTypeTxStockTransfer', object_id: 'TR-2' }],
    ended: null,
    ...payload,
  };
  return createdEvent(
    contractId,
    Fairmint.OpenCapTable.StockLot.StockLot.templateId,
    { context, ...lot },
    [registerContractView({ cap_table_id: context.cap_table_id, kind: 'STOCK_SECURITY', key: lot.security_id })],
    context,
    options
  );
}

export interface NonStockSecurityPayload {
  security_id: string;
  issuance: unknown;
  stakeholder_id: string;
  written_by: unknown;
  ended: unknown;
  references: string;
  acts: unknown[];
}

export function nonStockEvent(
  contractId: string,
  payload: Partial<NonStockSecurityPayload> = {},
  options: { context?: RegisterContext } & CreatedEventOverrides = {}
): Record<string, unknown> {
  const context = options.context ?? CONTEXT;
  const security: NonStockSecurityPayload = {
    security_id: 'warrant-security-1',
    issuance: { object_type: 'OcfObjectTypeTxWarrantIssuance', object_id: 'warrant-1' },
    stakeholder_id: STAKEHOLDER_ID,
    written_by: null,
    ended: null,
    references: '0',
    acts: [],
    ...payload,
  };
  return createdEvent(
    contractId,
    Fairmint.OpenCapTable.NonStockSecurity.NonStockSecurity.templateId,
    { context, ...security },
    [
      registerContractView({
        cap_table_id: context.cap_table_id,
        kind: 'NON_STOCK_SECURITY',
        key: security.security_id,
      }),
    ],
    context,
    options
  );
}

export function classSplitsEvent(
  contractId: string,
  stockClassId: string,
  splits: unknown[] = [],
  options: { context?: RegisterContext } & CreatedEventOverrides = {}
): Record<string, unknown> {
  const context = options.context ?? CONTEXT;
  return createdEvent(
    contractId,
    Fairmint.OpenCapTable.StockClassSplits.StockClassSplits.templateId,
    { context, stock_class_id: stockClassId, splits },
    [registerContractView({ cap_table_id: context.cap_table_id, kind: 'STOCK_CLASS_EPOCH', key: stockClassId })],
    context,
    options
  );
}

export function shardEvent(
  contractId: string,
  prefix: string,
  claimed: string[] = [],
  options: { context?: RegisterContext } & CreatedEventOverrides = {}
): Record<string, unknown> {
  const context = options.context ?? CONTEXT;
  return createdEvent(
    contractId,
    Fairmint.OpenCapTable.OcfIdShard.OcfIdShard.templateId,
    { context, prefix, claimed: { map: claimed.map((hash) => [hash, {}]) } },
    [registerContractView({ cap_table_id: context.cap_table_id, kind: 'OCF_ID_SHARD', key: prefix })],
    context,
    options
  );
}

/** An active-contracts WebSocket item for a created event. */
export function acsItem(event: unknown): Record<string, unknown> {
  return {
    workflowId: '',
    contractEntry: {
      JsActiveContract: { createdEvent: event, synchronizerId: 'global::1220', reassignmentCounter: 0 },
    },
  };
}

export const FOUNDERS_SECURITY_ID = 'test-security-founders-001';
export const COMMON_CLASS_ID = 'test-stock-class-common-001';
export const STAKEHOLDER_ID = 'test-stakeholder-individual-001';
export const STAKEHOLDER_CLAIM = claimHash(
  'object',
  objectClaimId({ objectType: 'STAKEHOLDER', objectId: STAKEHOLDER_ID })
);
export const STAKEHOLDER_SHARD_PREFIX = coveringShardPrefix(STAKEHOLDER_CLAIM, new Set(INITIAL_SHARD_PREFIXES)) ?? '';

const issuer = damlData('issuer', loadFixture('production/issuer/basic.json'));
const stakeholder = damlData('stakeholder', loadFixture('production/stakeholder/individual.json'));
const stockClass = damlData('stockClass', loadFixture('production/stockClass/common.json'));
const issuance = damlData('stockIssuance', loadFixture('production/stockIssuance/founders-stock.json'));
const acceptance = damlData('stockAcceptance', {
  ...loadFixture<Record<string, unknown>>('synthetic/stockAcceptance.json'),
  security_id: FOUNDERS_SECURITY_ID,
  date: '2024-01-20',
});
/** A settlement hold's `StockHoldOcfData`, as the register writes it. */
export const HOLD_DATA = {
  id: 'hold-1',
  date: '2024-02-01',
  hold_type: 'OcfHoldTypeRegisterSettlement',
  reason_text: 'Shares held for the settlement of a trade at the register',
  reference: 'settlement-1',
  security_id: FOUNDERS_SECURITY_ID,
  comments: [],
  quantity: '1500.0000000000',
};

export const BOOK_DATA = { issuer, stakeholder, stockClass, issuance, acceptance };

/** The book's created events, the anchor first; `offset` is where each was created. */
export function bookEvents(context: RegisterContext = CONTEXT): Array<Record<string, unknown>> {
  return [
    anchorEvent('cid-anchor', context, { offset: 1 }),
    recordEvent('cid-issuer', 'issuer', issuer, { context, offset: 1 }),
    recordEvent('cid-stakeholder', 'stakeholder', stakeholder, { context, offset: 2 }),
    recordEvent('cid-class', 'stockClass', stockClass, { context, offset: 3 }),
    classSplitsEvent('cid-splits', COMMON_CLASS_ID, [], { context, offset: 3 }),
    recordEvent('cid-issuance', 'stockIssuance', issuance, { context, offset: 4 }),
    recordEvent('cid-acceptance', 'stockAcceptance', acceptance, { context, offset: 5 }),
    recordEvent('cid-hold', 'stockHold', HOLD_DATA, { context, offset: 6 }),
    lotEvent('cid-lot', {}, { context, offset: 6 }),
    ...INITIAL_SHARD_PREFIXES.map((prefix) =>
      shardEvent(`cid-shard-${prefix}`, prefix, prefix === STAKEHOLDER_SHARD_PREFIX ? [STAKEHOLDER_CLAIM] : [], {
        context,
        offset: prefix === STAKEHOLDER_SHARD_PREFIX ? 2 : 1,
      })
    ),
  ];
}

/** The anchor read: the anchor events of the given books (a template filter, so no views). */
export function anchorItems(...anchors: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  return anchors.map((anchor) => acsItem({ ...anchor, interfaceViews: [] }));
}
