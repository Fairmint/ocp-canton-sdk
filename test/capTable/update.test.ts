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
import type { StateRestatement, UpdateOperation } from '../../src/types/register';
import { baseBook, stakeholder } from '../register/bookFixtures';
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

const STATE: StateRestatement = {
  security_id: 'S-A1',
  issue_date: '2024-01-01',
  last_event_date: '2024-02-01',
  origin_transaction_id: 'ISS-S-A1',
  quantity: '900.0',
  stakeholder_id: 'SH-A',
  stock_class_id: 'CLS-A',
  vesting: { kind: 'none' },
  snapshot: null,
  accelerated_since_snapshot: null,
  derived_ids: false,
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
  states: [['S-B1', 'state-S-B1']],
  epochs: [['CLS-A', 'epoch-CLS-A-2']],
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
      .stockTransfer({ transfer: TRANSFER, resulting: [toBuyer], balance })
      .stockConsolidation({ consolidation, resultingIssuance: consolidated })
      .vestingSnapshot({ securityId: 'S-V1', asOf: '2025-03-01', vested: '40.50' })
      .preSplitShard('00000000')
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
    expect(argument.operations).toEqual(
      [
        { tag: 'ApplyRecord', value: convertToDaml('stakeholder', STAKEHOLDER) },
        {
          tag: 'ApplyStockTransfer',
          value: {
            transfer: convertToDamlData('stockTransfer', TRANSFER),
            resulting: [convertToDamlData('stockIssuance', toBuyer)],
            balance: convertToDamlData('stockIssuance', balance),
          },
        },
        {
          tag: 'ApplyStockConsolidation',
          value: {
            consolidation: convertToDamlData('stockConsolidation', consolidation),
            resulting_issuance: convertToDamlData('stockIssuance', consolidated),
          },
        },
        { tag: 'ApplyVestingSnapshot', value: { security_id: 'S-V1', as_of: '2025-03-01', vested: '40.5' } },
        { tag: 'ApplyPreSplitShard', value: { prefix: '00000000' } },
      ].map((value) => ({ tag: 'UpdateCreate', value }))
    );
  });

  it('writes a stock event without a balance as None', () => {
    const cancellation = {
      object_type: 'TX_STOCK_CANCELLATION' as const,
      id: 'CX-1',
      date: '2025-03-01',
      security_id: 'S-A1',
      quantity: '1000',
      reason_text: 'Repriced',
    };
    const [operation] = argumentOf(new CapTableUpdate(PARAMS).stockCancellation({ cancellation }).build()).operations;
    expect(operation).toEqual({
      tag: 'UpdateCreate',
      value: {
        tag: 'ApplyStockCancellation',
        value: { cancellation: convertToDamlData('stockCancellation', cancellation), balance: null },
      },
    });
  });

  it('builds corrections, class operations and a batch’s ID in the order given', () => {
    const corrected = issuance({ quantity: '900' });
    const command = new CapTableUpdate({ ...PARAMS, batchId: 'batch-1' })
      .freezeClass('CLS-A')
      .edit('stockIssuance', corrected)
      .setState(STATE)
      .delete('stakeholder', 'SH-B')
      .endState('S-A9')
      .withdrawSplit('CLS-A')
      .unfreezeClass('CLS-A')
      .build();
    const argument = argumentOf(command);
    expect(argument.batch_id).toBe('batch-1');
    expect(argument.operations).toEqual([
      { tag: 'UpdateFreezeClass', value: 'CLS-A' },
      { tag: 'UpdateCorrect', value: { tag: 'RestateEdit', value: convertToDaml('stockIssuance', corrected) } },
      {
        tag: 'UpdateCorrect',
        value: {
          tag: 'RestateSetState',
          value: {
            ...STATE,
            quantity: '900',
            vesting: { tag: 'StockVestingNone', value: {} },
            seq: null,
            hold_events_through: null,
          },
        },
      },
      {
        tag: 'UpdateCorrect',
        value: { tag: 'RestateDelete', value: { object_type: 'OcfObjectTypeStakeholder', object_id: 'SH-B' } },
      },
      { tag: 'UpdateCorrect', value: { tag: 'RestateEndState', value: 'S-A9' } },
      { tag: 'UpdateWithdrawSplit', value: 'CLS-A' },
      { tag: 'UpdateUnfreezeClass', value: 'CLS-A' },
    ]);
  });

  it('builds a split’s unit settlement', () => {
    const event = { objectType: 'TX_STOCK_TRANSFER' as const, objectId: 'TR-1' };
    const operations: UpdateOperation[] = [
      { kind: 'splitUnitsIssuance', splitId: 'SPLIT-1', issuanceId: 'ISS-S-A1', mode: 'scaled' },
      {
        kind: 'splitUnitsIssuance',
        splitId: 'SPLIT-1',
        issuanceId: 'test-1:issuance',
        mode: 'stated',
        writtenBy: { event, sourceSeq: 2 },
      },
      {
        kind: 'splitUnitsEvent',
        splitId: 'SPLIT-1',
        event,
        originIssuanceIds: ['ISS-S-A1'],
        originOffsets: ['0'],
        outputIssuanceIds: ['ISS-S-B1'],
      },
      { kind: 'splitUnitsHold', splitId: 'SPLIT-1', holdId: 'H-1', originIssuanceId: 'ISS-S-A1', originOffset: '1.50' },
      { kind: 'splitUnitsState', splitId: 'SPLIT-1', securityId: 'S-B1', offset: '0' },
    ];
    const record = { object_type: 'OcfObjectTypeTxStockTransfer', object_id: 'TR-1' };
    expect(argumentOf(buildUpdateCommand(PARAMS, operations)).operations).toEqual(
      [
        {
          tag: 'SplitUnitsIssuance',
          value: { split_id: 'SPLIT-1', issuance_id: 'ISS-S-A1', mode: 'SplitScaled', written_by: null },
        },
        {
          tag: 'SplitUnitsIssuance',
          value: {
            split_id: 'SPLIT-1',
            issuance_id: 'test-1:issuance',
            mode: 'SplitStated',
            written_by: { record, source_seq: '2' },
          },
        },
        {
          tag: 'SplitUnitsEvent',
          value: {
            split_id: 'SPLIT-1',
            record,
            origin_issuance_ids: ['ISS-S-A1'],
            origin_offsets: ['0'],
            output_issuance_ids: ['ISS-S-B1'],
          },
        },
        {
          tag: 'SplitUnitsHold',
          value: { split_id: 'SPLIT-1', hold_id: 'H-1', origin_issuance_id: 'ISS-S-A1', origin_offset: '1.5' },
        },
        { tag: 'SplitUnitsState', value: { split_id: 'SPLIT-1', security_id: 'S-B1', offset: '0' } },
      ].map((value) => ({ tag: 'UpdateCorrect', value }))
    );
  });

  it('takes any number of operations but not none', () => {
    expect(() => new CapTableUpdate(PARAMS).build()).toThrow('CapTable_Update needs at least one operation');
    const many = Array.from({ length: 1200 }, (_, n): UpdateOperation => ({ kind: 'endState', securityId: `S-${n}` }));
    expect(argumentOf(buildUpdateCommand(PARAMS, many)).operations).toHaveLength(1200);
  });

  it('refuses at the call what no update can carry', () => {
    const update = () => new CapTableUpdate(PARAMS);
    expect(() => update().operation({ kind: 'record', type: 'issuer', data: {} } as never)).toThrow(
      'the issuer record is written when the cap table is created'
    );
    expect(() => update().operation({ kind: 'record', type: 'stockTransfer', data: TRANSFER } as never)).toThrow(
      'write a stock transfer with its issuances'
    );
    expect(() => update().operation({ kind: 'edit', type: 'stockHold', data: { id: 'H-1' } } as never)).toThrow(
      'hold records are never restated'
    );
    expect(() => update().operation({ kind: 'delete', type: 'issuer', objectId: 'ISS-1' } as never)).toThrow(
      'Not an entity type an update deletes'
    );
    expect(() => update().operation({ kind: 'apply' } as never)).toThrow('Unknown CapTable_Update operation kind');
    expect(() => update().operation({ kind: 'endState', securityId: 'S-1', extra: 1 } as never)).toThrow(
      OcpValidationError
    );
    expect(() => update().preSplitShard('0000')).toThrow('A shard prefix is 8 to 256 bits');
    expect(() => update().create('stakeholder', { ...STAKEHOLDER, id: 7 } as never)).toThrow(OcpValidationError);
    const { accelerated_since_snapshot: _, ...unstated } = STATE;
    expect(() => update().setState(unstated as StateRestatement)).toThrow(
      'A restated state states the shares accelerated since its snapshot'
    );
    const { derived_ids: __, ...unsure } = STATE;
    expect(() => update().setState(unsure as StateRestatement)).toThrow(
      'A restated state states whether the register ever chose an ID under its security (true when unsure)'
    );
    expect(() => update().setState({ ...STATE, derived_ids: 'false' } as never)).toThrow(OcpValidationError);
    expect(() => update().setState({ ...STATE, seq: -1 })).toThrow("a state's seq is not negative");
  });

  it('resolves the inputs from a key index, and refuses what the book does not hold', () => {
    const withIndex = { capTableContractId: ANCHOR, transferAgent: TRANSFER_AGENT, index: baseBook().index() };
    const command = new CapTableUpdate(withIndex).edit('stakeholder', stakeholder('SH-B')).build();
    expect(argumentOf(command).inputs.records).toEqual([{ tag: 'OcfRecordCidStakeholder', value: 'cid-SH-B' }]);
    expect(() => new CapTableUpdate(withIndex).endState('S-X').build()).toThrow(
      expect.objectContaining({ classification: 'register_inputs_missing' })
    );
    expect(() =>
      new CapTableUpdate({ capTableContractId: ANCHOR, transferAgent: TRANSFER_AGENT }).endState('S-X').build()
    ).toThrow('Give the update its inputs, or a key index to resolve them from');
  });

  it('keeps per-operation metadata and clears', () => {
    const update = new CapTableUpdate(PARAMS)
      .create('stakeholder', STAKEHOLDER)
      .delete('stockClass', 'CLS-X')
      .setState(STATE)
      .freezeClass('CLS-A');
    expect(update.getDetailedSummary()).toEqual([
      { index: 0, kind: 'record', entityType: 'stakeholder', id: 'SH-B' },
      { index: 1, kind: 'delete', entityType: 'stockClass', id: 'CLS-X' },
      { index: 2, kind: 'setState', securityId: 'S-A1' },
      { index: 3, kind: 'freezeClass', id: 'CLS-A' },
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
    expect([...result.states]).toEqual([['S-B1', 'state-S-B1']]);
    expect([...result.epochs]).toEqual([['CLS-A', 'epoch-CLS-A-2']]);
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
      states: [
        ['A', 'state-1'],
        ['A 1', 'state-2'],
      ],
    };
    const result = readUpdateResult(transaction([anchorExercise('CapTable_Update', created)]));
    expect(new Set(result.records.map((record) => record.contractId))).toEqual(new Set(['cid-terms', 'cid-class']));
    expect(result.states).toEqual(
      new Map([
        ['A', 'state-1'],
        ['A 1', 'state-2'],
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
