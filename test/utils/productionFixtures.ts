import * as fs from 'fs';
import * as path from 'path';

const FIXTURES_BASE_DIR = path.join(__dirname, '../fixtures');

/** Load a JSON fixture by its path relative to test/fixtures, e.g. `production/issuer/basic.json`. */
export function loadFixture<T = unknown>(relativePath: string): T {
  const absolutePath = path.join(FIXTURES_BASE_DIR, relativePath);

  if (!fs.existsSync(absolutePath)) {
    throw new Error(`Fixture not found: ${relativePath} (looked at ${absolutePath})`);
  }

  const content = fs.readFileSync(absolutePath, 'utf-8');

  try {
    return JSON.parse(content) as T;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to parse fixture ${relativePath}: ${message}`);
  }
}

/** Load `production/{type}/{variant}.json`, or `production/{type}.json` when no variant is given. */
export function loadProductionFixture<T = unknown>(type: string, variant?: string): T {
  const relativePath = variant ? `production/${type}/${variant}.json` : `production/${type}.json`;

  return loadFixture<T>(relativePath);
}

/** Load `synthetic/{type}.json`. */
export function loadSyntheticFixture<T = unknown>(type: string): T {
  return loadFixture<T>(`synthetic/${type}.json`);
}

/** Drop the `_source` provenance field before comparison or submission. */
export function stripSourceMetadata<T extends Record<string, unknown>>(fixture: T): Omit<T, '_source'> {
  const { _source, ...rest } = fixture;
  return rest;
}
