import { sha256Hex } from "@verqua/shared";

export { queryHash, normalizeQuery } from "@verqua/shared";

function canonicalize(fields: string[], product: Record<string, unknown>): string {
  return fields
    .map((field) => {
      const value = product[field];
      return `${field}=${value === null || value === undefined ? "" : String(value)}`;
    })
    .join("\n");
}

/** SHA-256 fingerprint of a product over the configured fields, in field order. */
export function productFingerprint(
  fields: string[],
  product: Record<string, unknown>,
): string {
  return sha256Hex(canonicalize(fields, product));
}
