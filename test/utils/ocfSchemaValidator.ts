import * as path from 'path';
import { OcpValidationError } from '../../src/errors';
import { parseOcfObject, resetOcfSchemaRegistryForTests, resolveOcfSchemaDir } from '../../src/utils/ocfZodSchemas';

class OcfSchemaValidator {
  private readonly schemaDir: string;
  private readonly schemasAvailable: boolean;

  constructor() {
    this.schemaDir = path.resolve(__dirname, '../..', 'libs/Open-Cap-Format-OCF/schema');
    try {
      resolveOcfSchemaDir();
      this.schemasAvailable = true;
    } catch {
      this.schemasAvailable = false;
    }
  }

  /** False when the OCF submodule is not initialized. */
  isAvailable(): boolean {
    return this.schemasAvailable;
  }

  getSchemaDir(): string {
    return this.schemaDir;
  }

  async validate(ocfObject: Record<string, unknown>): Promise<{ valid: boolean; errors: string[] }> {
    try {
      await Promise.resolve(parseOcfObject(ocfObject));
      return { valid: true, errors: [] };
    } catch (error) {
      if (error instanceof OcpValidationError) {
        return {
          valid: false,
          errors: [error.message],
        };
      }
      return {
        valid: false,
        errors: [error instanceof Error ? error.message : String(error)],
      };
    }
  }
}

let validatorInstance: OcfSchemaValidator | undefined;

export function getOcfValidator(): OcfSchemaValidator {
  validatorInstance ??= new OcfSchemaValidator();
  return validatorInstance;
}

/** False when the OCF submodule is not initialized. */
export function isOcfValidationAvailable(): boolean {
  return getOcfValidator().isAvailable();
}

/** @throws Error if the object is invalid, or if schemas are missing and OCP_SKIP_OCF_VALIDATION is not `true` */
export async function validateOcfObject(ocfObject: Record<string, unknown>): Promise<void> {
  const validator = getOcfValidator();

  if (!validator.isAvailable()) {
    const skipValidation = process.env.OCP_SKIP_OCF_VALIDATION === 'true';
    if (skipValidation) {
      console.warn(
        '[OCF Validation] Skipping validation - OCF submodule not initialized.\n' +
          '  Run: git submodule update --init --recursive libs/Open-Cap-Format-OCF'
      );
      return;
    }
    throw new Error(
      `OCF schema validation unavailable.\n\n` +
        `The OCF schema submodule is not initialized at:\n` +
        `  ${validator.getSchemaDir()}\n\n` +
        `To enable OCF validation, initialize the submodule:\n` +
        `  git submodule update --init --recursive libs/Open-Cap-Format-OCF\n\n` +
        `To skip validation (development only), set:\n` +
        `  export OCP_SKIP_OCF_VALIDATION=true`
    );
  }

  const result = await validator.validate(ocfObject);

  if (!result.valid) {
    const errorMessage = `OCF validation failed:\n${result.errors.join('\n')}`;
    throw new Error(errorMessage);
  }
}

/** @internal */
export function resetOcfValidator(): void {
  validatorInstance = undefined;
  resetOcfSchemaRegistryForTests();
}
