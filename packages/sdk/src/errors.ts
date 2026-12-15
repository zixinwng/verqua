export type VerquaSdkErrorCode =
  | "invalid_request"
  | "timeout"
  | "network_error"
  | "unauthorized"
  | "forbidden"
  | "module_disabled"
  | "not_found"
  | "invalid_response"
  | "server_error"
  | "http_error";

export interface VerquaSdkErrorOptions {
  status?: number;
  serverCode?: string;
  details?: unknown;
  cause?: unknown;
}

export class VerquaSdkError extends Error {
  readonly code: VerquaSdkErrorCode;
  readonly status?: number;
  readonly serverCode?: string;
  readonly details?: unknown;

  constructor(
    code: VerquaSdkErrorCode,
    message: string,
    options: VerquaSdkErrorOptions = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "VerquaSdkError";
    this.code = code;
    if (options.status !== undefined) this.status = options.status;
    if (options.serverCode !== undefined) this.serverCode = options.serverCode;
    if (options.details !== undefined) this.details = options.details;
  }
}

export function isVerquaSdkError(value: unknown): value is VerquaSdkError {
  return value instanceof VerquaSdkError;
}
