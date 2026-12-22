#!/usr/bin/env ts-node

/**
 * Dereference and flatten the OCF object schemas into self-contained files in generated/ocf-schema/.
 *
 * Usage: npm run flatten-schemas
 */

import $RefParser, { type FileInfo, type ResolverOptions } from '@apidevtools/json-schema-ref-parser';
import fs from 'fs';
import path from 'path';

const REPO_ROOT = path.resolve(__dirname, '..');
const OCF_SCHEMA_ROOT = path.join(REPO_ROOT, 'libs', 'Open-Cap-Format-OCF', 'schema');
const OBJECTS_DIR = path.join(OCF_SCHEMA_ROOT, 'objects');
const OUTPUT_DIR = path.join(REPO_ROOT, 'generated', 'ocf-schema');

const GITHUB_RAW_BASE = 'https://raw.githubusercontent.com/Open-Cap-Table-Coalition/Open-Cap-Format-OCF/main/';

interface JsonSchema {
  $schema?: string;
  $id?: string;
  $comment?: string;
  $ref?: string;
  title?: string;
  description?: string;
  type?: string | string[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties?: boolean | JsonSchema;
  allOf?: JsonSchema[];
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  items?: JsonSchema | JsonSchema[];
  enum?: unknown[];
  const?: unknown;
  [key: string]: unknown;
}

function findSchemaFiles(dir: string): string[] {
  const files: string[] = [];

  function walk(currentDir: string): void {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile() && entry.name.endsWith('.schema.json')) {
        files.push(fullPath);
      }
    }
  }

  walk(dir);
  return files;
}

function cleanSchema(schema: JsonSchema, isTopLevel = true): JsonSchema {
  const cleaned: JsonSchema = {};

  for (const [key, value] of Object.entries(schema)) {
    if (key === '$comment' || key === '$id') {
      continue;
    }

    if (key === '$schema' && !isTopLevel) {
      continue;
    }

    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      cleaned[key] = cleanSchema(value as JsonSchema, false);
    } else if (Array.isArray(value)) {
      cleaned[key] = value.map((item) =>
        item !== null && typeof item === 'object' ? cleanSchema(item as JsonSchema, false) : item
      );
    } else {
      cleaned[key] = value;
    }
  }

  return cleaned;
}

function isEmptyPropertySchema(propSchema: JsonSchema): boolean {
  return Object.keys(propSchema).length === 0;
}

/** Merge a property into the map; an empty schema never replaces an existing one. */
function mergeProperty(mergedProperties: Record<string, JsonSchema>, propName: string, propSchema: JsonSchema): void {
  const isEmpty = isEmptyPropertySchema(propSchema);

  if (propName in mergedProperties && isEmpty) {
    return;
  }

  if (propName in mergedProperties && !isEmpty) {
    mergedProperties[propName] = {
      ...mergedProperties[propName],
      ...propSchema,
    };
  } else {
    mergedProperties[propName] = propSchema;
  }
}

function mergeAllOf(schema: JsonSchema): JsonSchema {
  if (!schema.allOf || schema.allOf.length === 0) {
    return schema;
  }

  const { allOf, ...baseSchema } = schema;

  const mergedProperties: Record<string, JsonSchema> = {};
  const mergedRequired = new Set<string>();

  for (const subSchema of allOf) {
    const processedSubSchema = mergeAllOf(subSchema);

    if (processedSubSchema.properties) {
      for (const [propName, propSchema] of Object.entries(processedSubSchema.properties)) {
        mergeProperty(mergedProperties, propName, propSchema);
      }
    }

    if (processedSubSchema.required) {
      for (const field of processedSubSchema.required) {
        mergedRequired.add(field);
      }
    }
  }

  if (baseSchema.properties) {
    for (const [propName, propSchema] of Object.entries(baseSchema.properties)) {
      mergeProperty(mergedProperties, propName, propSchema);
    }
  }

  if (baseSchema.required) {
    for (const field of baseSchema.required) {
      mergedRequired.add(field);
    }
  }

  const mergedSchema: JsonSchema = {
    ...baseSchema,
  };

  if (Object.keys(mergedProperties).length > 0) {
    mergedSchema.properties = mergedProperties;
  }

  if (mergedRequired.size > 0) {
    mergedSchema.required = Array.from(mergedRequired);
  }

  return mergedSchema;
}

function removeEmptyProperties(schema: JsonSchema): JsonSchema {
  if (!schema.properties) {
    return schema;
  }

  const cleanedProperties: Record<string, JsonSchema> = {};

  for (const [propName, propSchema] of Object.entries(schema.properties)) {
    if (typeof propSchema === 'object' && Object.keys(propSchema).length === 0) {
      continue;
    }
    cleanedProperties[propName] = propSchema;
  }

  return {
    ...schema,
    properties: cleanedProperties,
  };
}

function urlToLocalPath(url: string): string {
  if (url.startsWith(GITHUB_RAW_BASE)) {
    const relativePath = url.slice(GITHUB_RAW_BASE.length);
    return path.join(REPO_ROOT, 'libs', 'Open-Cap-Format-OCF', relativePath);
  }
  if (url.startsWith('file://')) {
    return url.slice(7);
  }
  return url;
}

const customResolver: ResolverOptions = {
  order: 1,
  canRead: (): boolean => true,
  read: (file: FileInfo): string => {
    const localPath = urlToLocalPath(file.url);
    return fs.readFileSync(localPath, 'utf8');
  },
};

async function flattenSchema(schemaPath: string): Promise<JsonSchema> {
  const schemaContent = JSON.parse(fs.readFileSync(schemaPath, 'utf8')) as JsonSchema;

  const dereferenced = await $RefParser.dereference(schemaPath, schemaContent, {
    resolve: {
      file: customResolver,
      http: customResolver,
    },
    dereference: {
      circular: 'ignore',
    },
  });

  const merged = mergeAllOf(dereferenced as unknown as JsonSchema);

  const withoutEmpty = removeEmptyProperties(merged);

  const cleaned = cleanSchema(withoutEmpty);

  return cleaned;
}

function getOutputFilename(inputPath: string): string {
  return path.basename(inputPath);
}

async function main(): Promise<void> {
  console.log('OCF Schema Flattener');
  console.log('====================\n');

  if (!fs.existsSync(OBJECTS_DIR)) {
    console.error(`Error: OCF schema directory not found at ${OBJECTS_DIR}`);
    console.error('Make sure the Open-Cap-Format-OCF submodule is initialized:');
    console.error('  git submodule update --init --recursive');
    process.exit(1);
  }

  const schemaFiles = findSchemaFiles(OBJECTS_DIR);
  console.log(`Found ${schemaFiles.length} schema files to process\n`);

  if (!fs.existsSync(OUTPUT_DIR)) {
    fs.mkdirSync(OUTPUT_DIR, { recursive: true });
    console.log(`Created output directory: ${OUTPUT_DIR}\n`);
  }

  const seenFilenames = new Map<string, string>();

  let successCount = 0;
  let errorCount = 0;

  for (const schemaPath of schemaFiles) {
    const relativePath = path.relative(OBJECTS_DIR, schemaPath);
    const outputFilename = getOutputFilename(schemaPath);

    if (seenFilenames.has(outputFilename)) {
      console.warn(
        `Warning: Duplicate filename "${outputFilename}" from "${relativePath}" ` +
          `(already seen from "${seenFilenames.get(outputFilename)}")`
      );
    }
    seenFilenames.set(outputFilename, relativePath);

    try {
      const flattened = await flattenSchema(schemaPath);
      const outputPath = path.join(OUTPUT_DIR, outputFilename);

      fs.writeFileSync(outputPath, `${JSON.stringify(flattened, null, 2)}\n`);

      console.log(`✓ ${relativePath} -> ${outputFilename}`);
      successCount++;
    } catch (error) {
      console.error(`✗ ${relativePath}: ${(error as Error).message}`);
      errorCount++;
    }
  }

  console.log('\n====================');
  console.log(`Processed: ${successCount} succeeded, ${errorCount} failed`);
  console.log(`Output directory: ${OUTPUT_DIR}`);

  if (errorCount > 0) {
    process.exit(1);
  }
}

main().catch((error) => {
  console.error('Fatal error:', error);
  process.exit(1);
});
