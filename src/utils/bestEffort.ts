/** Run a logging or metrics hook. Its failure, thrown or as a rejected promise, never changes a ledger outcome. */
export function runBestEffort(hook: () => unknown): void {
  try {
    void Promise.resolve(hook()).catch(() => {
      // Observability hooks must not change ledger command outcomes.
    });
  } catch {
    // Observability hooks must not change ledger command outcomes.
  }
}
