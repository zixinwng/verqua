import { base64ToBytes, bytesToBase64 } from "./ids.js";

/**
 * AES-256-GCM credential encryption built purely on WebCrypto so it runs
 * unchanged in Node 22, Cloudflare Workers and browsers.
 *
 * Envelope format: `enc:v1:<base64(iv)>:<base64(ciphertext || GCM tag)>`.
 */

export const SECRET_FORMAT_PREFIX = "enc:v1:";
export const ENCRYPTION_KEY_BYTES = 32;
export const IV_BYTES = 12;
const GCM_TAG_BYTES = 16;
const HEX_KEY_RE = /^[0-9a-fA-F]{64}$/;
const BASE64_KEY_RE = /^[A-Za-z0-9+/]+={0,2}$/;

export class EncryptionKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EncryptionKeyError";
  }
}

export class EncryptionFormatError extends Error {
  constructor(message = "Unsupported encrypted secret envelope") {
    super(message);
    this.name = "EncryptionFormatError";
  }
}

export class DecryptionError extends Error {
  constructor(message = "Failed to decrypt secret") {
    super(message);
    this.name = "DecryptionError";
  }
}

export type EncryptionKeyInput = CryptoKey | string | Uint8Array;

function decodeKeyMaterial(input: string | Uint8Array): Uint8Array<ArrayBuffer> {
  if (input instanceof Uint8Array) {
    if (input.length !== ENCRYPTION_KEY_BYTES) {
      throw new EncryptionKeyError("Encryption key must be exactly 32 bytes");
    }
    return new Uint8Array(input);
  }
  const raw = input.trim();
  if (raw.length === 0) {
    throw new EncryptionKeyError("Encryption key is required");
  }
  if (HEX_KEY_RE.test(raw)) {
    const bytes = new Uint8Array(ENCRYPTION_KEY_BYTES);
    for (let index = 0; index < ENCRYPTION_KEY_BYTES; index += 1) {
      bytes[index] = Number.parseInt(raw.slice(index * 2, index * 2 + 2), 16);
    }
    return bytes;
  }
  if (BASE64_KEY_RE.test(raw)) {
    const padded = raw + "=".repeat((4 - (raw.length % 4)) % 4);
    try {
      const bytes = base64ToBytes(padded);
      if (bytes.length === ENCRYPTION_KEY_BYTES) return bytes;
    } catch {
      // Fall through to the shared validation error.
    }
  }
  throw new EncryptionKeyError(
    "Encryption key must be 32 bytes encoded as 64-char hex or base64",
  );
}

export async function importEncryptionKey(input: string | Uint8Array): Promise<CryptoKey> {
  const bytes = decodeKeyMaterial(input);
  return crypto.subtle.importKey("raw", bytes, { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
}

async function resolveKey(input: EncryptionKeyInput): Promise<CryptoKey> {
  if (typeof input === "string" || input instanceof Uint8Array) {
    return importEncryptionKey(input);
  }
  return input;
}

export async function encryptSecret(
  key: EncryptionKeyInput,
  plaintext: string,
): Promise<string> {
  const cryptoKey = await resolveKey(key);
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    cryptoKey,
    new TextEncoder().encode(plaintext),
  );
  return `${SECRET_FORMAT_PREFIX}${bytesToBase64(iv)}:${bytesToBase64(
    new Uint8Array(ciphertext),
  )}`;
}

export async function decryptSecret(
  key: EncryptionKeyInput,
  envelope: string,
): Promise<string> {
  const cryptoKey = await resolveKey(key);
  if (typeof envelope !== "string" || !envelope.startsWith(SECRET_FORMAT_PREFIX)) {
    throw new EncryptionFormatError();
  }
  const body = envelope.slice(SECRET_FORMAT_PREFIX.length);
  const separator = body.indexOf(":");
  if (separator === -1) throw new EncryptionFormatError();
  let iv: Uint8Array<ArrayBuffer>;
  let ciphertext: Uint8Array<ArrayBuffer>;
  try {
    iv = base64ToBytes(body.slice(0, separator));
    ciphertext = base64ToBytes(body.slice(separator + 1));
  } catch {
    throw new EncryptionFormatError();
  }
  if (iv.length !== IV_BYTES || ciphertext.length < GCM_TAG_BYTES) {
    throw new EncryptionFormatError();
  }
  try {
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv },
      cryptoKey,
      ciphertext,
    );
    return new TextDecoder().decode(plaintext);
  } catch {
    throw new DecryptionError();
  }
}

export async function createEncryption(secret: string | Uint8Array): Promise<{
  encrypt(plaintext: string): Promise<string>;
  decrypt(envelope: string): Promise<string>;
}> {
  const key = await importEncryptionKey(secret);
  return {
    encrypt: (plaintext) => encryptSecret(key, plaintext),
    decrypt: (envelope) => decryptSecret(key, envelope),
  };
}

export function isEncryptedSecret(value: string | null | undefined): boolean {
  return typeof value === "string" && value.startsWith(SECRET_FORMAT_PREFIX);
}
