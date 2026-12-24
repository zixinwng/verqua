import { describe, expect, it } from "vitest";
import { hasUsableDefaultLlm } from "./llm";

const base = {
  id: "llm-1",
  name: "主模型",
  kind: "openai_compatible" as const,
  base_url: "https://api.example.com/v1",
  model: "gpt-4o-mini",
  is_default: true,
  has_api_key: true,
  created_at: "2026-12-15T08:00:00.000Z",
};

describe("hasUsableDefaultLlm", () => {
  it("returns false when there are no providers", () => {
    expect(hasUsableDefaultLlm([])).toBe(false);
  });

  it("returns false when no provider is marked as default", () => {
    expect(hasUsableDefaultLlm([{ ...base, is_default: false }])).toBe(false);
  });

  it("returns false when the default provider is missing a key or base URL", () => {
    expect(hasUsableDefaultLlm([{ ...base, has_api_key: false }])).toBe(false);
    expect(hasUsableDefaultLlm([{ ...base, base_url: null }])).toBe(false);
    expect(hasUsableDefaultLlm([{ ...base, base_url: "   " }])).toBe(false);
  });

  it("returns true for a complete default OpenAI-compatible or Workers AI provider", () => {
    expect(hasUsableDefaultLlm([base])).toBe(true);
    expect(
      hasUsableDefaultLlm([
        {
          ...base,
          id: "llm-w",
          kind: "workers_ai",
          base_url: null,
          has_api_key: false,
        },
      ]),
    ).toBe(true);
  });
});
