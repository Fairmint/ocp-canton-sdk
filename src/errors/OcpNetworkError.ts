import { OcpErrorCodes, type OcpErrorCode } from './codes';
import {
  defineReadonlyErrorFields,
  mergeDiagnosticContext,
  OcpError,
  toSafeDiagnosticText,
  type OcpErrorContext,
} from './OcpError';

export interface OcpNetworkErrorOptions {
  endpoint?: string;
  statusCode?: number;
  cause?: Error;
  /** Defaults to CONNECTION_FAILED */
  code?: OcpErrorCode;
  classification?: string;
  context?: OcpErrorContext;
}

/**
 * A network operation failed, such as a connection failure, timeout, or rate limit.
 *
 * For your own code to throw: SDK operations do not throw it. They propagate the canton-node-sdk client's error, or wrap
 * it in an `OcpContractError` whose `code` can be `CONNECTION_FAILED`.
 */
export class OcpNetworkError extends OcpError {
  readonly endpoint?: string;

  readonly statusCode?: number;

  constructor(message: string, options?: OcpNetworkErrorOptions) {
    const code = options?.code ?? OcpErrorCodes.CONNECTION_FAILED;
    const endpoint = options?.endpoint === undefined ? undefined : toSafeDiagnosticText(options.endpoint, 512);
    const context = mergeDiagnosticContext(options?.context, { endpoint, statusCode: options?.statusCode });
    super(message, code, options?.cause, {
      classification: options?.classification ?? 'network_error',
      context,
    });
    this.name = 'OcpNetworkError';
    this.endpoint = endpoint;
    this.statusCode = options?.statusCode;
    defineReadonlyErrorFields(this, { endpoint, statusCode: options?.statusCode });
  }
}
