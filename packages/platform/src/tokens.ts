import { sha256Hex } from "@verqua/shared";
import { randomToken } from "./ids.js";

export const API_TOKEN_PREFIX = "vqt";

export interface GeneratedApiToken {
  token: string;
  tokenHash: string;
  tokenPrefix: string;
}

export function hashApiToken(token: string): string {
  return sha256Hex(token);
}

export function generateApiToken(): GeneratedApiToken {
  const token = randomToken(API_TOKEN_PREFIX);
  return {
    token,
    tokenHash: hashApiToken(token),
    tokenPrefix: token.slice(0, 12),
  };
}

export function parseTokenScopes(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((value): value is string => typeof value === "string");
  } catch {
    return [];
  }
}
