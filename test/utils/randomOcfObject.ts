/** Makes objects at random that their OCF schema allows, by reading the schema itself. */

import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import * as fs from 'fs';
import * as path from 'path';
import { OCF_OBJECT_SCHEMA_PATHS, resolveOcfSchemaDir } from '../../src/utils/ocfZodSchemas';
import { ZERO_UUID } from '../../src/utils/zeroUuidNormalization';
import type { Random } from '../validation/book/randomBook';

type JsonObject = Record<string, unknown>;

/** Values for each kind of text: the plain ones, then the ones that a schema allows and a writer may stumble over. */
interface Values {
  readonly plain: readonly string[];
  readonly odd: readonly string[];
}

const VALUES_BY_PATTERN: Readonly<Record<string, Values>> = {
  '^[+-]?[0-9]+(\\.[0-9]{1,10})?$': {
    plain: ['1', '2', '100', '2500'],
    odd: ['0', '0.0', '-1', '+7', '007', '1.50', '0.0000000001', '9'.repeat(29)],
  },
  '^0?(\\.[0-9]{1,10})?$|^1(\\.0{1,10})?$': { plain: ['0.2', '0.5'], odd: ['', '0', '.25', '1', '1.00'] },
  '^[A-Z]{3}$': { plain: ['USD', 'EUR'], odd: ['XXX'] },
  '^[A-Z]{2}$': { plain: ['US', 'DE'], odd: ['ZZ'] },
  '^[A-Z0-9]{1,}$': { plain: ['NY', 'BW'], odd: ['1'] },
  '^[a-fA-F0-9]{32}$': { plain: ['0123456789abcdef0123456789abcdef'], odd: ['A'.repeat(32)] },
  '^\\+\\d{1,3}\\s\\d{2,3}\\s\\d{2,3}\\s\\d{4}(\\s(ext.|extension)\\s\\d+)?$': {
    plain: ['+1 555 555 5555'],
    odd: ['+1 555 555 5555 ext. 12'],
  },
};
const VALUES_BY_FORMAT: Readonly<Record<string, Values>> = {
  date: { plain: ['2020-01-01', '2021-06-30', '2024-02-29'], odd: ['0001-01-01', '9999-12-31'] },
  'date-time': { plain: ['2020-01-01T00:00:00Z'], odd: ['2020-01-01T23:59:59.999+02:00'] },
  email: { plain: ['holder@example.com'], odd: ['a+b@example.com'] },
};
const TEXTS: Values = {
  plain: ['a', 'b', 'c', 'text'],
  odd: ['', ' ', ' a ', '1.10', '2020-01-01T00:00:00Z', ZERO_UUID],
};

export class RandomOcfObjects {
  private readonly schemas = new Map<string, JsonObject>();
  private readonly ajv = new Ajv({ strict: false });

  constructor(
    private readonly random: Random,
    /** How often a value is one of the odd ones. */
    private readonly oddity: number
  ) {
    addFormats(this.ajv);
    const directory = resolveOcfSchemaDir();
    for (const file of fs.readdirSync(directory, { recursive: true, encoding: 'utf8' })) {
      if (!file.endsWith('.schema.json')) continue;
      const schema = JSON.parse(fs.readFileSync(path.join(directory, file), 'utf8')) as JsonObject & { $id: string };
      this.schemas.set(schema.$id, schema);
      this.schemas.set(file, schema);
      this.ajv.addSchema(schema);
    }
  }

  make(objectType: keyof typeof OCF_OBJECT_SCHEMA_PATHS): JsonObject {
    const schema = this.schemas.get(path.join('objects', OCF_OBJECT_SCHEMA_PATHS[objectType]));
    if (schema === undefined) throw new Error(`No schema for ${objectType}`);
    return { ...(this.valueOf(schema) as JsonObject), object_type: objectType };
  }

  private valueOf(schema: JsonObject): unknown {
    if (typeof schema.$ref === 'string') return this.valueOf(this.schemas.get(schema.$ref) ?? {});
    if ('const' in schema) return schema.const;
    if (Array.isArray(schema.enum)) return this.random.pick(schema.enum);
    if (schema.type === 'array') return this.listOf(schema);
    if (schema.type === 'boolean') return this.random.chance(0.5);
    if (schema.type === 'integer' || schema.type === 'number') return this.random.between(1, 3);
    if (schema.type === 'string') return this.textOf(schema);
    if (schema.type === undefined || schema.type === 'object') {
      const properties = this.propertiesOf(schema);
      if (properties.size > 0) return this.objectOf(schema, properties);
      const alternatives = (schema.oneOf ?? schema.anyOf) as JsonObject[] | undefined;
      if (alternatives !== undefined) return this.valueOf(this.random.pick(alternatives) ?? {});
    }
    if (schema.type === 'null') return null;
    throw new Error(`Cannot make a value for ${JSON.stringify(schema)}`);
  }

  private textOf({ pattern = '', format = '' }: { readonly pattern?: string; readonly format?: string }): string {
    const values = VALUES_BY_PATTERN[pattern] ?? VALUES_BY_FORMAT[format] ?? TEXTS;
    if (values === TEXTS && pattern + format !== '') throw new Error(`No values for the text ${pattern}${format}`);
    return this.random.pick(this.random.chance(this.oddity) ? values.odd : values.plain) ?? '';
  }

  private listOf({ items, minItems, uniqueItems }: JsonObject): unknown[] {
    const length = this.random.between(typeof minItems === 'number' ? minItems : 0, 2);
    const values = Array.from({ length }, () => this.valueOf(items as JsonObject));
    return uniqueItems === true ? [...new Set(values)] : values;
  }

  /** The schema of each property. An empty one in the schema itself stands for the one it takes over. */
  private propertiesOf(schema: JsonObject): Map<string, JsonObject> {
    const properties = new Map<string, JsonObject>();
    for (const parent of this.parentsOf(schema)) {
      for (const [name, property] of this.propertiesOf(parent)) properties.set(name, property);
    }
    for (const [name, property] of Object.entries((schema.properties ?? {}) as Record<string, JsonObject>)) {
      if (Object.keys(property).length > 0 || !properties.has(name)) properties.set(name, property);
    }
    return properties;
  }

  private requiredOf(schema: JsonObject): string[] {
    return [...((schema.required ?? []) as string[]), ...this.parentsOf(schema).flatMap((it) => this.requiredOf(it))];
  }

  private parentsOf(schema: JsonObject): JsonObject[] {
    return ((schema.allOf ?? []) as JsonObject[]).map((it) => this.schemas.get(String(it.$ref)) ?? it);
  }

  /** Conditions between properties are left to the validator: it tries again until they hold. */
  private objectOf(schema: JsonObject, properties: ReadonlyMap<string, JsonObject>): JsonObject {
    const required = new Set(this.requiredOf(schema));
    for (let attempt = 0; attempt < 500; attempt += 1) {
      const value: JsonObject = {};
      for (const [name, property] of properties) {
        if (required.has(name) || this.random.chance(0.4)) value[name] = this.valueOf(property);
      }
      if (this.ajv.validate(schema.$id === undefined ? schema : { $ref: schema.$id }, value)) return value;
    }
    throw new Error(`No object fits ${String(schema.$id)}`);
  }
}
