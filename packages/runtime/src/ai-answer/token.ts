/**
 * Pure-TS ticket encoder/decoder (`aat_<base64url>`) for zero-阻塞 two-phase
 * `/v1/search` -> `/v1/ai-answer/stream`.
 */

import type { AiAnswerTokenPayload } from "./types.js";

const PREFIX = "aat_";
const DEFAULT_TTL_MS = 5 * 60 * 1000;

function toBase64Url(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
}

function fromBase64Url(b64url: string): string {
  const padded = b64url.replaceAll("-", "+").replaceAll("_", "/");
  const padLen = (4 - (padded.length % 4)) % 4;
  const binary = atob(padded + "=".repeat(padLen));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

export function encodeAiAnswerToken(payload: AiAnswerTokenPayload): string {
  return `${PREFIX}${toBase64Url(JSON.stringify(payload))}`;
}

export function decodeAiAnswerToken(
  token: string,
  options: { nowMs?: number; ttlMs?: number } = {},
): AiAnswerTokenPayload | null {
  if (typeof token !== "string" || !token.startsWith(PREFIX)) return null;
  try {
    const json = fromBase64Url(token.slice(PREFIX.length));
    const parsed = JSON.parse(json) as Partial<AiAnswerTokenPayload>;
    if (
      typeof parsed.query !== "string" ||
      typeof parsed.trace_id !== "string" ||
      typeof parsed.profile_slug !== "string" ||
      typeof parsed.issued_at !== "number"
    ) {
      return null;
    }
    const nowMs = options.nowMs ?? Date.now();
    const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    if (nowMs - parsed.issued_at > ttlMs) return null;
    return {
      query: parsed.query,
      trace_id: parsed.trace_id,
      profile_slug: parsed.profile_slug,
      prompt_version: typeof parsed.prompt_version === "string" ? parsed.prompt_version : null,
      experiment_id: typeof parsed.experiment_id === "string" ? parsed.experiment_id : null,
      variant_key: typeof parsed.variant_key === "string" ? parsed.variant_key : null,
      trigger_reason: typeof parsed.trigger_reason === "string" ? parsed.trigger_reason : "token",
      serp_items_compact: Array.isArray(parsed.serp_items_compact)
        ? parsed.serp_items_compact
        : [],
      issued_at: parsed.issued_at,
    };
  } catch {
    return null;
  }
}
