/**
 * Dot-path helpers shared by the declarative adapters. Paths accept an optional
 * JSONPath-style `$.` prefix, dotted keys and numeric segments (`a.b[0].c`).
 */

const PATH_PATTERN = /^(?:\$\.)?[A-Za-z_][A-Za-z0-9_]*(?:\.(?:[A-Za-z0-9_]+)|\[\d+\])*$/u;

export function isValidPath(path: unknown): path is string {
  return typeof path === "string" && PATH_PATTERN.test(path.trim());
}

function segments(path: string): string[] {
  const raw = path.trim().replace(/^\$\./u, "");
  return raw
    .replace(/\[(\d+)\]/gu, ".$1")
    .split(".")
    .filter((segment) => segment.length > 0);
}

export function resolvePath(source: unknown, path: string): unknown {
  let current: unknown = source;
  for (const segment of segments(path)) {
    if (current === null || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[segment];
    if (current === undefined) return undefined;
  }
  return current;
}

/** Writes `value` at `path`, creating intermediate objects for nested targets. */
export function writePath(target: Record<string, unknown>, path: string, value: unknown): void {
  const parts = segments(path);
  if (parts.length === 0) return;
  let current = target;
  for (const part of parts.slice(0, -1)) {
    const next = current[part];
    if (next === null || typeof next !== "object" || Array.isArray(next)) {
      current[part] = {};
    }
    current = current[part] as Record<string, unknown>;
  }
  current[parts[parts.length - 1] as string] = value;
}
