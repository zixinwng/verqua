import { SearchError } from "./errors.js";
import type { FetchLike } from "./types.js";

export function unrefTimer(timer: ReturnType<typeof setTimeout>): void {
  const candidate = timer as unknown as { unref?: () => void };
  candidate.unref?.();
}

export function joinUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/u, "")}${path}`;
}

export async function fetchWithTimeout(
  fetchImpl: FetchLike,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new SearchError("REQUEST_TIMEOUT", `request to ${url} timed out`, { retryable: true }));
    }, timeoutMs);
    unrefTimer(timer);
  });

  try {
    return await Promise.race([
      fetchImpl(url, { ...init, signal: controller.signal }),
      timeout,
    ]);
  } catch (error) {
    if (error instanceof SearchError) throw error;
    if (controller.signal.aborted) {
      throw new SearchError("REQUEST_TIMEOUT", `request to ${url} timed out`, { retryable: true });
    }
    throw new SearchError("REQUEST_FAILED", `request to ${url} failed`, {
      retryable: true,
      cause: error,
    });
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function readJson(response: Response, code: string): Promise<unknown> {
  try {
    return await response.json();
  } catch (error) {
    throw new SearchError(code, "invalid JSON response", { cause: error });
  }
}
