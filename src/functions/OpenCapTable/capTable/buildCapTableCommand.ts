import type { Command } from '@fairmint/canton-node-sdk';
import { OCP_TEMPLATES } from '@fairmint/open-captable-protocol-daml-js';
import type { CommandWithDisclosedContracts } from '../../../types/common';

/** JSON API choice argument, as accepted by canton-node-sdk's Zod schema. */
interface JsonRecord {
  [key: string]: string | number | boolean | null | JsonRecord | JsonValue[];
}
type JsonValue = string | number | boolean | null | JsonRecord | JsonValue[];

export function buildCapTableCommand(params: {
  capTableContractId: string;
  /** Supplies the CapTable's on-ledger templateId; defaults to the SDK's pinned template. */
  capTableContractDetails?: { templateId: string };
  choice: string;
  choiceArgument: Record<string, unknown>;
}): CommandWithDisclosedContracts {
  // Safe cast: DAML choice arguments are always serializable JSON.
  const choiceArg = params.choiceArgument as JsonRecord;

  const capTableTemplateId = params.capTableContractDetails?.templateId ?? OCP_TEMPLATES.capTable;

  const command: Command = {
    ExerciseCommand: {
      templateId: capTableTemplateId,
      contractId: params.capTableContractId,
      choice: params.choice,
      choiceArgument: choiceArg,
    },
  };

  // CapTable choices reference no contracts that need disclosure.

  return { command, disclosedContracts: [] };
}
