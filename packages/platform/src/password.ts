import { base64ToBytes, bytesToBase64, randomBytes } from "./ids.js";

const ITERATIONS = 120_000;
const KEY_LENGTH_BYTES = 32;
const SALT_BYTES = 16;
const DIGEST = "SHA-256";

export async function hashPassword(password: string, iterations = ITERATIONS): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const derived = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      hash: DIGEST,
      salt,
      iterations,
    },
    key,
    KEY_LENGTH_BYTES * 8,
  );
  return [
    "pbkdf2",
    "sha256",
    String(iterations),
    bytesToBase64(salt),
    bytesToBase64(new Uint8Array(derived)),
  ].join("$");
}

function timingSafeEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let index = 0; index < left.length; index += 1) {
    diff |= left[index]! ^ right[index]!;
  }
  return diff === 0;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 5) return false;
  const [scheme, digest, iterationsRaw, saltRaw, hashRaw] = parts;
  if (scheme !== "pbkdf2" || digest !== "sha256") return false;
  const iterations = Number.parseInt(iterationsRaw ?? "", 10);
  if (!Number.isFinite(iterations) || iterations <= 0) return false;
  let salt: Uint8Array<ArrayBuffer>;
  let expected: Uint8Array<ArrayBuffer>;
  try {
    salt = base64ToBytes(saltRaw ?? "");
    expected = base64ToBytes(hashRaw ?? "");
  } catch {
    return false;
  }
  if (expected.length !== KEY_LENGTH_BYTES) return false;
  try {
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(password),
      "PBKDF2",
      false,
      ["deriveBits"],
    );
    const derived = new Uint8Array(
      await crypto.subtle.deriveBits(
        {
          name: "PBKDF2",
          hash: DIGEST,
          salt,
          iterations,
        },
        key,
        KEY_LENGTH_BYTES * 8,
      ),
    );
    return timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}
