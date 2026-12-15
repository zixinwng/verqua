import { hexToBytes, sha256Hex } from "./hash.js";

const BLOCK_SIZE = 64;
const SIGNATURE_PREFIX = "sha256=";

function toBytes(input: string | Uint8Array): Uint8Array {
  return typeof input === "string" ? new TextEncoder().encode(input) : input;
}

function timingSafeEqualHex(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let index = 0; index < left.length; index += 1) {
    diff |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return diff === 0;
}

/**
 * Pure-TS HMAC-SHA256 returning a lowercase hex digest. Works identically in
 * Node 22, Cloudflare Workers and browsers without `node:crypto` or WebCrypto.
 */
export function hmacSha256Hex(
  secret: string | Uint8Array,
  payload: string | Uint8Array,
): string {
  const rawKey = toBytes(secret);
  const key = rawKey.length > BLOCK_SIZE ? hexToBytes(sha256Hex(rawKey)) : rawKey;
  const paddedKey = new Uint8Array(BLOCK_SIZE);
  paddedKey.set(key);

  const payloadBytes = toBytes(payload);
  const inner = new Uint8Array(BLOCK_SIZE + payloadBytes.length);
  for (let index = 0; index < BLOCK_SIZE; index += 1) {
    inner[index] = paddedKey[index]! ^ 0x36;
  }
  inner.set(payloadBytes, BLOCK_SIZE);
  const innerDigest = hexToBytes(sha256Hex(inner));

  const outer = new Uint8Array(BLOCK_SIZE + innerDigest.length);
  for (let index = 0; index < BLOCK_SIZE; index += 1) {
    outer[index] = paddedKey[index]! ^ 0x5c;
  }
  outer.set(innerDigest, BLOCK_SIZE);
  return sha256Hex(outer);
}

/** Signs a payload and returns the raw lowercase hex signature. */
export function signHmacSha256(
  secret: string | Uint8Array,
  payload: string | Uint8Array,
): string {
  return hmacSha256Hex(secret, payload);
}

/**
 * Verifies a hex or `sha256=<hex>` signature against the payload. Comparison
 * is constant-time over the hex digest.
 */
export function verifyHmacSha256(
  secret: string | Uint8Array,
  payload: string | Uint8Array,
  signature: string,
): boolean {
  let candidate = signature.trim();
  if (candidate.toLowerCase().startsWith(SIGNATURE_PREFIX)) {
    candidate = candidate.slice(SIGNATURE_PREFIX.length);
  }
  candidate = candidate.toLowerCase();
  if (!/^[0-9a-f]{64}$/u.test(candidate)) return false;
  const expected = hmacSha256Hex(secret, payload);
  return timingSafeEqualHex(expected, candidate);
}

/** Builds the standard `x-searchlab-signature` header value. */
export function createSignatureHeader(
  secret: string | Uint8Array,
  payload: string | Uint8Array,
): string {
  return `${SIGNATURE_PREFIX}${hmacSha256Hex(secret, payload)}`;
}

/** Verifies a standard `x-searchlab-signature` header value. */
export function verifySignatureHeader(
  secret: string | Uint8Array,
  payload: string | Uint8Array,
  header: string,
): boolean {
  return verifyHmacSha256(secret, payload, header);
}
