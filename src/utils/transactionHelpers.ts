import { extractEventsFromTransaction } from '@fairmint/canton-node-sdk';
import { OCF_METADATA, type OcfMetadataObjectType } from './ocfMetadata';
import { matchesTemplateIdentity } from './templateIdentity';

/** A created ledger event in the flat transaction shape used by OCF helpers. */
export interface OcfCreatedEvent {
  CreatedEvent: {
    contractId: string;
    templateId: string;
    packageName?: string;
    createArgument?: unknown;
  };
}

/** Read a nested property, or `undefined` if any step of the path is missing. */
export function safeGet(obj: unknown, path: readonly string[]): unknown {
  let curr: unknown = obj;
  for (const key of path) {
    if (curr === null || typeof curr !== 'object' || !Object.prototype.hasOwnProperty.call(curr, key)) {
      return undefined;
    }
    curr = (curr as Record<string, unknown>)[key];
  }
  return curr;
}

export function findCreatedEventsByTemplateId(
  transactionResponse: unknown,
  expectedTemplateId: string
): OcfCreatedEvent[] {
  let createdEvents: ReturnType<typeof extractEventsFromTransaction>['created'];
  try {
    createdEvents = extractEventsFromTransaction(transactionResponse).created;
  } catch {
    return [];
  }

  return createdEvents
    .filter((event) =>
      matchesTemplateIdentity(
        {
          templateId: event.templateId,
          packageName: event.packageName,
        },
        expectedTemplateId
      )
    )
    .map((event) => ({
      CreatedEvent: {
        contractId: event.contractId,
        templateId: event.templateId,
        ...(event.packageName !== undefined ? { packageName: event.packageName } : {}),
        createArgument: event.createArgument,
      },
    }));
}

export function extractOcfIdFromEvent(event: OcfCreatedEvent, ocfType: OcfMetadataObjectType): string | undefined {
  const metadata = OCF_METADATA[ocfType];
  const ocfId = safeGet(event.CreatedEvent.createArgument, metadata.ocfIdPath);
  return typeof ocfId === 'string' ? ocfId : undefined;
}

/** Map OCF IDs to contract IDs for the created events of one OCF type. */
export function buildOcfIdToContractIdMap(
  transactionResponse: unknown,
  ocfType: OcfMetadataObjectType
): Map<string, string> {
  const metadata = OCF_METADATA[ocfType];
  const events = findCreatedEventsByTemplateId(transactionResponse, metadata.templateId);
  const ocfIdMap = new Map<string, string>();

  for (const event of events) {
    const ocfId = extractOcfIdFromEvent(event, ocfType);
    const { contractId } = event.CreatedEvent;
    if (ocfId && contractId) {
      ocfIdMap.set(ocfId, contractId);
    }
  }

  return ocfIdMap;
}

export function buildAllOcfIdMaps(transactionResponse: unknown): Map<OcfMetadataObjectType, Map<string, string>> {
  const allMaps = new Map<OcfMetadataObjectType, Map<string, string>>();

  for (const ocfType of Object.keys(OCF_METADATA) as OcfMetadataObjectType[]) {
    allMaps.set(ocfType, buildOcfIdToContractIdMap(transactionResponse, ocfType));
  }

  return allMaps;
}

export function buildAllOcfEventArrays(transactionResponse: unknown): Map<OcfMetadataObjectType, OcfCreatedEvent[]> {
  const allArrays = new Map<OcfMetadataObjectType, OcfCreatedEvent[]>();

  for (const [type, metadata] of Object.entries(OCF_METADATA)) {
    const ocfType = type as OcfMetadataObjectType;
    const events = findCreatedEventsByTemplateId(transactionResponse, metadata.templateId);
    allArrays.set(ocfType, events);
  }

  return allArrays;
}
