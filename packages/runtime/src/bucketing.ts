import { sha256Hex } from "@verqua/shared";
import type { AssignmentUnit, UserContext } from "./types.js";

/**
 * Cross-runtime bucket assignment:
 * `sha256(unit_id + ":" + layer_id + ":" + salt) mod 10000`.
 */
export function bucketFor(unitId: string, layerId: string, salt: string): number {
  const digest = sha256Hex(`${unitId}:${layerId}:${salt}`);
  let remainder = 0;
  for (let index = 0; index < digest.length; index += 2) {
    remainder = (remainder * 256 + Number.parseInt(digest.slice(index, index + 2), 16)) % 10000;
  }
  return remainder;
}

export interface UnitResolutionInput {
  assignmentUnit: AssignmentUnit;
  queryHash: string;
  traceId: string;
  userContext?: UserContext;
}

/**
 * Resolves the bucketing unit id. Contract order for missing identity:
 * `user_id` → `session_id` → normalized `query_hash` → `trace_id`.
 * Query experiments always use `query_hash`; request experiments use `trace_id`.
 */
export function resolveUnitId(input: UnitResolutionInput): string {
  const { assignmentUnit, queryHash, traceId, userContext } = input;
  const userId = userContext?.user_id;
  const sessionId = userContext?.session_id;

  switch (assignmentUnit) {
    case "query":
      return queryHash;
    case "request":
      return traceId || sessionId || userId || queryHash;
    case "session":
      return sessionId || userId || queryHash || traceId;
    case "user":
    default:
      return userId || userContext?.user_id_hash || sessionId || queryHash || traceId;
  }
}
