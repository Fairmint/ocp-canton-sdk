import type { SubmitAndWaitForTransactionResponse } from '@fairmint/canton-node-sdk';

export interface TransactionFixture {
  timestamp: string;
  url: string;
  request: {
    method: string;
    headers: Record<string, string>;
    data: {
      commands: Array<Record<string, unknown>>;
      actAs: string[];
      disclosedContracts: Array<Record<string, unknown>>;
      commandId?: string;
    };
  };
  response?: SubmitAndWaitForTransactionResponse;
}

let currentFixture: TransactionFixture | null = null;
let currentEventsFixture: Record<string, unknown> | null = null;

export function setTransactionFixtureData(fixture: TransactionFixture): void {
  currentFixture = fixture;
}

export function clearTransactionFixture(): void {
  currentFixture = null;
}

export function getCurrentFixture(): TransactionFixture | null {
  return currentFixture;
}

export function setEventsFixtureData(eventsData: Record<string, unknown>): void {
  currentEventsFixture = eventsData;
}

export function clearEventsFixture(): void {
  currentEventsFixture = null;
}

export function getCurrentEventsFixture(): Record<string, unknown> | null {
  return currentEventsFixture;
}

/** Build the events response for the last created event of a transaction. */
export function convertTransactionToEventsResponse(
  response: SubmitAndWaitForTransactionResponse | Record<string, unknown>,
  synchronizerId: string
): Record<string, unknown> {
  const transaction =
    'transaction' in response && response.transaction && typeof response.transaction === 'object'
      ? (response.transaction as { events?: unknown[] })
      : undefined;
  const events = Array.isArray(transaction?.events) ? transaction.events : undefined;

  if (!events) {
    throw new Error('No events in transaction');
  }

  let createdEvent: Record<string, unknown> | null = null;
  for (const event of events) {
    const eventData = event as Record<string, unknown>;
    if (eventData.CreatedEvent) {
      createdEvent = eventData.CreatedEvent as Record<string, unknown>;
    }
  }

  if (!createdEvent) {
    throw new Error('No CreatedEvent found in transaction');
  }

  return {
    created: {
      createdEvent,
      synchronizerId,
    },
    archived: null,
  };
}

/** Require the request to equal the fixture's request exactly; does nothing when no fixture is set. */
export function validateRequestMatchesFixture(actualRequest: Record<string, unknown>): void {
  if (!currentFixture) {
    return;
  }

  const expectedRequest = currentFixture.request.data;

  try {
    expect(actualRequest).toEqual(expectedRequest);
  } catch (error) {
    console.error('Request validation failed. Expected vs Actual:');
    console.error('Expected:', JSON.stringify(expectedRequest, null, 2));
    console.error('Actual:', JSON.stringify(actualRequest, null, 2));
    throw error;
  }
}

export function configureClientWithFixture(client: unknown): jest.SpyInstance {
  const clientWithPrivateAccess = client as any;
  return jest.spyOn(clientWithPrivateAccess.ledger, 'submitAndWaitForTransaction');
}
