import { Fairmint, OCP_TEMPLATES } from '@fairmint/open-captable-protocol-daml-js';
import { OcpValidationError } from '../../src/errors';
import {
  buildBeginBatchCommand,
  buildEndBatchCommand,
  readBeginBatchResult,
  readEndBatchResult,
} from '../../src/functions/OpenCapTable/capTable/batch';
import { convertToDaml, convertToDamlData } from '../../src/functions/OpenCapTable/capTable/ocfToDaml';
import { buildUpdateCommand, CapTableUpdate, readUpdateResult } from '../../src/functions/OpenCapTable/capTable/update';
import type { LotCorrection, UpdateOperation } from '../../src/types/register';
import { baseBook, stakeholder, stockIssuance } from '../register/bookFixtures';
import {
  ANCHOR,
  anchorExercise,
  DAML_INPUTS,
  decodeChoice,
  exerciseOf,
  INPUTS,
  issuance,
  STAKEHOLDER,
  transaction,
  TRANSFER,
  TRANSFER_AGENT,
} from './capTableFixtures';

const PARAMS = { capTableContractId: ANCHOR, transferAgent: TRANSFER_AGENT, inputs: INPUTS };

function argumentOf(command: { command: unknown }): Fairmint.OpenCapTable.CapTable.CapTable_Update {
  return decodeChoice(Fairmint.OpenCapTable.CapTable.CapTable_Update, exerciseOf(command).choiceArgument);
}

const CORRECTION: LotCorrection = {
  security_id: 'S-A1',
  last_event_date: '2024-02-01',
  vesting: { kind: 'tranches', tranches: [{ date: '2025-01-01', amount: '900.0' }] },
  snapshot: null,
};

const RESULT = {
  records: [
    [
      { object_type: 'OcfObjectTypeStakeholder', object_id: 'SAME-ID' },
      { tag: 'OcfRecordCidStakeholder', value: 'cid-stakeholder' },
    ],
    [
      { object_type: 'OcfObjectTypeTxStockIssuance', object_id: 'SAME-ID' },
      { tag: 'OcfRecordCidStockIssuance', value: 'cid-issuance' },
    ],
  ],
  lots: [['S-B1', 'lot-S-B1']],
  non_stock: [['S-W1', 'non-stock-S-W1']],
  class_splits: [['CLS-A', 'splits-CLS-A-2']],
  shards: [['00000000', 'shard-a']],
};

describe('CapTableUpdate', () => {
  it('builds CapTable_Update as the transfer agent, creates in their generated shape', () => {
    const toBuyer = issuance({ id: 'ISS-S-B1', security_id: 'S-B1', stakeholder_id: 'SH-B', quantity: '400' });
    const balance = issuance({ id: 'ISS-S-A2', security_id: 'S-A2', quantity: '600' });
    const consolidation = {
      object_type: 'TX_STOCK_CONSOLIDATION' as const,
      id: 'CON-1',
      date: '2025-04-01',
      security_ids: ['S-A2', 'S-A3'],
      resulting_security_id: 'S-A4',
    };
    const consolidated = issuance({ id: 'ISS-S-A4', security_id: 'S-A4', quantity: '700' });

    const command = new CapTableUpdate(PARAMS)
      .create('stakeholder', STAKEHOLDER)
      .create('stockTransfer', TRANSFER, [toBuyer, balance])
      .create('stockConsolidation', consolidation, [consolidated])
      .vestingSnapshot({ securityId: 'S-V1', asOf: '2025-03-01', vested: '40.50' })
      .splitShard('00000000')
      .build();

    expect(command.actAs).toEqual([TRANSFER_AGENT]);
    expect(command.disclosedContracts).toEqual([]);
    expect(exerciseOf(command)).toMatchObject({
      templateId: OCP_TEMPLATES.capTable,
      contractId: ANCHOR,
      choice: 'CapTable_Update',
    });
    const argument = argumentOf(command);
    expect(argument.batch_id).toBeNull();
    expect(argument.inputs).toEqual(DAML_INPUTS);
    expect(argument.operations).toEqual([
      { tag: 'UpdateCreate', value: { record: convertToDaml('stakeholder', STAKEHOLDER), outputs: [] } },
      {
        tag: 'UpdateCreate',
        value: {
          record: convertToDaml('stockTransfer', TRANSFER),
          outputs: [convertToDamlData('stockIssuance', toBuyer), convertToDamlData('stockIssuance', balance)],
        },
      },
      {
        tag: 'UpdateCreate',
        value: {
          record: convertToDaml('stockConsolidation', consolidation),
          outputs: [convertToDamlData('stockIssuance', consolidated)],
        },
      },
      { tag: 'UpdateVestingSnapshot', value: { security_id: 'S-V1', as_of: '2025-03-01', vested: '40.5' } },
      { tag: 'UpdateSplitShard', value: { prefix: '00000000' } },
    ]);
  });

  it('builds corrections and a batch’s ID in the order given', () => {
    const corrected = issuance({ quantity: '900' });
    const command = new CapTableUpdate({ ...PARAMS, batchId: 'batch-1' })
      .edit('stockIssuance', corrected)
      .delete('stakeholder', 'SH-B')
      .correctLot(CORRECTION)
      .correctLot({ ...CORRECTION, security_id: 'S-A2', vesting: null })
      .correctLot({
        ...CORRECTION,
        security_id: 'S-A3',
        vesting: { kind: 'on_terms', vesting_terms_id: 'VT' },
        snapshot: { as_of: '2024-02-01', vested: '10.0' },
      })
      .build();
    const argument = argumentOf(command);
    expect(argument.batch_id).toBe('batch-1');
    expect(argument.operations).toEqual([
      { tag: 'UpdateEdit', value: { record: convertToDaml('stockIssuance', corrected) } },
      { tag: 'UpdateDelete', value: { object: { object_type: 'OcfObjectTypeStakeholder', object_id: 'SH-B' } } },
      {
        tag: 'UpdateCorrectLot',
        value: {
          security_id: 'S-A1',
          last_event_date: '2024-02-01',
          vesting: { tag: 'LotVestingTranches', value: [{ date: '2025-01-01', amount: '900' }] },
          snapshot: null,
        },
      },
      {
        tag: 'UpdateCorrectLot',
        value: { security_id: 'S-A2', last_event_date: '2024-02-01', vesting: null, snapshot: null },
      },
      {
        tag: 'UpdateCorrectLot',
        value: {
          security_id: 'S-A3',
          last_event_date: '2024-02-01',
          vesting: { tag: 'LotVestingOnTerms', value: 'VT' },
          snapshot: { as_of: '2024-02-01', vested: '10' },
        },
      },
    ]);
  });

  it('takes any number of operations but not none', () => {
    expect(() => new CapTableUpdate(PARAMS).build()).toThrow('CapTable_Update needs at least one operation');
    const many = Array.from({ length: 1200 }, (_, n): UpdateOperation => ({
      kind: 'delete',
      type: 'stakeholder',
      objectId: `SH-${n}`,
    }));
    expect(argumentOf(buildUpdateCommand(PARAMS, many)).operations).toHaveLength(1200);
  });

  it('refuses at the call what no update can carry', () => {
    const update = () => new CapTableUpdate(PARAMS);
    const refused = (operation: object): jest.JestMatchers<unknown> =>
      expect(() => update().operation(operation as never));
    refused({ kind: 'create', type: 'issuer', data: {} }).toThrow(
      'the issuer record is written when the cap table is created'
    );
    refused({ kind: 'create', type: 'stockHold', data: {} }).toThrow('holds are placed by CapTable_PlaceHolds');
    refused({ kind: 'create', type: 'stakeholder', data: STAKEHOLDER, outputs: [issuance()] }).toThrow(
      'a stakeholder is not a stock event and takes no outputs'
    );
    refused({ kind: 'edit', type: 'stockHold', data: { id: 'H-1' } }).toThrow('hold records are never corrected');
    refused({ kind: 'delete', type: 'issuer', objectId: 'ISS-1' }).toThrow('Not an entity type an update deletes');
    refused({ kind: 'apply' }).toThrow('Unknown CapTable_Update operation kind');
    refused({ kind: 'delete', type: 'stakeholder', objectId: 'SH-1', extra: 1 }).toThrow(OcpValidationError);
    refused({ kind: 'correctLot', lot: { ...CORRECTION, last_event_date: '2024-2-1' } }).toThrow(
      'Expected a Daml Date (YYYY-MM-DD)'
    );
    refused({ kind: 'correctLot', lot: { ...CORRECTION, vesting: { kind: 'monthly' } } }).toThrow(
      'Unknown lot vesting kind'
    );
    refused({ kind: 'correctLot', lot: { security_id: 'S-A1', last_event_date: '2024-02-01' } }).toThrow(
      OcpValidationError
    );
    expect(() => update().splitShard('0000')).toThrow('A shard prefix is 8 to 256 bits');
    expect(() => update().create('stakeholder', { ...STAKEHOLDER, id: 7 } as never)).toThrow(OcpValidationError);
  });

  it('refuses a delete of what the other records of the book name', () => {
    const update = () =>
      new CapTableUpdate({ capTableContractId: ANCHOR, transferAgent: TRANSFER_AGENT, index: baseBook().index() });
    expect(() => update().delete('stakeholder', 'SH-A').build()).toThrow(
      'The update deletes what other records still name: stockIssuance ISS-A1 names stakeholder SH-A'
    );
    expect(() => update().delete('stockClass', 'CLS-A').build()).toThrow('names stockClass CLS-A');
    // Nothing names it, it is written again, or what names it goes too or names another one
    expect(update().delete('stakeholder', 'SH-B').build()).toBeDefined();
    expect(update().delete('stakeholder', 'SH-A').create('stakeholder', stakeholder('SH-A')).build()).toBeDefined();
    expect(update().delete('stockIssuance', 'ISS-A1').delete('stakeholder', 'SH-A').build()).toBeDefined();
    const moved = stockIssuance({ stakeholder_id: 'SH-B' });
    expect(update().edit('stockIssuance', moved).delete('stakeholder', 'SH-A').build()).toBeDefined();
  });

  it('resolves the inputs from a key index, and refuses what the book does not hold', () => {
    const withIndex = { capTableContractId: ANCHOR, transferAgent: TRANSFER_AGENT, index: baseBook().index() };
    const command = new CapTableUpdate(withIndex).edit('stakeholder', stakeholder('SH-B')).build();
    expect(argumentOf(command).inputs.records).toEqual([{ tag: 'OcfRecordCidStakeholder', value: 'cid-SH-B' }]);
    expect(() => new CapTableUpdate(withIndex).delete('stakeholder', 'SH-X').build()).toThrow(
      expect.objectContaining({ classification: 'register_inputs_missing' })
    );
    expect(() =>
      new CapTableUpdate({ capTableContractId: ANCHOR, transferAgent: TRANSFER_AGENT })
        .delete('stakeholder', 'SH-X')
        .build()
    ).toThrow('Give the update its inputs, or a key index to resolve them from');
  });

  it('keeps per-operation metadata and clears', () => {
    const update = new CapTableUpdate(PARAMS)
      .create('stakeholder', STAKEHOLDER)
      .delete('stockClass', 'CLS-X')
      .correctLot(CORRECTION)
      .splitShard('00000000');
    expect(update.getDetailedSummary()).toEqual([
      { index: 0, kind: 'create', entityType: 'stakeholder', id: 'SH-B' },
      { index: 1, kind: 'delete', entityType: 'stockClass', id: 'CLS-X' },
      { index: 2, kind: 'correctLot', securityId: 'S-A1' },
      { index: 3, kind: 'splitShard', id: '00000000' },
    ]);
    expect(update.size).toBe(4);
    expect(update.clear().isEmpty).toBe(true);
  });
});

describe('readUpdateResult', () => {
  it('decodes what the update created, two records of one ID told apart by type', () => {
    const response = transaction([anchorExercise('CapTable_Update', RESULT)]);
    const result = readUpdateResult(response, { capTableContractId: ANCHOR });
    expect(result.records).toEqual([
      { entityType: 'stakeholder', objectId: 'SAME-ID', contractId: 'cid-stakeholder' },
      { entityType: 'stockIssuance', objectId: 'SAME-ID', contractId: 'cid-issuance' },
    ]);
    expect([...result.lots]).toEqual([['S-B1', 'lot-S-B1']]);
    expect([...result.nonStock]).toEqual([['S-W1', 'non-stock-S-W1']]);
    expect([...result.classSplits]).toEqual([['CLS-A', 'splits-CLS-A-2']]);
    expect([...result.shards]).toEqual([['00000000', 'shard-a']]);
  });

  it("decodes maps in the ledger's key order, which is not the codec's", () => {
    // The ledger orders records by the object type's place in its enum, and "A" before "A 1"
    const created = {
      ...RESULT,
      records: [
        [
          { object_type: 'OcfObjectTypeVestingTerms', object_id: 'VT' },
          { tag: 'OcfRecordCidVestingTerms', value: 'cid-terms' },
        ],
        [
          { object_type: 'OcfObjectTypeStockClass', object_id: 'CLS' },
          { tag: 'OcfRecordCidStockClass', value: 'cid-class' },
        ],
      ],
      lots: [
        ['A', 'lot-1'],
        ['A 1', 'lot-2'],
      ],
    };
    const result = readUpdateResult(transaction([anchorExercise('CapTable_Update', created)]));
    expect(new Set(result.records.map((record) => record.contractId))).toEqual(new Set(['cid-terms', 'cid-class']));
    expect(result.lots).toEqual(
      new Map([
        ['A', 'lot-1'],
        ['A 1', 'lot-2'],
      ])
    );
  });

  it('refuses a transaction without a result, and one that does not decode', () => {
    expect(() => readUpdateResult(transaction([]))).toThrow('CapTable_Update result not found in transaction');
    expect(() => readUpdateResult(transaction([anchorExercise('CapTable_Update', { records: 'none' })]))).toThrow(
      expect.objectContaining({ source: 'CapTable_Update.exerciseResult' })
    );
  });
});

describe('batches', () => {
  it('begins and ends one by its ID, and reads the recreated anchor', () => {
    const params = { capTableContractId: ANCHOR, transferAgent: TRANSFER_AGENT, batchId: 'batch-1' };
    expect(exerciseOf(buildBeginBatchCommand(params))).toMatchObject({
      choice: 'CapTable_BeginBatch',
      choiceArgument: { batch_id: 'batch-1' },
    });
    const end = buildEndBatchCommand(params);
    expect(exerciseOf(end)).toMatchObject({ choice: 'CapTable_EndBatch', choiceArgument: { batch_id: 'batch-1' } });
    expect(end.actAs).toEqual([TRANSFER_AGENT]);
    expect(readBeginBatchResult(transaction([anchorExercise('CapTable_BeginBatch', 'anchor-batching')]))).toBe(
      'anchor-batching'
    );
    expect(
      readEndBatchResult(transaction([anchorExercise('CapTable_EndBatch', 'anchor-2')]), { capTableContractId: ANCHOR })
    ).toBe('anchor-2');
    expect(() => buildBeginBatchCommand({ ...params, batchId: '' })).toThrow("Validation error at 'batchId'");
  });
});
