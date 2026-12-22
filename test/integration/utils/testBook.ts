/**
 * Book helpers for integration tests.
 *
 * A test book is a cap table made the production way (factory, transfer agent acceptance, issuer creation) with its key
 * index: every write goes through the SDK's anchor commands as the transfer agent, after which the index is brought
 * current from the update stream, and every read through `OpenCapTable.<entity>.get` or `readRegister`.
 */

import type { OcpClient } from '../../../src/OcpClient';
import type {
  OcfEntityType,
  OcfReadableDataForObjectType,
  OcfReadableObjectType,
} from '../../../src/functions/OpenCapTable/capTable/entityTypes';
import { mapOcfObjectTypeToEntityType } from '../../../src/functions/OpenCapTable/capTable/entityTypes';
import { submitObservedTransaction } from '../../../src/observability';
import { catchUp, readLedgerEnd } from '../../../src/register/ledger';
import { registerEventFormat } from '../../../src/register/reader';
import type { RegisterIndex } from '../../../src/register/registerIndex';
import type { ContractResult, SubmitAndWaitForTransactionResponse } from '../../../src/types/common';
import type { OcfIssuer, OcfStockClassSplit } from '../../../src/types/native';
import type {
  BookWriteResult,
  CapTableCommand,
  CreatedRecord,
  RegisterContext,
  UpdateOperation,
} from '../../../src/types/register';
import { createCapTable } from '../setup/contractDeployment';
import type { IntegrationTestContext } from '../setup/integrationTestHarness';
import { createTestIssuerData } from './setupTestData';

/** A cap table of the run and the key index of its book. */
export interface TestBook {
  ctx: IntegrationTestContext;
  /** The book's `Context`: its cap table ID and the three parties */
  context: RegisterContext;
  /** The issuer record the cap table was created with */
  issuerData: OcfIssuer;
  /** The contract ID of the `CapTable` anchor the cap table was created with; a batch replaces it */
  capTableContractId: string;
  /** The `Issuer` record's contract ID */
  issuerContractId: string;
  /** The book's key index, brought current after every write of these helpers */
  index: RegisterIndex;
}

/**
 * Create a cap table through the three-step setup and read its book. The book starts with the issuer record, the
 * anchor and the 256 initial ID shards.
 *
 * @param ctx - The harness context
 * @param issuerOverrides - Fields of the issuer record the cap table starts with
 */
export async function setupTestBook(
  ctx: IntegrationTestContext,
  issuerOverrides: Parameters<typeof createTestIssuerData>[0] = {}
): Promise<TestBook> {
  const issuerData = createTestIssuerData(issuerOverrides);
  const created = await createCapTable(ctx.ocp, {
    issuerParty: ctx.issuerParty,
    transferAgentParty: ctx.transferAgentParty,
    issuerData,
  });
  const context: RegisterContext = {
    cap_table_id: created.capTableId,
    issuer: ctx.issuerParty,
    system_operator: ctx.systemOperatorParty,
    transfer_agent: ctx.transferAgentParty,
  };
  return {
    ctx,
    context,
    issuerData,
    capTableContractId: created.capTableContractId,
    issuerContractId: created.issuerContractId,
    index: await readBook(ctx.ocp, context),
  };
}

/**
 * Read one book from the active contract set as its transfer agent.
 *
 * @throws Error when no contract of the book is visible
 */
export async function readBook(
  ocp: OcpClient,
  context: RegisterContext,
  retainPayloads = true
): Promise<RegisterIndex> {
  const snapshot = await ocp.OpenCapTable.register.read({
    readAs: context.transfer_agent,
    capTableId: context.cap_table_id,
    retainPayloads,
  });
  const book = snapshot.books.find((candidate) => candidate.context.cap_table_id === context.cap_table_id);
  if (book === undefined) {
    throw new Error(`No book of cap table ${context.cap_table_id} in the active contract set`);
  }
  return book;
}

/** Read the book of a test book afresh, from the active contract set (not the test book's index). */
export async function readTestBook(book: TestBook, retainPayloads = true): Promise<RegisterIndex> {
  return readBook(book.ctx.ocp, book.context, retainPayloads);
}

/** The anchor the book's writes exercise: its contract changes with every batch begun or ended. */
export function anchorOf(book: TestBook): { capTableContractId: string; transferAgent: string } {
  const { anchor } = book.index;
  if (anchor === null) throw new Error(`Cap table ${book.context.cap_table_id} has no anchor`);
  return { capTableContractId: anchor.contractId, transferAgent: book.context.transfer_agent };
}

/** Submit a command on the book's anchor and bring its index current. */
export async function submitToBook(
  book: TestBook,
  command: CapTableCommand
): Promise<SubmitAndWaitForTransactionResponse> {
  const { ledger } = book.ctx.ocp;
  const response = await submitObservedTransaction(
    ledger,
    { commands: [command.command], actAs: command.actAs, disclosedContracts: command.disclosedContracts },
    undefined,
    { operation: 'test.submitToBook' }
  );
  await catchUp(ledger, book.index, {
    eventFormat: registerEventFormat(book.context.transfer_agent),
    endInclusive: await readLedgerEnd(ledger),
    pageSize: 100,
  });
  return response;
}

/** Write one `CapTable_Update` as the transfer agent, alone or in the open batch `batchId`. */
export async function updateBook(
  book: TestBook,
  operations: readonly UpdateOperation[],
  batchId?: string
): Promise<BookWriteResult> {
  const { capTable } = book.ctx.ocp.OpenCapTable;
  const update = capTable.update({
    ...anchorOf(book),
    index: book.index,
    ...(batchId !== undefined ? { batchId } : {}),
  });
  for (const operation of operations) update.operation(operation);
  return capTable.readUpdateResult(await submitToBook(book, update.build()));
}

/** The records a write created, by object ID. The tests give every object of a book an ID of its own. */
export function recordsById(result: BookWriteResult): Map<string, CreatedRecord> {
  return new Map(result.records.map((record) => [record.objectId, record]));
}

/** Write one update and return the records it created, by object ID. */
export async function applyOperations(
  book: TestBook,
  operations: readonly UpdateOperation[]
): Promise<Map<string, CreatedRecord>> {
  return recordsById(await updateBook(book, operations));
}

/**
 * Record a split at any date, in one update as the register asks: freeze the class, record the split, settle the
 * records and states written before it and dated on or after it, unfreeze. Nothing to settle in a class whose records
 * are all dated before the split.
 */
export async function recordSplit(
  book: TestBook,
  split: OcfStockClassSplit,
  settlements: readonly UpdateOperation[] = []
): Promise<Map<string, CreatedRecord>> {
  return applyOperations(book, [
    { kind: 'freezeClass', stockClassId: split.stock_class_id },
    { kind: 'record', type: 'stockClassSplit', data: split },
    ...settlements,
    { kind: 'unfreezeClass', stockClassId: split.stock_class_id },
  ]);
}

/**
 * The contract ID of a record the book's index holds.
 *
 * @throws Error when the book has no such record
 */
export function recordContractId(book: TestBook, entityType: OcfEntityType, objectId: string): string {
  const record = book.index.record(entityType, objectId);
  if (record === null) throw new Error(`The book has no ${entityType} ${objectId}`);
  return record.contractId;
}

/**
 * Read a record back as OCF through `OpenCapTable.getByObjectType`, as the transfer agent.
 *
 * @param objectType - The record's OCF `object_type`
 * @param objectId - The record's OCF `id`
 */
export async function readRecordAsOcf<T extends OcfReadableObjectType>(
  book: TestBook,
  objectType: T,
  objectId: string
): Promise<ContractResult<OcfReadableDataForObjectType<T>>> {
  const entityType = mapOcfObjectTypeToEntityType(objectType);
  return book.ctx.ocp.OpenCapTable.getByObjectType({
    objectType,
    contractId: recordContractId(book, entityType, objectId),
    readAs: [book.context.transfer_agent],
  });
}
