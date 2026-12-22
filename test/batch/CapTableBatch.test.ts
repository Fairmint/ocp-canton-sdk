/** Unit tests for CapTableBatch fluent builder. */

import { CapTable } from '@fairmint/open-captable-protocol-daml-js/lib/Fairmint/OpenCapTable/CapTable/module';
import { OcpErrorCodes, OcpValidationError } from '../../src/errors';
import type { CapTableBatchCapacityCheck, CapTableBatchOperations } from '../../src/functions/OpenCapTable/capTable';
import { buildUpdateCapTableCommand, CapTableBatch, ENTITY_TAG_MAP } from '../../src/functions/OpenCapTable/capTable';
import type {
  OcfStakeholder,
  OcfStockClass,
  OcfStockClassConversionRatioAdjustment,
  OcfStockClassSplit,
} from '../../src/types';
import { requireDefined } from '../../src/utils/requireDefined';

const envelopeStakeholder: OcfStakeholder = {
  object_type: 'STAKEHOLDER',
  id: 'stakeholder-envelope',
  name: { legal_name: 'Envelope Stakeholder' },
  stakeholder_type: 'INDIVIDUAL',
};

describe('CapTableBatch', () => {
  describe('fluent builder API', () => {
    it('should create an empty batch', () => {
      const batch = new CapTableBatch({
        capTableContractId: 'cap-table-123',
        actAs: ['party-1'],
      });

      expect(batch.isEmpty).toBe(true);
      expect(batch.size).toBe(0);
    });

    it('should add create operations', () => {
      const batch = new CapTableBatch({
        capTableContractId: 'cap-table-123',
        actAs: ['party-1'],
      });

      const stakeholderData: OcfStakeholder = {
        object_type: 'STAKEHOLDER',
        id: 'sh-123',
        name: { legal_name: 'John Doe' },
        stakeholder_type: 'INDIVIDUAL',
      };

      batch.create('stakeholder', stakeholderData);

      expect(batch.isEmpty).toBe(false);
      expect(batch.size).toBe(1);
    });

    it('should reject schema-invalid create payloads at write boundary', () => {
      const batch = new CapTableBatch({
        capTableContractId: 'cap-table-123',
        actAs: ['party-1'],
      });

      const invalidStakeholder = {
        object_type: 'STAKEHOLDER',
        id: 'sh-123',
        name: { legal_name: 'John Doe' },
        stakeholder_type: 'INDIVIDUAL',
        unexpected_field: 'not allowed by strict schema',
      };

      expect(() => batch.create('stakeholder', invalidStakeholder as unknown as OcfStakeholder)).toThrow(
        OcpValidationError
      );
      expect(() => batch.create('stakeholder', invalidStakeholder as unknown as OcfStakeholder)).toThrow(
        'unexpected_field'
      );
    });

    it('should accept deprecated stakeholder relationship field via canonicalization', () => {
      const batch = new CapTableBatch({
        capTableContractId: 'cap-table-123',
        actAs: ['party-1'],
      });

      const stakeholderWithDeprecatedField = {
        object_type: 'STAKEHOLDER',
        id: 'sh-123',
        name: { legal_name: 'John Doe' },
        stakeholder_type: 'INDIVIDUAL',
        current_relationship: 'INVESTOR',
      };

      expect(() => batch.create('stakeholder', stakeholderWithDeprecatedField as OcfStakeholder)).not.toThrow();
      expect(batch.size).toBe(1);
    });

    it('should reject non-schema stock class split ratio fields', () => {
      const batch = new CapTableBatch({
        capTableContractId: 'cap-table-123',
        actAs: ['party-1'],
      });

      const invalidSplitData = {
        object_type: 'TX_STOCK_CLASS_SPLIT',
        id: 'split-123',
        date: '2024-01-15',
        stock_class_id: 'sc-123',
        split_ratio_numerator: '2',
        split_ratio_denominator: '1',
      } as unknown as OcfStockClassSplit;

      const create = () => batch.create('stockClassSplit', invalidSplitData);

      expect(create).toThrow(OcpValidationError);
      expect(create).toThrow('split_ratio_numerator');
      expect(batch.size).toBe(0);
    });

    it('should accept the canonical stock class conversion ratio mechanism', () => {
      const batch = new CapTableBatch({
        capTableContractId: 'cap-table-123',
        actAs: ['party-1'],
      });

      const ratioData: OcfStockClassConversionRatioAdjustment = {
        object_type: 'TX_STOCK_CLASS_CONVERSION_RATIO_ADJUSTMENT',
        id: 'ratio-123',
        date: '2024-01-15',
        stock_class_id: 'sc-123',
        new_ratio_conversion_mechanism: {
          type: 'RATIO_CONVERSION',
          conversion_price: { amount: '0', currency: 'USD' },
          ratio: { numerator: '11', denominator: '10' },
          rounding_type: 'NORMAL',
        },
      };

      expect(() => batch.create('stockClassConversionRatioAdjustment', ratioData)).not.toThrow();
      const { command } = batch.build();
      if (!('ExerciseCommand' in command)) throw new Error('Expected ExerciseCommand');
      const creates = (command.ExerciseCommand.choiceArgument as { creates: unknown[] }).creates as Array<{
        tag: string;
        value: {
          id: string;
          new_ratio_conversion_mechanism: {
            ratio: { numerator: string; denominator: string };
            conversion_price: { amount: string; currency: string };
            rounding_type: string;
          };
        };
      }>;
      expect(creates).toHaveLength(1);
      expect(creates[0]?.tag).toBe('OcfCreateStockClassConversionRatioAdjustment');
      expect(creates[0]?.value.new_ratio_conversion_mechanism.ratio).toEqual({
        numerator: '11',
        denominator: '10',
      });
      expect(batch.size).toBe(1);
    });

    it('should reject non-schema stock class conversion ratio fields', () => {
      const batch = new CapTableBatch({
        capTableContractId: 'cap-table-123',
        actAs: ['party-1'],
      });

      const invalidRatioData = {
        object_type: 'TX_STOCK_CLASS_CONVERSION_RATIO_ADJUSTMENT',
        id: 'ratio-123',
        date: '2024-01-15',
        stock_class_id: 'sc-123',
        new_ratio_numerator: '11',
        new_ratio_denominator: '10',
      } as unknown as OcfStockClassConversionRatioAdjustment;

      const create = () => batch.create('stockClassConversionRatioAdjustment', invalidRatioData);

      expect(create).toThrow(OcpValidationError);
      expect(create).toThrow('new_ratio_numerator');
      expect(batch.size).toBe(0);
    });

    it('should chain multiple operations', () => {
      const batch = new CapTableBatch({
        capTableContractId: 'cap-table-123',
        actAs: ['party-1'],
      });

      const stakeholderData: OcfStakeholder = {
        object_type: 'STAKEHOLDER',
        id: 'sh-123',
        name: { legal_name: 'John Doe' },
        stakeholder_type: 'INDIVIDUAL',
      };

      const stockClassData: OcfStockClass = {
        object_type: 'STOCK_CLASS',
        id: 'sc-123',
        name: 'Common Stock',
        class_type: 'COMMON',
        default_id_prefix: 'CS-',
        initial_shares_authorized: '10000000',
        votes_per_share: '1',
        seniority: '1',
      };

      batch
        .create('stakeholder', stakeholderData)
        .create('stockClass', stockClassData)
        .edit('stakeholder', { ...stakeholderData, name: { legal_name: 'Jane Doe' } })
        .delete('document', 'doc-123');

      expect(batch.size).toBe(4);
    });

    it('should clear all operations', () => {
      const batch = new CapTableBatch({
        capTableContractId: 'cap-table-123',
        actAs: ['party-1'],
      });

      const stakeholderData: OcfStakeholder = {
        object_type: 'STAKEHOLDER',
        id: 'sh-123',
        name: { legal_name: 'John Doe' },
        stakeholder_type: 'INDIVIDUAL',
      };

      batch.create('stakeholder', stakeholderData);
      expect(batch.size).toBe(1);

      batch.clear();
      expect(batch.isEmpty).toBe(true);
    });

    it('should throw OcpValidationError when creating issuer via batch', () => {
      const batch = new CapTableBatch({
        capTableContractId: 'cap-table-123',
        actAs: ['party-1'],
      });

      const issuerData = {
        object_type: 'ISSUER' as const,
        id: 'issuer-123',
        legal_name: 'Test Corp',
        formation_date: '2024-01-01',
        country_of_formation: 'US',
        tax_ids: [],
      };

      try {
        // @ts-expect-error issuer is edit-only; exercise the runtime guard for untyped callers
        batch.create('issuer', issuerData);
        throw new Error('Expected OcpValidationError to be thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(OcpValidationError);
        const validationError = error as OcpValidationError;
        expect(validationError.message).toContain('Create operation not supported for entity type: issuer');
        expect(validationError.fieldPath).toBe('type');
        expect(validationError.code).toBe(OcpErrorCodes.INVALID_TYPE);
      }
    });

    it('should throw OcpValidationError when deleting issuer via batch', () => {
      const batch = new CapTableBatch({
        capTableContractId: 'cap-table-123',
        actAs: ['party-1'],
      });

      try {
        // @ts-expect-error issuer is edit-only; exercise the runtime guard for untyped callers
        batch.delete('issuer', 'issuer-123');
        throw new Error('Expected OcpValidationError to be thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(OcpValidationError);
        const validationError = error as OcpValidationError;
        expect(validationError.message).toContain('Delete operation not supported for entity type: issuer');
        expect(validationError.fieldPath).toBe('type');
        expect(validationError.code).toBe(OcpErrorCodes.INVALID_TYPE);
      }
    });

    it('should allow editing issuer via batch', () => {
      const batch = new CapTableBatch({
        capTableContractId: 'cap-table-123',
        actAs: ['party-1'],
      });

      const issuerData = {
        object_type: 'ISSUER' as const,
        id: 'issuer-123',
        legal_name: 'Updated Test Corp',
        formation_date: '2024-01-01',
        country_of_formation: 'US',
        tax_ids: [],
      };

      batch.edit('issuer', issuerData);

      expect(batch.isEmpty).toBe(false);
      expect(batch.size).toBe(1);

      const { command } = batch.build();
      expect(command).toHaveProperty('ExerciseCommand');
      if (!('ExerciseCommand' in command)) throw new Error('Expected ExerciseCommand');

      const choiceArg = command.ExerciseCommand.choiceArgument as {
        creates: Array<{ tag: string; value: unknown }>;
        edits: Array<{ tag: string; value: unknown }>;
        deletes: Array<{ tag: string; value: unknown }>;
      };

      expect(choiceArg.edits).toHaveLength(1);
      expect(requireDefined(choiceArg.edits[0], 'first edit operation').tag).toBe('OcfEditIssuer');
    });
  });

  describe('build()', () => {
    it('should throw error for empty batch', () => {
      const batch = new CapTableBatch({
        capTableContractId: 'cap-table-123',
        actAs: ['party-1'],
      });

      expect(() => batch.build()).toThrow('Cannot build empty batch');
    });

    it('should build command with creates', () => {
      const batch = new CapTableBatch({
        capTableContractId: 'cap-table-123',
        actAs: ['party-1'],
      });

      const stakeholderData: OcfStakeholder = {
        object_type: 'STAKEHOLDER',
        id: 'sh-123',
        name: { legal_name: 'John Doe' },
        stakeholder_type: 'INDIVIDUAL',
      };

      batch.create('stakeholder', stakeholderData);

      const { command, disclosedContracts } = batch.build();

      expect(command).toHaveProperty('ExerciseCommand');
      if (!('ExerciseCommand' in command)) throw new Error('Expected ExerciseCommand');

      expect(command.ExerciseCommand).toMatchObject({
        contractId: 'cap-table-123',
        choice: 'UpdateCapTable',
      });

      const choiceArg = command.ExerciseCommand.choiceArgument as {
        creates: Array<{ tag: string; value: unknown }>;
        edits: Array<{ tag: string; value: unknown }>;
        deletes: Array<{ tag: string; value: unknown }>;
      };

      expect(choiceArg.creates).toHaveLength(1);
      expect(requireDefined(choiceArg.creates[0], 'first create operation').tag).toBe('OcfCreateStakeholder');
      expect(choiceArg.edits).toHaveLength(0);
      expect(choiceArg.deletes).toHaveLength(0);

      // No disclosed contracts needed - CapTable choices don't reference external contracts
      expect(disclosedContracts).toHaveLength(0);
    });

    it('should build command with edits', () => {
      const batch = new CapTableBatch({
        capTableContractId: 'cap-table-123',
        actAs: ['party-1'],
      });

      const stakeholderData: OcfStakeholder = {
        object_type: 'STAKEHOLDER',
        id: 'sh-123',
        name: { legal_name: 'Jane Doe' },
        stakeholder_type: 'INDIVIDUAL',
      };

      batch.edit('stakeholder', stakeholderData);

      const { command } = batch.build();
      if (!('ExerciseCommand' in command)) throw new Error('Expected ExerciseCommand');

      const choiceArg = command.ExerciseCommand.choiceArgument as {
        creates: Array<{ tag: string; value: unknown }>;
        edits: Array<{ tag: string; value: unknown }>;
        deletes: Array<{ tag: string; value: unknown }>;
      };

      expect(choiceArg.creates).toHaveLength(0);
      expect(choiceArg.edits).toHaveLength(1);
      expect(requireDefined(choiceArg.edits[0], 'first edit operation').tag).toBe('OcfEditStakeholder');
      expect(choiceArg.deletes).toHaveLength(0);
    });

    it('should build command with deletes', () => {
      const batch = new CapTableBatch({
        capTableContractId: 'cap-table-123',
        actAs: ['party-1'],
      });

      batch.delete('document', 'doc-123');

      const { command } = batch.build();
      if (!('ExerciseCommand' in command)) throw new Error('Expected ExerciseCommand');

      const choiceArg = command.ExerciseCommand.choiceArgument as {
        creates: Array<{ tag: string; value: unknown }>;
        edits: Array<{ tag: string; value: unknown }>;
        deletes: Array<{ tag: string; value: string }>;
      };

      expect(choiceArg.creates).toHaveLength(0);
      expect(choiceArg.edits).toHaveLength(0);
      expect(choiceArg.deletes).toHaveLength(1);
      const firstDelete = requireDefined(choiceArg.deletes[0], 'first delete operation');
      expect(firstDelete.tag).toBe('OcfDeleteDocument');
      expect(firstDelete.value).toBe('doc-123');
    });

    it('should preserve raw package-id templateId when capTableContractDetails provided', () => {
      const rawLedgerTemplateId = CapTable.templateIdWithPackageId;
      const batch = new CapTableBatch({
        capTableContractId: 'cap-table-123',
        capTableContractDetails: {
          templateId: rawLedgerTemplateId,
        },
        actAs: ['party-1'],
      });

      batch.delete('stakeholder', 'sh-123');

      const { command } = batch.build();
      if (!('ExerciseCommand' in command)) throw new Error('Expected ExerciseCommand');

      expect(command.ExerciseCommand.templateId).toBe(rawLedgerTemplateId);
    });
  });

  describe('capacity', () => {
    const currentState = { entities: new Map([['stakeholder' as const, new Set(['sh-1', 'sh-2', 'sh-3'])]]) };
    const buildDelete = (capacity: Omit<CapTableBatchCapacityCheck, 'currentState'>, warn = jest.fn()) => {
      const logger = { debug: jest.fn(), info: jest.fn(), warn, error: jest.fn() };
      new CapTableBatch({
        capTableContractId: 'cap-table-123',
        actAs: ['party-1'],
        logger,
        capacity: { currentState, ...capacity },
      })
        .delete('stakeholder', 'sh-1')
        .build();
      return warn;
    };

    it('builds a batch over the limit with a warning by default', () => {
      const warn = buildDelete({ maxObjects: 2 });

      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('(3 objects) is likely over the size limit'),
        expect.objectContaining({ status: 'exceeded', objectsInView: 3, contractId: 'cap-table-123' })
      );
    });

    it('warns near the limit, says nothing below it, and survives a broken logger', () => {
      expect(buildDelete({ warnAt: 3 })).toHaveBeenCalledWith(
        expect.stringContaining('is close to the size limit'),
        expect.objectContaining({ status: 'approaching' })
      );
      expect(buildDelete({})).not.toHaveBeenCalled();
      expect(() =>
        buildDelete(
          { warnAt: 3 },
          jest.fn(() => {
            throw new Error('Logger down');
          })
        )
      ).not.toThrow();
    });

    it('needs a logger unless it refuses', () => {
      const params = { capTableContractId: 'cap-table-123', actAs: ['party-1'] };

      expect(() => new CapTableBatch({ ...params, capacity: { currentState } })).toThrow(
        expect.objectContaining({ name: 'OcpValidationError', fieldPath: 'batch.logger' })
      );
      expect(() => new CapTableBatch({ ...params, capacity: { currentState, enforce: true } })).not.toThrow();
    });

    it('refuses a batch over the limit only when asked to', () => {
      expect(() => buildDelete({ maxObjects: 2, enforce: true })).toThrow(
        expect.objectContaining({ name: 'OcpContractError', classification: 'cap_table_capacity_exceeded' })
      );
      expect(() => buildDelete({ maxObjects: 3, enforce: true })).not.toThrow();
    });
  });

  describe('execute()', () => {
    it('should throw error when no client provided', async () => {
      const batch = new CapTableBatch({
        capTableContractId: 'cap-table-123',
        actAs: ['party-1'],
      });

      batch.delete('stakeholder', 'sh-123');

      await expect(batch.execute()).rejects.toThrow('Cannot execute batch without a client');
    });

    it('should wrap submitAndWaitForTransaction errors with batch context', async () => {
      const mockClient = {
        submitAndWaitForTransaction: jest.fn().mockRejectedValue(new Error('DAML_FAILURE: Invalid contract')),
      };

      const batch = new CapTableBatch(
        {
          capTableContractId: 'cap-table-123',
          actAs: ['party-1'],
        },
        mockClient as never
      );

      batch.create('stakeholder', {
        object_type: 'STAKEHOLDER',
        id: 'sh-123',
        name: { legal_name: 'John Doe' },
        stakeholder_type: 'INDIVIDUAL',
      });

      await expect(batch.execute()).rejects.toThrow(/Batch execution failed: DAML_FAILURE: Invalid contract/);
      await expect(batch.execute()).rejects.toThrow(/\[batch: 1 creates, 0 edits, 0 deletes; types: Stakeholder\]/);
    });

    it.each([
      ['message', new Error('HTTP 400: MaxViewSizeExceeded(view size = 10500000, max = 10485760)')],
      [
        'response body',
        Object.assign(new Error('HTTP 400'), { context: { code: 'MAX_VIEW_SIZE_EXCEEDED', cause: 'Too large' } }),
      ],
      ['cause', Object.assign(new Error('Submission failed'), { cause: new Error('MaxViewSizeExceeded') })],
    ])('says that a retry cannot help when the %s names the view size limit', async (_where, ledgerError) => {
      const submitAndWaitForTransaction = jest.fn().mockRejectedValue(ledgerError);
      const batch = new CapTableBatch({ capTableContractId: 'cap-table-123', actAs: ['party-1'] }, {
        submitAndWaitForTransaction,
      } as never);

      await expect(batch.delete('stakeholder', 'sh-123').execute()).rejects.toMatchObject({
        code: OcpErrorCodes.CHOICE_FAILED,
        classification: 'cap_table_capacity_exceeded',
        message: expect.stringMatching(/^Batch execution failed: .* A retry cannot help\.$/),
      });
    });

    it('keeps the classification of any other failure', async () => {
      const submitAndWaitForTransaction = jest.fn().mockRejectedValue(new Error('DAML_FAILURE: view'));
      const batch = new CapTableBatch({ capTableContractId: 'cap-table-123', actAs: ['party-1'] }, {
        submitAndWaitForTransaction,
      } as never);

      await expect(batch.delete('stakeholder', 'sh-123').execute()).rejects.toMatchObject({
        classification: 'contract_error',
        message: expect.not.stringContaining('retry'),
      });
    });

    it('should include multiple entity types in error context', async () => {
      const mockClient = {
        submitAndWaitForTransaction: jest.fn().mockRejectedValue(new Error('Network error')),
      };

      const batch = new CapTableBatch(
        {
          capTableContractId: 'cap-table-123',
          actAs: ['party-1'],
        },
        mockClient as never
      );

      batch
        .create('stakeholder', {
          object_type: 'STAKEHOLDER',
          id: 'sh-123',
          name: { legal_name: 'John Doe' },
          stakeholder_type: 'INDIVIDUAL',
        })
        .edit('stockClass', {
          object_type: 'STOCK_CLASS',
          id: 'sc-123',
          name: 'Common Stock',
          class_type: 'COMMON',
          default_id_prefix: 'CS-',
          initial_shares_authorized: '10000000',
          votes_per_share: '1',
          seniority: '1',
        })
        .delete('document', 'doc-123');

      await expect(batch.execute()).rejects.toThrow(/\[batch: 1 creates, 1 edits, 1 deletes/);
    });

    it('should use provided commandId when executing', async () => {
      const mockClient = {
        submitAndWaitForTransaction: jest.fn().mockResolvedValue({
          transaction: {
            updateId: 'update-123',
            events: [
              {
                ExercisedEvent: {
                  choice: 'UpdateCapTable',
                  exerciseResult: {
                    updatedCapTableCid: 'cap-table-updated',
                    createdCids: [],
                    editedCids: [],
                  },
                },
              },
            ],
          },
        }),
      };

      const batch = new CapTableBatch(
        {
          capTableContractId: 'cap-table-123',
          commandId: 'retry-safe-command-1',
          actAs: ['party-1'],
        },
        mockClient as never
      );

      batch.delete('document', 'doc-123');

      const result = await batch.execute();

      expect(result.updateId).toBe('update-123');
      expect(mockClient.submitAndWaitForTransaction).toHaveBeenCalledWith(
        expect.objectContaining({
          commandId: 'retry-safe-command-1',
        })
      );
    });

    it('should pass command context and emit observability hooks when executing', async () => {
      const mockClient = {
        submitAndWaitForTransaction: jest.fn().mockResolvedValue({
          transaction: {
            updateId: 'update-123',
            events: [
              {
                ExercisedEvent: {
                  choice: 'UpdateCapTable',
                  exerciseResult: {
                    updatedCapTableCid: 'cap-table-updated',
                    createdCids: [],
                    editedCids: [],
                  },
                },
              },
            ],
          },
        }),
      };
      const logger = {
        debug: jest.fn(),
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
      };
      const metrics = {
        commandSubmitted: jest.fn(),
        commandSucceeded: jest.fn(),
        commandFailed: jest.fn(),
      };

      const batch = new CapTableBatch(
        {
          capTableContractId: 'cap-table-123',
          actAs: ['party-1'],
          defaultContext: { workflowId: 'workflow-default' },
          context: {
            commandId: 'context-command-1',
            submissionId: 'submission-1',
            traceContext: { traceId: 'trace-1', spanId: 'span-1' },
          },
          logger,
          metrics,
        },
        mockClient as never
      );

      batch.delete('document', 'doc-123');

      const result = await batch.execute();

      expect(result.updateId).toBe('update-123');
      expect(mockClient.submitAndWaitForTransaction).toHaveBeenCalledWith(
        expect.objectContaining({
          workflowId: 'workflow-default',
          commandId: 'context-command-1',
          submissionId: 'submission-1',
          traceContext: { traceId: 'trace-1', spanId: 'span-1' },
        })
      );
      expect(logger.debug).toHaveBeenCalledWith(
        'Submitting Canton command',
        expect.objectContaining({
          operation: 'capTable.update',
          choice: 'UpdateCapTable',
          traceContext: { traceId: 'trace-1', spanId: 'span-1' },
        })
      );
      expect(metrics.commandSubmitted).toHaveBeenCalledWith(expect.any(String), 'UpdateCapTable');
      expect(metrics.commandSucceeded).toHaveBeenCalledWith(expect.any(String), 'UpdateCapTable', expect.any(Number));
    });

    it('should prefer top-level commandId over context command IDs', async () => {
      const mockClient = {
        submitAndWaitForTransaction: jest.fn().mockResolvedValue({
          transaction: {
            updateId: 'update-123',
            events: [
              {
                ExercisedEvent: {
                  choice: 'UpdateCapTable',
                  exerciseResult: {
                    updatedCapTableCid: 'cap-table-updated',
                    createdCids: [],
                    editedCids: [],
                  },
                },
              },
            ],
          },
        }),
      };

      const batch = new CapTableBatch(
        {
          capTableContractId: 'cap-table-123',
          actAs: ['party-1'],
          commandId: 'batch-command-1',
          defaultContext: { commandId: 'default-command-1' },
          context: { commandId: 'context-command-1' },
        },
        mockClient as never
      );

      batch.delete('document', 'doc-123');

      await batch.execute();

      expect(mockClient.submitAndWaitForTransaction).toHaveBeenCalledWith(
        expect.objectContaining({
          commandId: 'batch-command-1',
        })
      );
    });

    it('should throw RESULT_NOT_FOUND with batch context when UpdateCapTable result missing', async () => {
      // Mock a transaction that doesn't contain the UpdateCapTable exercised event
      const mockClient = {
        submitAndWaitForTransaction: jest.fn().mockResolvedValue({
          transaction: {
            updateId: 'update-123',
            events: [],
          },
        }),
      };

      const batch = new CapTableBatch(
        {
          capTableContractId: 'cap-table-123',
          actAs: ['party-1'],
        },
        mockClient as never
      );

      batch.delete('stakeholder', 'sh-123');

      await expect(batch.execute()).rejects.toThrow(/UpdateCapTable result not found in transaction/);
      await expect(batch.execute()).rejects.toThrow(/\[batch: 0 creates, 0 edits, 1 deletes; types: Stakeholder\]/);
    });

    it('should set cause property when wrapping errors', async () => {
      const originalError = new Error('Original DAML error');
      const mockClient = {
        submitAndWaitForTransaction: jest.fn().mockRejectedValue(originalError),
      };

      const batch = new CapTableBatch(
        {
          capTableContractId: 'cap-table-123',
          actAs: ['party-1'],
        },
        mockClient as never
      );

      batch.delete('document', 'doc-123');

      try {
        await batch.execute();
        throw new Error('Expected execute to throw');
      } catch (error) {
        expect(error).toHaveProperty('cause', originalError);
      }
    });
  });
});

describe('JSON-safety guard', () => {
  it('should throw OcpValidationError when converter output contains undefined', () => {
    const batch = new CapTableBatch({
      capTableContractId: 'cap-table-123',
      actAs: ['party-1'],
    });

    // Simulate what happened in the DEV-MEZ incident: a converter emits undefined
    // for stock_class_ids because the source data uses the deprecated stock_class_id field.
    // We inject a poisoned create directly into the internal array to test the guard.
    const poisonedCreate = {
      tag: 'OcfCreateStockPlan',
      value: {
        id: 'stock-plan_eca1ad4ba4d9',
        plan_name: 'Test Plan',
        initial_shares_reserved: '900000',
        stock_class_ids: undefined, // This is the bug
        comments: [],
      },
    };

    // Access private creates array via type assertion to inject the poisoned data
    (batch as unknown as { creates: unknown[]; createMetas: unknown[] }).creates.push(poisonedCreate);
    (batch as unknown as { creates: unknown[]; createMetas: unknown[] }).createMetas.push({
      entityType: 'stockPlan',
      id: 'stock-plan_eca1ad4ba4d9',
    });

    expect(() => batch.build()).toThrow(OcpValidationError);
    expect(() => batch.build()).toThrow(/non-JSON-safe payload/);
    expect(() => batch.build()).toThrow(/undefined value at/);
    expect(() => batch.build()).toThrow(/stock_class_ids/);
    expect(() => batch.build()).toThrow(/stockPlan/);
  });

  it('should not throw when all values are JSON-safe', () => {
    const batch = new CapTableBatch({
      capTableContractId: 'cap-table-123',
      actAs: ['party-1'],
    });

    const stakeholderData: OcfStakeholder = {
      object_type: 'STAKEHOLDER',
      id: 'sh-123',
      name: { legal_name: 'John Doe' },
      stakeholder_type: 'INDIVIDUAL',
    };

    batch.create('stakeholder', stakeholderData);

    // Should not throw
    expect(() => batch.build()).not.toThrow();
  });

  it('should detect deeply nested undefined values', () => {
    const batch = new CapTableBatch({
      capTableContractId: 'cap-table-123',
      actAs: ['party-1'],
    });

    // Inject a create with a deeply nested undefined
    const poisonedCreate = {
      tag: 'OcfCreateStakeholder',
      value: {
        id: 'sh-123',
        name: { legal_name: 'Test', nested: { deep: undefined } },
      },
    };
    (batch as unknown as { creates: unknown[]; createMetas: unknown[] }).creates.push(poisonedCreate);
    (batch as unknown as { creates: unknown[]; createMetas: unknown[] }).createMetas.push({
      entityType: 'stakeholder',
      id: 'sh-123',
    });

    expect(() => batch.build()).toThrow(OcpValidationError);
    expect(() => batch.build()).toThrow(/undefined value at/);
  });
});

interface OperationEnvelopeCase {
  readonly kind: 'create' | 'edit' | 'delete';
  readonly collection: 'creates' | 'edits' | 'deletes';
  readonly valid: Record<string, unknown>;
  readonly invoke: (batch: CapTableBatch, operation: unknown) => void;
}

const operationEnvelopeCases: readonly OperationEnvelopeCase[] = [
  {
    kind: 'create',
    collection: 'creates',
    valid: { type: 'stakeholder', data: envelopeStakeholder },
    invoke: (batch, operation) => batch.createOperation(operation as never),
  },
  {
    kind: 'edit',
    collection: 'edits',
    valid: { type: 'stakeholder', data: envelopeStakeholder },
    invoke: (batch, operation) => batch.editOperation(operation as never),
  },
  {
    kind: 'delete',
    collection: 'deletes',
    valid: { type: 'document', id: 'document-envelope' },
    invoke: (batch, operation) => batch.deleteOperation(operation as never),
  },
];

function newEnvelopeBatch(): CapTableBatch {
  return new CapTableBatch({ capTableContractId: 'cap-table-envelope', actAs: ['party-1'] });
}

describe.each(operationEnvelopeCases)('$kind operation envelope exactness', ({ kind, collection, valid, invoke }) => {
  it('rejects unknown fields through direct and indexed standalone paths', () => {
    const operation = { ...valid, unexpected: 'must not be discarded' };

    expect(() => invoke(newEnvelopeBatch(), operation)).toThrow(
      expect.objectContaining({
        name: OcpValidationError.name,
        code: OcpErrorCodes.INVALID_FORMAT,
        fieldPath: `batch.${kind}Operation.unexpected`,
      })
    );
    expect(() =>
      buildUpdateCapTableCommand(
        { capTableContractId: 'cap-table-envelope' },
        {
          [collection]: [operation],
        }
      )
    ).toThrow(
      expect.objectContaining({
        name: OcpValidationError.name,
        code: OcpErrorCodes.INVALID_FORMAT,
        fieldPath: `batch.operations.${collection}[0].unexpected`,
      })
    );
  });

  it('requires every exact envelope field through direct and indexed standalone paths', () => {
    const incomplete = Object.keys(valid).flatMap((requiredField) => {
      const { [requiredField]: _removed, ...without } = valid;
      return [without, { ...valid, [requiredField]: undefined }].map((operation) => ({ requiredField, operation }));
    });
    for (const { requiredField, operation } of incomplete) {
      expect(() => invoke(newEnvelopeBatch(), operation)).toThrow(
        expect.objectContaining({
          name: OcpValidationError.name,
          code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
          fieldPath: `batch.${kind}Operation.${requiredField}`,
        })
      );
      expect(() =>
        buildUpdateCapTableCommand(
          { capTableContractId: 'cap-table-envelope' },
          {
            [collection]: [operation],
          }
        )
      ).toThrow(
        expect.objectContaining({
          name: OcpValidationError.name,
          code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
          fieldPath: `batch.operations.${collection}[0].${requiredField}`,
        })
      );
    }
  });

  it('rejects unsafe envelopes without executing accessor or proxy traps', () => {
    const getter = jest.fn(() => 'must not run');
    const accessor = { ...valid };
    Object.defineProperty(accessor, 'unexpected', { enumerable: true, get: getter });

    const proxyGet = jest.fn((target: Record<string, unknown>, property: string | symbol, receiver: unknown) =>
      Reflect.get(target, property, receiver)
    );
    const proxy = new Proxy({ ...valid }, { get: proxyGet });
    const symbol = { ...valid, [Symbol('operation-metadata')]: true };
    const customPrototype = Object.assign(Object.create({ inherited: true }) as Record<string, unknown>, valid);

    for (const [operation, suffix] of [
      [accessor, '.unexpected'],
      [proxy, ''],
      [symbol, ''],
      [customPrototype, ''],
    ] as const) {
      expect(() => invoke(newEnvelopeBatch(), operation)).toThrow(
        expect.objectContaining({
          name: OcpValidationError.name,
          classification: 'invalid_ocf_json',
          fieldPath: `batch.${kind}Operation${suffix}`,
        })
      );
      expect(() =>
        buildUpdateCapTableCommand(
          { capTableContractId: 'cap-table-envelope' },
          {
            [collection]: [operation],
          }
        )
      ).toThrow(
        expect.objectContaining({
          name: OcpValidationError.name,
          classification: 'invalid_ocf_json',
          fieldPath: `batch.operations.${collection}[0]${suffix}`,
        })
      );
    }

    expect(getter).not.toHaveBeenCalled();
    expect(proxyGet).not.toHaveBeenCalled();
  });

  it('continues to accept a valid exact envelope', () => {
    const batch = newEnvelopeBatch();
    expect(() => invoke(batch, valid)).not.toThrow();
    expect(batch.size).toBe(1);
  });
});

describe('buildUpdateCapTableCommand', () => {
  it('rejects unknown operation collection keys instead of silently dropping them', () => {
    expect(() =>
      buildUpdateCapTableCommand({ capTableContractId: 'cap-table-123' }, {
        creatse: [],
      } as unknown as CapTableBatchOperations)
    ).toThrow(
      expect.objectContaining({
        name: OcpValidationError.name,
        code: OcpErrorCodes.INVALID_FORMAT,
        fieldPath: 'batch.operations.creatse',
        expectedType: 'creates, edits, or deletes',
      })
    );
  });

  it('rejects symbol and accessor collection keys without invoking accessors', () => {
    const getter = jest.fn(() => []);
    const accessorOperations: Record<string, unknown> = {};
    Object.defineProperty(accessorOperations, 'creates', { enumerable: true, get: getter });
    const symbolOperations = { [Symbol('creates')]: [] };

    for (const operations of [accessorOperations, symbolOperations]) {
      expect(() =>
        buildUpdateCapTableCommand(
          { capTableContractId: 'cap-table-123' },
          operations as unknown as CapTableBatchOperations
        )
      ).toThrow(
        expect.objectContaining({
          name: OcpValidationError.name,
          classification: 'invalid_ocf_json',
        })
      );
    }
    expect(getter).not.toHaveBeenCalled();
  });

  it.each(['creates', 'edits', 'deletes'] as const)('rejects a present non-array %s collection', (field) => {
    const operations = { [field]: {} } as unknown as CapTableBatchOperations;

    expect(() =>
      buildUpdateCapTableCommand(
        {
          capTableContractId: 'cap-table-123',
        },
        operations
      )
    ).toThrow(
      expect.objectContaining({
        name: OcpValidationError.name,
        code: OcpErrorCodes.INVALID_TYPE,
        fieldPath: `batch.operations.${field}`,
        expectedType: 'array',
      })
    );
  });

  const stakeholder = (id: string, comments?: string[]): OcfStakeholder => ({
    object_type: 'STAKEHOLDER',
    id,
    name: { legal_name: 'John Doe' },
    stakeholder_type: 'INDIVIDUAL',
    ...(comments ? { comments } : {}),
  });

  it('accepts a batch whose operations together exceed the budget of one JSON walk', () => {
    const comments = Array.from({ length: 130 }, (_, index) => `Comment ${index}`);
    const creates = Array.from({ length: 2_000 }, (_, index) => ({
      type: 'stakeholder' as const,
      data: stakeholder(`sh-${index}`, comments),
    }));

    const { command } = buildUpdateCapTableCommand({ capTableContractId: 'cap-table-123' }, { creates });

    expect(command).toHaveProperty('ExerciseCommand.choiceArgument.creates.length', 2_000);
  });

  it('accepts more operations than one JSON array of data may have items', () => {
    const operation = { type: 'document' as const, id: 'doc-1' };

    const { command } = buildUpdateCapTableCommand(
      { capTableContractId: 'cap-table-123' },
      { deletes: Array.from({ length: 100_001 }, () => operation) }
    );

    expect(command).toHaveProperty('ExerciseCommand.choiceArgument.deletes.length', 100_001);
  });

  it('refuses one oversized operation as too large, not as malformed JSON', () => {
    const comments = Array.from({ length: 100_001 }, () => 'Comment');

    expect(() =>
      buildUpdateCapTableCommand(
        { capTableContractId: 'cap-table-123' },
        { creates: [{ type: 'stakeholder', data: stakeholder('sh-1', comments) }] }
      )
    ).toThrow(
      expect.objectContaining({
        name: OcpValidationError.name,
        code: OcpErrorCodes.OUT_OF_RANGE,
        classification: 'json_budget_exceeded',
        fieldPath: 'batch.operations.creates[0].data.comments',
        message: expect.stringContaining('JSON arrays must not exceed 100000 items'),
      })
    );
  });

  it.each([
    ['deep', Array.from({ length: 200 }).reduce<unknown>((nested) => [nested], 'Comment')],
    ['long in a property name', { ['n'.repeat(600)]: 'Comment' }],
  ])('refuses JSON that is too %s as too large, not as malformed', (_what, comments) => {
    expect(() =>
      buildUpdateCapTableCommand(
        { capTableContractId: 'cap-table-123' },
        { creates: [{ type: 'stakeholder', data: stakeholder('sh-1', comments as string[]) }] }
      )
    ).toThrow(expect.objectContaining({ code: OcpErrorCodes.OUT_OF_RANGE, classification: 'json_budget_exceeded' }));
  });

  it('refuses an operation list with a hole or an accessor without reading it', () => {
    const getter = jest.fn(() => ({ type: 'document', id: 'doc-1' }));
    const accessorList: unknown[] = [];
    Object.defineProperty(accessorList, '0', { enumerable: true, configurable: true, get: getter });

    for (const deletes of [new Array(1), accessorList, [undefined]]) {
      expect(() => buildUpdateCapTableCommand({ capTableContractId: 'cap-table-123' }, { deletes })).toThrow(
        expect.objectContaining({ classification: 'invalid_ocf_json', fieldPath: 'batch.operations.deletes[0]' })
      );
    }
    expect(getter).not.toHaveBeenCalled();
  });

  it('should build command from operations object', () => {
    const stakeholderData: OcfStakeholder = {
      object_type: 'STAKEHOLDER',
      id: 'sh-123',
      name: { legal_name: 'John Doe' },
      stakeholder_type: 'INDIVIDUAL',
    };

    const { command, disclosedContracts } = buildUpdateCapTableCommand(
      {
        capTableContractId: 'cap-table-123',
      },
      {
        creates: [{ type: 'stakeholder', data: stakeholderData }],
        deletes: [{ type: 'document', id: 'doc-123' }],
      }
    );

    expect(command).toHaveProperty('ExerciseCommand');
    if (!('ExerciseCommand' in command)) throw new Error('Expected ExerciseCommand');

    expect(command.ExerciseCommand.choice).toBe('UpdateCapTable');

    const choiceArg = command.ExerciseCommand.choiceArgument as {
      creates: Array<{ tag: string; value: unknown }>;
      edits: Array<{ tag: string; value: unknown }>;
      deletes: Array<{ tag: string; value: unknown }>;
    };

    expect(choiceArg.creates).toHaveLength(1);
    expect(choiceArg.deletes).toHaveLength(1);
    // No disclosed contracts needed - CapTable choices don't reference external contracts
    expect(disclosedContracts).toHaveLength(0);
  });
});

describe('ENTITY_TAG_MAP', () => {
  it('should have correct tags for all entity types', () => {
    // Spot check a few entity types
    expect(ENTITY_TAG_MAP.stakeholder).toEqual({
      create: 'OcfCreateStakeholder',
      edit: 'OcfEditStakeholder',
      delete: 'OcfDeleteStakeholder',
    });

    expect(ENTITY_TAG_MAP.stockClass).toEqual({
      create: 'OcfCreateStockClass',
      edit: 'OcfEditStockClass',
      delete: 'OcfDeleteStockClass',
    });

    expect(ENTITY_TAG_MAP.document).toEqual({
      create: 'OcfCreateDocument',
      edit: 'OcfEditDocument',
      delete: 'OcfDeleteDocument',
    });
  });

  it('should have all 49 canonical entity types', () => {
    // Schema-supported PlanSecurity values normalize to EquityCompensation before typed batch operations.
    // Issuer is the one edit-only entity stored as a single reference rather than a map.
    // Financing is included (48 + financing = 49).
    expect(Object.keys(ENTITY_TAG_MAP)).toHaveLength(49);
  });

  it('should have correct tags for stakeholder event types', () => {
    expect(ENTITY_TAG_MAP.stakeholderRelationshipChangeEvent).toEqual({
      create: 'OcfCreateStakeholderRelationshipChangeEvent',
      edit: 'OcfEditStakeholderRelationshipChangeEvent',
      delete: 'OcfDeleteStakeholderRelationshipChangeEvent',
    });

    expect(ENTITY_TAG_MAP.stakeholderStatusChangeEvent).toEqual({
      create: 'OcfCreateStakeholderStatusChangeEvent',
      edit: 'OcfEditStakeholderStatusChangeEvent',
      delete: 'OcfDeleteStakeholderStatusChangeEvent',
    });
  });

  it('should have issuer as edit-only entity type (no create/delete)', () => {
    // Issuer is edit-only: created with CapTable via IssuerAuthorization, cannot be deleted
    expect(ENTITY_TAG_MAP.issuer).toEqual({
      create: undefined, // Not supported
      edit: 'OcfEditIssuer',
      delete: undefined, // Not supported
    });
  });
});
