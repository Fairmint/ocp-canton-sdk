import { OcpErrorCodes, type OcpErrorCode } from './codes';
import {
  defineReadonlyErrorFields,
  mergeDiagnosticContext,
  OcpError,
  toSafeDiagnosticText,
  type OcpErrorContext,
} from './OcpError';

export interface OcpContractErrorOptions {
  contractId?: string;
  templateId?: string;
  choice?: string;
  cause?: Error;
  /** Defaults to CHOICE_FAILED */
  code?: OcpErrorCode;
  /**
   * Whether resubmitting the same command can succeed (default false). The SDK never resubmits; a caller that
   * reconciles the command's outcome decides.
   */
  retryable?: boolean;
  /** Structured failure classification override */
  classification?: string;
  context?: OcpErrorContext;
}

/**
 * A Canton/DAML contract operation failed, such as exercising a choice, fetching contract data, or finding an expected
 * result in a transaction.
 *
 * @example
 * ```typescript
 * try {
 *   await ocp.OpenCapTable.stakeholder.get({ contractId });
 * } catch (error) {
 *   if (error instanceof OcpContractError) {
 *     console.error(`Contract error on ${error.choice}: ${error.message}`);
 *     console.error(`Contract ID: ${error.contractId}`);
 *   }
 * }
 * ```
 */
export class OcpContractError extends OcpError {
  readonly contractId?: string;

  readonly templateId?: string;

  readonly choice?: string;

  /** Whether resubmitting the same command can succeed. Deterministic failures, such as a rejection, are not. */
  readonly retryable: boolean;

  constructor(message: string, options?: OcpContractErrorOptions) {
    const code = options?.code ?? OcpErrorCodes.CHOICE_FAILED;
    const contractId = options?.contractId === undefined ? undefined : toSafeDiagnosticText(options.contractId, 512);
    const templateId = options?.templateId === undefined ? undefined : toSafeDiagnosticText(options.templateId, 512);
    const choice = options?.choice === undefined ? undefined : toSafeDiagnosticText(options.choice, 256);
    const retryable = options?.retryable ?? false;
    const context = mergeDiagnosticContext(options?.context, {
      contractId,
      templateId,
      choice,
      retryable: options?.retryable,
    });
    super(message, code, options?.cause, {
      classification: options?.classification ?? 'contract_error',
      context,
    });
    this.name = 'OcpContractError';
    this.contractId = contractId;
    this.templateId = templateId;
    this.choice = choice;
    this.retryable = retryable;
    defineReadonlyErrorFields(this, { contractId, templateId, choice, retryable });
  }
}
