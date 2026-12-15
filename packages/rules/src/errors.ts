export class RulesError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message?: string,
    readonly details?: unknown,
  ) {
    super(message ?? code);
    this.name = "RulesError";
  }
}

export function isRulesError(error: unknown): error is RulesError {
  return error instanceof RulesError;
}
