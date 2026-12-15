import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, apiRequest, getStoredToken, setStoredToken } from "./client";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe("apiRequest", () => {
  it("attaches bearer token and serializes query params", async () => {
    setStoredToken("tok-123");
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ items: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await apiRequest<{ items: unknown[] }>("/api/cases/cases", {
      query: { limit: 10, status: "open", empty: undefined },
    });

    expect(result.items).toEqual([]);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/cases/cases?limit=10&status=open");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer tok-123");
  });

  it("throws ApiError and clears stored token on 401", async () => {
    setStoredToken("expired-token");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ error: "unauthorized" }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );

    await expect(apiRequest("/api/platform/tenant")).rejects.toMatchObject({
      status: 401,
      code: "unauthorized",
    });
    expect(getStoredToken()).toBeNull();
  });

  it("wraps network failures into ApiError", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("fetch failed"))));
    const error = await apiRequest("/api/platform/tenant").catch((err: unknown) => err);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe("network_error");
  });
});
