import { base64ToBytes, bytesToBase64, randomBytes } from "./ids.js";

export const PASSWORD_HASH_ITERATIONS = 120_000;
/**
 * Deliberately cheap PBKDF2 work factor for the shared public demo accounts
 * (Cloudflare Workers Free has a 10ms CPU budget; 120k iterations blows it).
 * Only selected via VERQUA_DEMO_MODE=true or explicit seed parameter.
 */
export const DEMO_PASSWORD_HASH_ITERATIONS = 1_000;
const KEY_LENGTH_BYTES = 32;
const SALT_BYTES = 16;
const DIGEST = "SHA-256";

export type PasswordStrengthResult =
  | { ok: true }
  | {
      ok: false;
      reason: "too_short" | "too_long" | "missing_letter" | "missing_number";
    };

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;

export function validatePasswordStrength(password: string): PasswordStrengthResult {
  if (password.length < PASSWORD_MIN_LENGTH) {
    return { ok: false, reason: "too_short" };
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    return { ok: false, reason: "too_long" };
  }
  if (!/[A-Za-z]/.test(password)) {
    return { ok: false, reason: "missing_letter" };
  }
  if (!/[0-9]/.test(password)) {
    return { ok: false, reason: "missing_number" };
  }
  return { ok: true };
}

function defaultHashIterations(): number {
  const demoMode =
    typeof process !== "undefined" ? process.env?.VERQUA_DEMO_MODE : undefined;
  return demoMode === "true" || demoMode === "1"
    ? DEMO_PASSWORD_HASH_ITERATIONS
    : PASSWORD_HASH_ITERATIONS;
}

export async function hashPassword(
  password: string,
  iterations = defaultHashIterations(),
): Promise<string> {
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
