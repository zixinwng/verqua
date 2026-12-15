import { SearchError } from "@verqua/runtime";

export type AdapterErrorCode =
  | "timeout"
  | "http_error"
  | "invalid_response"
  | "request_failed"
  | "config_error";

export interface AdapterErrorOptions {
  status?: number;
  retryable?: boolean;
  details?: unknown;
  cause?: unknown;
}

/**
 * Structured adapter failure. Extends `SearchError` so the runtime's fail-open
 * logic keeps treating adapter failures as upstream errors instead of unknown
 * exceptions.
 */
export class AdapterError extends SearchError {
  constructor(code: AdapterErrorCode, message: string, options: AdapterErrorOptions = {}) {
    super(code, message, options);
    this.name = "AdapterError";
  }
}
