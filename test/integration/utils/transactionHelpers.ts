export function requireCreatedEventBlob(
  createdEvent: { createdEventBlob?: string },
  context = 'created event'
): string {
  const blob = createdEvent.createdEventBlob;
  if (typeof blob !== 'string' || blob.length === 0) {
    throw new Error(`Expected ${context} to include createdEventBlob`);
  }
  return blob;
}
