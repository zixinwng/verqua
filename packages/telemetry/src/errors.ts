export class TelemetryError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message?: string,
    public readonly details?: unknown,
  ) {
    super(message ?? code);
    this.name = "TelemetryError";
  }
}

export function isTelemetryError(error: unknown): error is TelemetryError {
  return error instanceof TelemetryError;
}
