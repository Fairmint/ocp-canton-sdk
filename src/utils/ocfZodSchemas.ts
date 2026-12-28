import type { ErrorObject, ValidateFunction } from 'ajv';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import fs from 'fs';
import path from 'path';
import { z, ZodError, type ZodType } from 'zod';
import { OcpErrorCodes, OcpValidationError } from '../errors';
import {
  OCF_OBJECT_TYPE_TO_ENTITY_TYPE,
  type OcfDataTypeFor,
  type OcfEntityType,
} from '../functions/OpenCapTable/capTable/entityTypes';
import { withStatedConversionRightTypes } from './conversionRightType';
import { assertSafeOcfJson } from './ocfJsonValidation';
import { normalizeObjectType, normalizeOcfData } from './planSecurityAliases';
import { omitUndefinedProperties } from './safeJson';
import { normalizeZeroUuidReferences, ZERO_UUID } from './zeroUuidNormalization';

const ENTITY_OBJECT_TYPE_MAP = Object.fromEntries(
  Object.entries(OCF_OBJECT_TYPE_TO_ENTITY_TYPE).map(([objectType, entityType]) => [entityType, objectType])
) as {
  readonly [EntityType in OcfEntityType]: OcfDataTypeFor<EntityType>['object_type'];
};

/**
 * Canonical source-of-truth OCF object schema paths.
 *
 * Paths are relative to `<OCF_SCHEMA_DIR>/objects`.
 * Source: https://github.com/Open-Cap-Table-Coalition/Open-Cap-Format-OCF/tree/main/schema
 */
export const OCF_OBJECT_SCHEMA_PATHS = {
  // Core objects
  ISSUER: 'Issuer.schema.json',
  STAKEHOLDER: 'Stakeholder.schema.json',
  STOCK_CLASS: 'StockClass.schema.json',
  STOCK_LEGEND_TEMPLATE: 'StockLegendTemplate.schema.json',
  STOCK_PLAN: 'StockPlan.schema.json',
  VALUATION: 'Valuation.schema.json',
  VESTING_TERMS: 'VestingTerms.schema.json',
  FINANCING: 'Financing.schema.json',
  DOCUMENT: 'Document.schema.json',

  // Stakeholder change events
  CE_STAKEHOLDER_RELATIONSHIP: 'transactions/change_event/StakeholderRelationshipChangeEvent.schema.json',
  CE_STAKEHOLDER_STATUS: 'transactions/change_event/StakeholderStatusChangeEvent.schema.json',

  // Adjustments
  TX_ISSUER_AUTHORIZED_SHARES_ADJUSTMENT: 'transactions/adjustment/IssuerAuthorizedSharesAdjustment.schema.json',
  TX_STOCK_CLASS_CONVERSION_RATIO_ADJUSTMENT: 'transactions/adjustment/StockClassConversionRatioAdjustment.schema.json',
  TX_STOCK_CLASS_AUTHORIZED_SHARES_ADJUSTMENT:
    'transactions/adjustment/StockClassAuthorizedSharesAdjustment.schema.json',
  TX_STOCK_CLASS_SPLIT: 'transactions/split/StockClassSplit.schema.json',
  TX_STOCK_PLAN_POOL_ADJUSTMENT: 'transactions/adjustment/StockPlanPoolAdjustment.schema.json',
  TX_STOCK_PLAN_RETURN_TO_POOL: 'transactions/return_to_pool/StockPlanReturnToPool.schema.json',

  // Convertibles
  TX_CONVERTIBLE_ACCEPTANCE: 'transactions/acceptance/ConvertibleAcceptance.schema.json',
  TX_CONVERTIBLE_CANCELLATION: 'transactions/cancellation/ConvertibleCancellation.schema.json',
  TX_CONVERTIBLE_CONVERSION: 'transactions/conversion/ConvertibleConversion.schema.json',
  TX_CONVERTIBLE_ISSUANCE: 'transactions/issuance/ConvertibleIssuance.schema.json',
  TX_CONVERTIBLE_RETRACTION: 'transactions/retraction/ConvertibleRetraction.schema.json',
  TX_CONVERTIBLE_TRANSFER: 'transactions/transfer/ConvertibleTransfer.schema.json',

  // Equity compensation
  TX_EQUITY_COMPENSATION_ACCEPTANCE: 'transactions/acceptance/EquityCompensationAcceptance.schema.json',
  TX_EQUITY_COMPENSATION_CANCELLATION: 'transactions/cancellation/EquityCompensationCancellation.schema.json',
  TX_EQUITY_COMPENSATION_EXERCISE: 'transactions/exercise/EquityCompensationExercise.schema.json',
  TX_EQUITY_COMPENSATION_ISSUANCE: 'transactions/issuance/EquityCompensationIssuance.schema.json',
  TX_EQUITY_COMPENSATION_RELEASE: 'transactions/release/EquityCompensationRelease.schema.json',
  TX_EQUITY_COMPENSATION_RETRACTION: 'transactions/retraction/EquityCompensationRetraction.schema.json',
  TX_EQUITY_COMPENSATION_TRANSFER: 'transactions/transfer/EquityCompensationTransfer.schema.json',
  TX_EQUITY_COMPENSATION_REPRICING: 'transactions/repricing/EquityCompensationRepricing.schema.json',

  // PlanSecurity compatibility wrappers
  TX_PLAN_SECURITY_ACCEPTANCE: 'transactions/acceptance/PlanSecurityAcceptance.schema.json',
  TX_PLAN_SECURITY_CANCELLATION: 'transactions/cancellation/PlanSecurityCancellation.schema.json',
  TX_PLAN_SECURITY_EXERCISE: 'transactions/exercise/PlanSecurityExercise.schema.json',
  TX_PLAN_SECURITY_ISSUANCE: 'transactions/issuance/PlanSecurityIssuance.schema.json',
  TX_PLAN_SECURITY_RELEASE: 'transactions/release/PlanSecurityRelease.schema.json',
  TX_PLAN_SECURITY_RETRACTION: 'transactions/retraction/PlanSecurityRetraction.schema.json',
  TX_PLAN_SECURITY_TRANSFER: 'transactions/transfer/PlanSecurityTransfer.schema.json',

  // Stock
  TX_STOCK_ACCEPTANCE: 'transactions/acceptance/StockAcceptance.schema.json',
  TX_STOCK_CANCELLATION: 'transactions/cancellation/StockCancellation.schema.json',
  TX_STOCK_CONVERSION: 'transactions/conversion/StockConversion.schema.json',
  TX_STOCK_ISSUANCE: 'transactions/issuance/StockIssuance.schema.json',
  TX_STOCK_REISSUANCE: 'transactions/reissuance/StockReissuance.schema.json',
  TX_STOCK_CONSOLIDATION: 'transactions/consolidation/StockConsolidation.schema.json',
  TX_STOCK_REPURCHASE: 'transactions/repurchase/StockRepurchase.schema.json',
  TX_STOCK_RETRACTION: 'transactions/retraction/StockRetraction.schema.json',
  TX_STOCK_TRANSFER: 'transactions/transfer/StockTransfer.schema.json',

  // Warrants
  TX_WARRANT_ACCEPTANCE: 'transactions/acceptance/WarrantAcceptance.schema.json',
  TX_WARRANT_CANCELLATION: 'transactions/cancellation/WarrantCancellation.schema.json',
  TX_WARRANT_EXERCISE: 'transactions/exercise/WarrantExercise.schema.json',
  TX_WARRANT_ISSUANCE: 'transactions/issuance/WarrantIssuance.schema.json',
  TX_WARRANT_RETRACTION: 'transactions/retraction/WarrantRetraction.schema.json',
  TX_WARRANT_TRANSFER: 'transactions/transfer/WarrantTransfer.schema.json',

  // Vesting
  TX_VESTING_ACCELERATION: 'transactions/vesting/VestingAcceleration.schema.json',
  TX_VESTING_START: 'transactions/vesting/VestingStart.schema.json',
  TX_VESTING_EVENT: 'transactions/vesting/VestingEvent.schema.json',
} as const;

/**
 * Fairmint OCF extension object schema paths (the hold pair).
 *
 * Paths are relative to `<OCF_EXTENSION_SCHEMA_DIR>/objects`. Source: `ocf-extension/schema` of the
 * Open Cap Table Protocol Daml repository, vendored verbatim in `schemas/ocf-extension`.
 */
export const OCF_EXTENSION_OBJECT_SCHEMA_PATHS = {
  TX_STOCK_HOLD: 'transactions/hold/StockHold.schema.json',
  TX_STOCK_HOLD_CANCELLATION: 'transactions/hold/StockHoldCancellation.schema.json',
} as const;

export type OcfSchemaObjectType = keyof typeof OCF_OBJECT_SCHEMA_PATHS | keyof typeof OCF_EXTENSION_OBJECT_SCHEMA_PATHS;

const OBJECTS_DIR_RELATIVE_PATH = 'objects';
const SCHEMA_FILE_SUFFIX = '.schema.json';
const PACKAGED_SCHEMA_DIR_RELATIVE_PATH = '../ocf-schema';
const SUBMODULE_SCHEMA_DIR_RELATIVE_PATH = '../../libs/Open-Cap-Format-OCF/schema';
const REPO_SCHEMA_DIR_RELATIVE_PATH = '../../Open-Cap-Format-OCF/schema';
const PACKAGED_EXTENSION_SCHEMA_DIR_RELATIVE_PATH = '../ocf-extension-schema';
const VENDORED_EXTENSION_SCHEMA_DIR_RELATIVE_PATH = '../../schemas/ocf-extension';

/** `$id` prefix of the OCF schemas in the submodule (the `main` branch URLs). */
const OCF_MAIN_SCHEMA_ID_PREFIX =
  'https://raw.githubusercontent.com/Open-Cap-Table-Coalition/Open-Cap-Format-OCF/main/schema/';

/**
 * The OCF commit the extension schemas pin: they reference OCF by this URL, while the submodule's `$id`s use `main`.
 * The submodule is checked out at the same commit, so each OCF schema is also registered under its pinned URL.
 */
const OCF_PINNED_SCHEMA_ID_PREFIX =
  'https://raw.githubusercontent.com/Open-Cap-Table-Coalition/Open-Cap-Format-OCF/6d8c93227de64fc014fe0a215af208f4a5432542/schema/';

let cachedAjv: Ajv | null = null;
let cachedSchemaRootDir: string | null = null;
let cachedExtensionSchemaDir: string | null = null;

const validatorCache = new Map<OcfSchemaObjectType, ValidateFunction>();
const zodSchemaCache = new Map<string, ZodType<Record<string, unknown>>>();

/**
 * Resolve the local OCF schema directory.
 */
export function resolveOcfSchemaDir(): string {
  const packagedSchemaDir = path.resolve(__dirname, PACKAGED_SCHEMA_DIR_RELATIVE_PATH);
  const submoduleSchemaDir = path.resolve(__dirname, SUBMODULE_SCHEMA_DIR_RELATIVE_PATH);
  const repoSchemaDir = path.resolve(__dirname, REPO_SCHEMA_DIR_RELATIVE_PATH);
  const candidates = [process.env.OCP_OCF_SCHEMA_DIR, packagedSchemaDir, submoduleSchemaDir, repoSchemaDir].filter(
    (candidate): candidate is string => typeof candidate === 'string' && candidate.length > 0
  );

  for (const candidate of candidates) {
    const objectsDir = path.join(candidate, OBJECTS_DIR_RELATIVE_PATH);
    if (fs.existsSync(objectsDir)) {
      return candidate;
    }
  }

  throw new OcpValidationError(
    'ocfSchemaDir',
    `OCF schema directory not found. Set OCP_OCF_SCHEMA_DIR or initialize the OCF submodule with ` +
      `"git submodule update --init --recursive libs/Open-Cap-Format-OCF" ` +
      `(or "git submodule update --init --recursive Open-Cap-Format-OCF" for root-level checkouts).`,
    {
      code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
      expectedType: 'existing directory containing schema/objects/*.schema.json',
      receivedValue: candidates,
    }
  );
}

/**
 * Resolve the local Fairmint OCF extension schema directory (the hold pair).
 *
 * Looks at `OCP_OCF_EXTENSION_SCHEMA_DIR`, the packaged `dist/ocf-extension-schema` and the vendored
 * `schemas/ocf-extension` of a source checkout.
 */
export function resolveOcfExtensionSchemaDir(): string {
  const packagedSchemaDir = path.resolve(__dirname, PACKAGED_EXTENSION_SCHEMA_DIR_RELATIVE_PATH);
  const vendoredSchemaDir = path.resolve(__dirname, VENDORED_EXTENSION_SCHEMA_DIR_RELATIVE_PATH);
  const candidates = [process.env.OCP_OCF_EXTENSION_SCHEMA_DIR, packagedSchemaDir, vendoredSchemaDir].filter(
    (candidate): candidate is string => typeof candidate === 'string' && candidate.length > 0
  );

  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, OBJECTS_DIR_RELATIVE_PATH))) {
      return candidate;
    }
  }

  throw new OcpValidationError(
    'ocfExtensionSchemaDir',
    'OCF extension schema directory not found. Set OCP_OCF_EXTENSION_SCHEMA_DIR or run the build, which copies ' +
      '"schemas/ocf-extension" to "dist/ocf-extension-schema".',
    {
      code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
      expectedType: 'existing directory containing objects/transactions/hold/*.schema.json',
      receivedValue: candidates,
    }
  );
}

function listSchemaFilesRecursively(directory: string): string[] {
  const results: string[] = [];
  const entries = fs.readdirSync(directory, { withFileTypes: true });

  for (const entry of entries) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      results.push(...listSchemaFilesRecursively(fullPath));
    } else if (entry.isFile() && entry.name.endsWith(SCHEMA_FILE_SUFFIX)) {
      results.push(fullPath);
    }
  }

  return results;
}

function readJsonFile(filePath: string): Record<string, unknown> {
  const content = fs.readFileSync(filePath, 'utf8');
  const parsed = JSON.parse(content) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new OcpValidationError('schemaFile', `Schema file is not a JSON object: ${filePath}`, {
      code: OcpErrorCodes.INVALID_FORMAT,
      receivedValue: parsed,
    });
  }
  return parsed as Record<string, unknown>;
}

const ATOM = "[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+";
const DOT_ATOM = `${ATOM}(?:\\.${ATOM})*`;

/**
 * JSON Schema's `email`: an RFC 5322 `addr-spec`, as the contract checks it. The pattern of `ajv-formats` refuses quoted
 * local parts, bracketed domains and domains of one label.
 */
const EMAIL_ADDRESS = new RegExp(
  `^(?:${DOT_ATOM}|"(?:[\\t !#-\\[\\]-~]|\\\\[\\t -~])*")@(?:${DOT_ATOM}|\\[[!-Z^-~]*\\])$`
);

function ensureAjvInitialized(): { ajv: Ajv; schemaRootDir: string; extensionSchemaDir: string } {
  if (cachedAjv && cachedSchemaRootDir && cachedExtensionSchemaDir) {
    return { ajv: cachedAjv, schemaRootDir: cachedSchemaRootDir, extensionSchemaDir: cachedExtensionSchemaDir };
  }

  const schemaRootDir = resolveOcfSchemaDir();
  const extensionSchemaDir = resolveOcfExtensionSchemaDir();
  const ajv = new Ajv({
    allErrors: true,
    strict: false,
    validateFormats: true,
  });
  addFormats(ajv);
  ajv.addFormat('email', EMAIL_ADDRESS);

  const schemaFiles = listSchemaFilesRecursively(schemaRootDir);
  for (const schemaFile of schemaFiles) {
    const schema = readJsonFile(schemaFile);
    const schemaId = schema.$id;
    if (typeof schemaId === 'string' && schemaId.length > 0) {
      ajv.addSchema(schema, schemaId);
      // The extension schemas reference OCF by its pinned commit URL, not by the `main` URL of the `$id`.
      if (schemaId.startsWith(OCF_MAIN_SCHEMA_ID_PREFIX)) {
        ajv.addSchema(schema, `${OCF_PINNED_SCHEMA_ID_PREFIX}${schemaId.slice(OCF_MAIN_SCHEMA_ID_PREFIX.length)}`);
      }
    }
  }

  for (const schemaFile of listSchemaFilesRecursively(extensionSchemaDir)) {
    const schema = readJsonFile(schemaFile);
    const schemaId = schema.$id;
    if (typeof schemaId === 'string' && schemaId.length > 0) {
      ajv.addSchema(schema, schemaId);
    }
  }

  cachedAjv = ajv;
  cachedSchemaRootDir = schemaRootDir;
  cachedExtensionSchemaDir = extensionSchemaDir;
  return { ajv, schemaRootDir, extensionSchemaDir };
}

function isExtensionObjectType(
  objectType: OcfSchemaObjectType
): objectType is keyof typeof OCF_EXTENSION_OBJECT_SCHEMA_PATHS {
  return Object.prototype.hasOwnProperty.call(OCF_EXTENSION_OBJECT_SCHEMA_PATHS, objectType);
}

function resolveSchemaObjectType(objectType: string): OcfSchemaObjectType {
  if (
    Object.prototype.hasOwnProperty.call(OCF_OBJECT_SCHEMA_PATHS, objectType) ||
    Object.prototype.hasOwnProperty.call(OCF_EXTENSION_OBJECT_SCHEMA_PATHS, objectType)
  ) {
    return objectType as OcfSchemaObjectType;
  }

  throw new OcpValidationError('object_type', `Unsupported OCF object_type: ${objectType}`, {
    code: OcpErrorCodes.UNKNOWN_ENUM_VALUE,
    expectedType: [...Object.keys(OCF_OBJECT_SCHEMA_PATHS), ...Object.keys(OCF_EXTENSION_OBJECT_SCHEMA_PATHS)].join(
      ' | '
    ),
    receivedValue: objectType,
  });
}

function getAjvValidator(objectType: OcfSchemaObjectType): ValidateFunction {
  const cached = validatorCache.get(objectType);
  if (cached) {
    return cached;
  }

  const { ajv, schemaRootDir, extensionSchemaDir } = ensureAjvInitialized();
  const schemaPath = isExtensionObjectType(objectType)
    ? path.join(extensionSchemaDir, OBJECTS_DIR_RELATIVE_PATH, OCF_EXTENSION_OBJECT_SCHEMA_PATHS[objectType])
    : path.join(schemaRootDir, OBJECTS_DIR_RELATIVE_PATH, OCF_OBJECT_SCHEMA_PATHS[objectType]);
  if (!fs.existsSync(schemaPath)) {
    throw new OcpValidationError('schemaPath', `Schema file not found for object_type ${objectType}`, {
      code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
      receivedValue: schemaPath,
    });
  }

  const schema = readJsonFile(schemaPath);
  const schemaId = schema.$id;
  let validator: ValidateFunction | undefined;

  if (typeof schemaId === 'string' && schemaId.length > 0) {
    validator = ajv.getSchema(schemaId);
  }

  validator ??= ajv.compile(schema);

  validatorCache.set(objectType, validator);
  return validator;
}

function jsonPointerToPath(pointer: string): Array<string | number> {
  if (!pointer || pointer === '/') return [];
  return pointer
    .split('/')
    .filter((segment) => segment.length > 0)
    .map((segment) => decodeURIComponent(segment))
    .map((segment) => (/^\d+$/.test(segment) ? Number(segment) : segment));
}

function ajvErrorToPath(error: ErrorObject): Array<string | number> {
  const pathFromPointer = jsonPointerToPath(error.instancePath);
  if (error.keyword === 'required' && 'missingProperty' in error.params) {
    const { missingProperty } = error.params as { missingProperty: unknown };
    if (typeof missingProperty === 'string' && missingProperty.length > 0) {
      return [...pathFromPointer, missingProperty];
    }
  }
  return pathFromPointer;
}

function formatAjvError(error: ErrorObject): string {
  const instancePath = error.instancePath && error.instancePath.length > 0 ? error.instancePath : '/';
  const message = error.message ?? 'schema validation failed';
  const params = JSON.stringify(error.params);
  return `${instancePath}: ${message} ${params}`;
}

function convertZodErrorToValidationError(error: ZodError, contextField: string): OcpValidationError {
  if (error.issues.length === 0) {
    return new OcpValidationError(contextField, 'OCF schema validation failed', {
      code: OcpErrorCodes.INVALID_FORMAT,
      receivedValue: error.issues,
    });
  }

  const [firstIssue] = error.issues;
  if (firstIssue === undefined) {
    return new OcpValidationError(contextField, 'OCF schema validation failed', {
      code: OcpErrorCodes.INVALID_FORMAT,
      receivedValue: error.issues,
    });
  }
  const firstIssuePath = firstIssue.path.join('.');
  const issuePath = firstIssuePath.length > 0 ? firstIssuePath : contextField;
  const issueMessage = error.issues
    .map((issue) => {
      const issuePathValue = issue.path.join('.');
      const formattedIssuePath = issuePathValue.length > 0 ? issuePathValue : contextField;
      return `[${formattedIssuePath}] ${issue.message}`;
    })
    .join('; ');

  const finalIssueMessage = issueMessage.length > 0 ? issueMessage : 'OCF schema validation failed';
  return new OcpValidationError(issuePath, finalIssueMessage, {
    code: OcpErrorCodes.INVALID_FORMAT,
    receivedValue: error.issues,
  });
}

function createSchemaForObjectType(objectType: OcfSchemaObjectType): ZodType<Record<string, unknown>> {
  const validator = getAjvValidator(objectType);
  return z.record(z.string(), z.unknown()).superRefine((value, ctx) => {
    const valid = validator(value);
    if (valid) return;

    // The schema says so with a `not`, whose error names neither field.
    if (objectType === 'STOCK_PLAN' && 'stock_class_id' in value && 'stock_class_ids' in value) {
      ctx.addIssue({
        code: 'custom',
        path: ['stock_class_id'],
        message: 'Give stock_class_ids or the deprecated stock_class_id, not both',
      });
    }
    const errors = validator.errors ?? [];
    for (const error of errors) {
      ctx.addIssue({
        code: 'custom',
        path: ajvErrorToPath(error),
        message: formatAjvError(error),
      });
    }
  });
}

/**
 * Get strict Zod schema for an OCF object type.
 */
export function getOcfSchema(objectType: string): ZodType<Record<string, unknown>> {
  const resolvedObjectType = resolveSchemaObjectType(objectType);
  const cached = zodSchemaCache.get(resolvedObjectType);
  if (cached) {
    return cached;
  }

  const schema = createSchemaForObjectType(resolvedObjectType);
  zodSchemaCache.set(resolvedObjectType, schema);
  return schema;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isParsedEntityType<T extends OcfEntityType>(
  value: Record<string, unknown>,
  expectedObjectType: string
): value is OcfDataTypeFor<T> & Record<string, unknown> {
  return value.object_type === expectedObjectType;
}

function parseWithOcfSchema(input: Record<string, unknown>, objectType: string): Record<string, unknown> {
  const schema = getOcfSchema(objectType);
  try {
    return schema.parse(input);
  } catch (error) {
    if (error instanceof ZodError) {
      throw convertZodErrorToValidationError(error, 'ocfObject');
    }
    throw error;
  }
}

/** Top-level fields that identify an object or point at a required one. */
const REQUIRED_REFERENCE_FIELDS = [
  'id',
  'issuer_id',
  'security_id',
  'stakeholder_id',
  'stock_class_id',
  'stock_plan_id',
  'trigger_id',
  'vesting_condition_id',
  'resulting_security_id',
  'issuance_ids',
  'resulting_security_ids',
  'security_ids',
  'stock_class_ids',
  'stock_legend_ids',
] as const;

const CAPITALIZATION_REFERENCE_FIELDS = [
  'include_stock_class_ids',
  'include_stock_plans_ids',
  'include_security_ids',
  'exclude_security_ids',
] as const;

/** Lists of objects that have ids and required references of their own. */
const NESTED_REFERENCE_FIELDS: ReadonlyArray<[list: string, fields: readonly string[]]> = [
  ['related_objects', ['object_id']],
  ['conversion_triggers', ['trigger_id']],
  ['exercise_triggers', ['trigger_id']],
  ['vesting_conditions', ['id', 'next_condition_ids']],
];

/** Path of the first of the given fields that holds the all-zero UUID, alone or in a list. */
function findPlaceholderIn(value: unknown, fields: readonly string[]): string | undefined {
  if (!isRecord(value)) return undefined;
  for (const field of fields) {
    const reference = value[field];
    if (reference === ZERO_UUID) return field;
    if (Array.isArray(reference)) {
      const index = reference.indexOf(ZERO_UUID);
      if (index >= 0) return `${field}.${index}`;
    }
  }
  return undefined;
}

/**
 * Path of the first required id or reference that holds the all-zero UUID, or `undefined`. Such a value is a
 * database placeholder for data the source never filled in. Call it after {@link normalizeZeroUuidReferences}, which
 * clears the optional references.
 */
function findZeroUuidPlaceholder(data: Record<string, unknown>): string | undefined {
  const topLevelPath = findPlaceholderIn(data, REQUIRED_REFERENCE_FIELDS);
  if (topLevelPath !== undefined) return topLevelPath;

  const capitalizationPath = findPlaceholderIn(data.capitalization_definition, CAPITALIZATION_REFERENCE_FIELDS);
  if (capitalizationPath !== undefined) return `capitalization_definition.${capitalizationPath}`;

  for (const [list, fields] of NESTED_REFERENCE_FIELDS) {
    const items: unknown = data[list];
    if (!Array.isArray(items)) continue;
    for (const [index, item] of items.entries()) {
      const itemPath = findPlaceholderIn(item, fields);
      if (itemPath !== undefined) return `${list}.${index}.${itemPath}`;
      const triggerPath = isRecord(item) ? findPlaceholderIn(item.trigger, ['relative_to_condition_id']) : undefined;
      if (triggerPath !== undefined) return `${list}.${index}.trigger.${triggerPath}`;
    }
  }
  return undefined;
}

/**
 * Parse and validate an arbitrary OCF JSON object.
 *
 * The all-zero UUID some databases write for an absent optional reference is
 * dropped before validation (see {@link normalizeZeroUuidReferences}); in an id
 * or a required reference it is refused. The declared source shape is then validated before other
 * schema-supported aliases are normalized to the SDK's canonical forms. An
 * object property set to `undefined` is treated as absent, as it serializes.
 */
export function parseOcfObject(input: unknown): Record<string, unknown> {
  assertSafeOcfJson(input, 'ocfObject');
  if (!isRecord(input)) {
    throw new OcpValidationError('ocfObject', 'Expected a JSON object', {
      code: OcpErrorCodes.INVALID_TYPE,
      expectedType: 'Record<string, unknown>',
      receivedValue: input,
    });
  }

  const normalizedInput = normalizeZeroUuidReferences(omitUndefinedProperties(input));
  const declaredObjectType = normalizedInput.object_type;
  if (typeof declaredObjectType !== 'string' || declaredObjectType.length === 0) {
    throw new OcpValidationError('object_type', 'Required field is missing or invalid', {
      code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
      expectedType: 'string',
      receivedValue: declaredObjectType,
    });
  }

  const placeholderPath = findZeroUuidPlaceholder(normalizedInput);
  if (placeholderPath !== undefined) {
    throw new OcpValidationError(
      placeholderPath,
      'The all-zero UUID is a placeholder, not an identifier; give the real one',
      { code: OcpErrorCodes.INVALID_FORMAT, expectedType: 'identifier', receivedValue: ZERO_UUID }
    );
  }

  const source = parseWithOcfSchema(normalizedInput, declaredObjectType);

  let normalized: Record<string, unknown>;
  try {
    normalized = normalizeOcfData(source);
  } catch (error) {
    if (error instanceof OcpValidationError) {
      throw error;
    }
    const message = error instanceof Error ? error.message : 'Failed to normalize OCF data';
    throw new OcpValidationError('ocfObject', message, {
      code: OcpErrorCodes.INVALID_FORMAT,
      receivedValue: source,
    });
  }
  const objectType = normalized.object_type;
  if (typeof objectType !== 'string' || objectType.length === 0) {
    throw new OcpValidationError('object_type', 'Required field is missing or invalid', {
      code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
      expectedType: 'string',
      receivedValue: objectType,
    });
  }

  return parseWithOcfSchema(normalized, objectType);
}

/** The types that hold conversion rights. */
const CONVERSION_RIGHT_HOLDERS: ReadonlySet<OcfEntityType> = new Set([
  'convertibleIssuance',
  'stockClass',
  'warrantIssuance',
]);

/**
 * Parse and validate OCF input for a specific SDK entity type.
 *
 * The input may use the spellings the OCF schema keeps for older data: a `TX_PLAN_SECURITY_*` object_type for an
 * equity compensation transaction, or a stock plan's `stock_class_id`. It may also leave out the `type` of a conversion
 * right. The result always has the canonical form.
 */
export function parseOcfEntityInput<T extends OcfEntityType>(entityType: T, input: unknown): OcfDataTypeFor<T> {
  assertSafeOcfJson(input, entityType);
  if (!isRecord(input)) {
    throw new OcpValidationError(`${entityType}`, 'Expected a JSON object', {
      code: OcpErrorCodes.INVALID_TYPE,
      expectedType: 'Record<string, unknown>',
      receivedValue: input,
    });
  }

  const expectedObjectType = resolveSchemaObjectType(ENTITY_OBJECT_TYPE_MAP[entityType]);
  const objectInput = input;
  const receivedObjectType = objectInput.object_type;
  if (typeof receivedObjectType !== 'string' || receivedObjectType.length === 0) {
    throw new OcpValidationError('object_type', 'Required field is missing or invalid', {
      code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
      expectedType: expectedObjectType,
      receivedValue: receivedObjectType,
    });
  }
  if (normalizeObjectType(receivedObjectType) !== expectedObjectType) {
    throw new OcpValidationError(
      'object_type',
      `Entity type "${entityType}" expects object_type "${expectedObjectType}", received "${receivedObjectType}"`,
      {
        code: OcpErrorCodes.INVALID_FORMAT,
        expectedType: expectedObjectType,
        receivedValue: receivedObjectType,
      }
    );
  }

  const parsed = parseOcfObject(objectInput);
  if (!isParsedEntityType<T>(parsed, expectedObjectType)) {
    const parsedObjectType = parsed.object_type;
    const receivedObjectTypeMessage =
      typeof parsedObjectType === 'string' ? parsedObjectType : JSON.stringify(parsedObjectType);
    throw new OcpValidationError(
      'object_type',
      `Entity type "${entityType}" expects object_type "${expectedObjectType}", received "${receivedObjectTypeMessage}"`,
      {
        code: OcpErrorCodes.INVALID_FORMAT,
        expectedType: expectedObjectType,
        receivedValue: parsedObjectType,
      }
    );
  }

  return CONVERSION_RIGHT_HOLDERS.has(entityType) ? withStatedConversionRightTypes(parsed) : parsed;
}

/**
 * Clear schema caches (test utility).
 */
export function resetOcfSchemaRegistryForTests(): void {
  cachedAjv = null;
  cachedSchemaRootDir = null;
  cachedExtensionSchemaDir = null;
  validatorCache.clear();
  zodSchemaCache.clear();
}
