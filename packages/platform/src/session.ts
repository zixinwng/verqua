import { hmacSha256Hex, verifyHmacSha256 } from "@verqua/shared";
import { base64UrlToBytes, bytesToBase64Url, randomId } from "./ids.js";
import type { Role } from "./types.js";

export const SESSION_TOKEN_PREFIX = "vqsess.";
export const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;

export interface SessionClaims {
  sub: string;
  tenantId: string;
  role: Role;
  iat: number;
  exp: number;
  jti: string;
}

export interface SignSessionInput {
  userId: string;
  tenantId: string;
  role: Role;
}

export interface SignSessionOptions {
  ttlSeconds?: number;
  now?: Date;
  jti?: string;
}

function encodePayload(claims: SessionClaims): string {
  return bytesToBase64Url(new TextEncoder().encode(JSON.stringify(claims)));
}

function signingInput(payloadPart: string): string {
  return `${SESSION_TOKEN_PREFIX}${payloadPart}`;
}

export function signSessionToken(
  input: SignSessionInput,
  secret: string,
  options: SignSessionOptions = {},
): string {
  if (!secret) throw new Error("Session secret is required");
  const nowSeconds = Math.floor((options.now ?? new Date()).getTime() / 1000);
  const ttl = options.ttlSeconds ?? SESSION_TTL_SECONDS;
  const claims: SessionClaims = {
    sub: input.userId,
    tenantId: input.tenantId,
    role: input.role,
    iat: nowSeconds,
    exp: nowSeconds + ttl,
    jti: options.jti ?? randomId("ses"),
  };
  const payloadPart = encodePayload(claims);
  const inputPart = signingInput(payloadPart);
  const signature = hmacSha256Hex(secret, inputPart);
  return `${inputPart}.${signature}`;
}

export function verifySessionToken(
  token: string,
  secret: string,
  now: Date = new Date(),
): SessionClaims | null {
  if (!secret || !token.startsWith(`${SESSION_TOKEN_PREFIX}`)) return null;
  const rest = token.slice(SESSION_TOKEN_PREFIX.length);
  const separator = rest.lastIndexOf(".");
  if (separator <= 0) return null;
  const payloadPart = rest.slice(0, separator);
  const signature = rest.slice(separator + 1);
  const inputPart = signingInput(payloadPart);
  if (!verifyHmacSha256(secret, inputPart, signature)) return null;
  let claims: SessionClaims;
  try {
    const raw = new TextDecoder().decode(base64UrlToBytes(payloadPart));
    claims = JSON.parse(raw) as SessionClaims;
  } catch {
    return null;
  }
  if (
    !claims ||
    typeof claims.sub !== "string" ||
    typeof claims.tenantId !== "string" ||
    typeof claims.role !== "string" ||
    typeof claims.exp !== "number"
  ) {
    return null;
  }
  if (claims.exp <= Math.floor(now.getTime() / 1000)) return null;
  return claims;
}
