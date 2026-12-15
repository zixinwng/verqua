import type { CompiledGlobalBlocklistEnvelope } from "@verqua/shared";
import type { BlocklistDimension } from "../db/schema.shared.js";

export interface BlocklistEntrySnapshot {
  id: string;
  dimension: BlocklistDimension;
  value: string;
  match_mode: "exact" | "contains";
  reason: string;
  created_by: string;
  created_at: string;
}

export function compileBlocklistEnvelope(input: {
  blocklist_version: string;
  compiled_at: string;
  entries: BlocklistEntrySnapshot[];
}): CompiledGlobalBlocklistEnvelope {
  const sorted = [...input.entries].sort(
    (left, right) =>
      left.dimension.localeCompare(right.dimension) ||
      left.value.localeCompare(right.value),
  );
  return {
    schema_version: "2.0",
    blocklist_version: input.blocklist_version,
    compiled_at: input.compiled_at,
    blocked_queries: sorted
      .filter((entry) => entry.dimension === "blocked_query")
      .map((entry) => ({
        entry_id: entry.id,
        mode: entry.match_mode,
        pattern: entry.value,
      })),
    blocked_items: sorted
      .filter((entry) => entry.dimension === "blocked_item")
      .map((entry) => entry.value),
    blocked_categories: sorted
      .filter((entry) => entry.dimension === "blocked_category")
      .map((entry) => entry.value),
    blocked_shops: sorted
      .filter((entry) => entry.dimension === "blocked_shop")
      .map((entry) => entry.value),
  };
}

export const compileGlobalBlocklistEnvelope = compileBlocklistEnvelope;

export function emptyBlocklistEnvelope(compiledAt: string): CompiledGlobalBlocklistEnvelope {
  return compileBlocklistEnvelope({
    blocklist_version: "gb-v0",
    compiled_at: compiledAt,
    entries: [],
  });
}
