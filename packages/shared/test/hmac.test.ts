import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  createSignatureHeader,
  hmacSha256Hex,
  signHmacSha256,
  verifyHmacSha256,
  verifySignatureHeader,
} from "../src/index.js";

const SECRET = "verqua-webhook-secret";

function nodeHmac(secret: string, payload: string): string {
  return createHmac("sha256", secret).update(payload, "utf8").digest("hex");
}

describe("HMAC-SHA256 signing", () => {
  it("matches node:crypto across ASCII and UTF-8 payloads", () => {
    const payloads = [
      "",
      "hello",
      JSON.stringify({ event: "experiment.concluded", reason: "CTR +3.2%" }),
      "线上零结果查询 🚀",
      "x".repeat(10_000),
    ];
    for (const payload of payloads) {
      expect(hmacSha256Hex(SECRET, payload)).toBe(nodeHmac(SECRET, payload));
      expect(signHmacSha256(SECRET, payload)).toBe(nodeHmac(SECRET, payload));
    }
  });

  it("handles keys longer than the SHA-256 block size", () => {
    const longSecret = "k".repeat(100);
    expect(hmacSha256Hex(longSecret, "payload")).toBe(nodeHmac(longSecret, "payload"));
  });

  it("verifies hex and sha256=<hex> signatures", () => {
    const payload = '{"query":"iphone 16 pro"}';
    const signature = signHmacSha256(SECRET, payload);
    expect(verifyHmacSha256(SECRET, payload, signature)).toBe(true);
    expect(verifyHmacSha256(SECRET, payload, `sha256=${signature}`)).toBe(true);
    expect(verifyHmacSha256(SECRET, payload, `SHA256=${signature.toUpperCase()}`)).toBe(true);
  });

  it("rejects tampered payloads, wrong secrets and malformed signatures", () => {
    const payload = '{"query":"iphone 16 pro"}';
    const signature = signHmacSha256(SECRET, payload);
    expect(verifyHmacSha256(SECRET, `${payload} `, signature)).toBe(false);
    expect(verifyHmacSha256("other-secret", payload, signature)).toBe(false);
    expect(verifyHmacSha256(SECRET, payload, "sha256=deadbeef")).toBe(false);
    expect(verifyHmacSha256(SECRET, payload, "not-a-signature")).toBe(false);
  });

  it("builds and verifies the standard x-searchlab-signature header", () => {
    const payload = '{"event":"round.completed"}';
    const header = createSignatureHeader(SECRET, payload);
    expect(header).toBe(`sha256=${nodeHmac(SECRET, payload)}`);
    expect(verifySignatureHeader(SECRET, payload, header)).toBe(true);
    expect(verifySignatureHeader(SECRET, "tampered", header)).toBe(false);
  });
});
