import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { normalizeQuery, queryHash, sha256Hex } from "../src/index.js";

interface QueryHashVector {
  vector_version: number;
  contract_version: string;
  cases: Array<{
    id: string;
    description: string;
    input: { query: string };
    expected: { query_hash: string };
  }>;
}

const vector = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("../../../contracts/vectors/query-hash.json", import.meta.url)),
    "utf8",
  ),
) as QueryHashVector;

describe("query_hash pure function", () => {
  it("matches every golden vector", () => {
    expect(vector.contract_version).toBe("2.0.1");
    for (const testCase of vector.cases) {
      expect(queryHash(testCase.input.query), testCase.id).toBe(testCase.expected.query_hash);
    }
  });

  it("computes the standard SHA-256 of an ASCII payload", () => {
    expect(sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(queryHash("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it("normalizes case, leading/trailing and repeated whitespace", () => {
    expect(normalizeQuery("  iPhone   16 Pro  ")).toBe("iphone 16 pro");
    expect(queryHash("  iPhone   16 Pro  ")).toBe(queryHash("iphone 16 pro"));
  });

  it("applies NFKC before hashing full-width and compatibility characters", () => {
    expect(normalizeQuery("ｉＰｈｏｎｅ")).toBe("iphone");
    expect(queryHash("ｉＰｈｏｎｅ")).toBe(queryHash("iphone"));
    expect(queryHash("iphone\u00a016")).toBe(queryHash("iphone 16"));
  });

  it("handles empty and whitespace-only queries deterministically", () => {
    expect(queryHash("")).toMatch(/^[0-9a-f]{64}$/);
    expect(queryHash("")).toBe(queryHash("   \t\n "));
    expect(queryHash("")).toBe(sha256Hex(""));
  });
});
