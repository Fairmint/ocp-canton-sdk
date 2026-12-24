import { OcpErrorCodes, type OcpErrorCode } from './codes';
import {
  defineReadonlyErrorFields,
  mergeDiagnosticContext,
  OcpError,
  toSafeDiagnosticText,
  type OcpErrorContext,
} from './OcpError';

export interface OcpParseErrorOptions {
  /** Description of the data being parsed, e.g. `stakeholder.stakeholder_type` */
  source?: string;
  cause?: Error;
  /** Defaults to INVALID_RESPONSE */
  code?: OcpErrorCode;
  classification?: string;
  context?: OcpErrorContext;
}

/**
 * Data could not be parsed or transformed, such as an invalid DAML response, unknown enum value, or schema mismatch.
 *
 * @example
 * ```typescript
 * try {
 *   const result = await ocp.OpenCapTable.stakeholder.get(params);
 * } catch (error) {
 *   if (error instanceof OcpParseError) {
 *     console.error(`Parse error in ${error.source}: ${error.message}`);
 *   }
 * }
 * ```
 */
export class OcpParseError extends OcpError {
  /** Description of the data being parsed, e.g. `stakeholder.stakeholder_type` */
  readonly source?: string;

  constructor(message: string, options?: OcpParseErrorOptions) {
    const code = options?.code ?? OcpErrorCodes.INVALID_RESPONSE;
    const source = options?.source === undefined ? undefined : toSafeDiagnosticText(options.source, 512);
    const context = mergeDiagnosticContext(options?.context, { source });
    super(message, code, options?.cause, {
      classification: options?.classification ?? 'parse_error',
      context,
    });
    this.name = 'OcpParseError';
    this.source = source;
    defineReadonlyErrorFields(this, { source });
  }
}
