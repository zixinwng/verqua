export class CasesError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message?: string,
    readonly details?: unknown,
  ) {
    super(message ?? code);
    this.name = "CasesError";
  }
}

export function isCasesError(error: unknown): error is CasesError {
  return error instanceof CasesError;
}
