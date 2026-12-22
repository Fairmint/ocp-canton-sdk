/**
 * The comparison treats a string as a decimal or a date by its field name. This derives those names from the OCF
 * schemas, so a schema update that adds a Numeric or Date field, or gives one of the names to a text, fails here.
 */

import fs from 'fs';
import path from 'path';
import { ocfDeepEqual } from '../../src/utils/ocfComparison';

type Schema = Record<string, unknown>;
type FieldKind = 'decimal' | 'date' | 'text';

const SCHEMA_DIR = path.join(__dirname, '../../libs/Open-Cap-Format-OCF/schema');

function schemaFiles(directory: string): string[] {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(directory, entry.name);
    return entry.isDirectory() ? schemaFiles(file) : entry.name.endsWith('.schema.json') ? [file] : [];
  });
}

/** Which comparisons the strings and numbers of a field need. An enum or const text never reads as a decimal or date. */
function fieldKinds(schema: unknown): FieldKind[] {
  if (schema === null || typeof schema !== 'object') return [];
  const { $ref, type, items, oneOf, anyOf } = schema as Schema;
  const kinds = [oneOf, anyOf].flatMap((options) => (Array.isArray(options) ? options.flatMap(fieldKinds) : []));
  if (typeof $ref === 'string') {
    if (/\/(?:Numeric|Percentage)\.schema\.json$/.test($ref)) kinds.push('decimal');
    if ($ref.endsWith('/Date.schema.json')) kinds.push('date');
  }
  if (type === 'integer') kinds.push('decimal');
  if (type === 'string') kinds.push('text');
  if (type === 'array') kinds.push(...fieldKinds(items));
  return kinds;
}

const KINDS_BY_FIELD = new Map<string, Set<FieldKind>>();

function collect(node: unknown): void {
  if (node === null || typeof node !== 'object') return;
  const { properties } = node as Schema;
  if (properties !== null && typeof properties === 'object' && !Array.isArray(properties)) {
    for (const [field, schema] of Object.entries(properties)) {
      const kinds = KINDS_BY_FIELD.get(field) ?? new Set();
      fieldKinds(schema).forEach((kind) => kinds.add(kind));
      if (kinds.size > 0) KINDS_BY_FIELD.set(field, kinds);
    }
  }
  Object.values(node).forEach(collect);
}

for (const file of schemaFiles(SCHEMA_DIR)) collect(JSON.parse(fs.readFileSync(file, 'utf-8')));

test('the schemas give every kind of field', () => {
  expect([...KINDS_BY_FIELD.keys()]).toEqual(
    expect.arrayContaining(['quantity', 'rate', 'date', 'expiration_date', 'custom_id', 'stock_class_ids'])
  );
});

test.each([...KINDS_BY_FIELD])('%s is compared as its schema type', (field, kinds) => {
  expect([...kinds]).toHaveLength(1);

  expect(ocfDeepEqual({ [field]: '7' }, { [field]: '7.0' })).toBe(kinds.has('decimal'));
  expect(ocfDeepEqual({ [field]: '2024-01-15' }, { [field]: '2024-01-15T00:00:00Z' })).toBe(kinds.has('date'));
});
