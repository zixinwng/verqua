/**
 * Canonical inline separator used across console labels.
 * Centralized to prevent encoding/mojibake regressions in templates.
 */
export const SEPARATOR = " · ";

export function joinWithSeparator(
  parts: Array<string | number | null | undefined>,
): string {
  return parts
    .filter(
      (part): part is string | number =>
        part !== null && part !== undefined && String(part).trim() !== "",
    )
    .map((part) => String(part))
    .join(SEPARATOR);
}
