import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(packageRoot, "../..");

function readRepoFile(path: string): string {
  return readFileSync(resolve(repoRoot, path), "utf8");
}

const exampleEnv = {
  GATEWAY_INTERNAL_TOKEN: "example-internal-token",
  RULEPILOT_BASE_URL: "https://rulepilot.example.com",
  RULEPILOT_DELIVERY_TOKEN: "example-rulepilot-token",
  TRAFFICLAB_BASE_URL: "https://trafficlab.example.com",
  TRAFFICLAB_TOKEN: "example-trafficlab-token",
  CASELOOP_BASE_URL: "https://caseloop.example.com",
  CASELOOP_INGEST_TOKEN: "example-caseloop-token",
};

describe("deployment assets", () => {
  it("ships a multi-stage Node 22 Dockerfile that runs the gateway CLI", () => {
    const dockerfile = readRepoFile("Dockerfile");
    expect(dockerfile).toMatch(/FROM\s+node:22/u);
    expect(dockerfile).toMatch(/AS\s+build/u);
    expect(dockerfile).toContain("pnpm install");
    expect(dockerfile).toContain("pnpm build");
    expect(dockerfile).toContain("apps/gateway/dist/cli.js");
    expect(dockerfile).toMatch(/^CMD\s+/mu);
  });

  it.each([
    ["examples/ruleset-only.yaml", "rulepilot"],
    ["examples/trafficlab-only.yaml", "trafficlab"],
    ["examples/full-stack.yaml", "caseloop"],
  ])("validates the shipped example %s", (path, expectedBlock) => {
    const loaded = loadConfig({ yaml: readRepoFile(path), env: exampleEnv });
    expect(loaded.config.server.internalToken).toBe("example-internal-token");
    expect(loaded.config[expectedBlock as "rulepilot" | "trafficlab" | "caseloop"]).toBeDefined();
  });

  it("documents the executable deployment commands in the gateway README", () => {
    const readme = readRepoFile("apps/gateway/README.md");
    expect(readme).toContain("node apps/gateway/dist/cli.js");
    expect(readme).toContain("GATEWAY_CONFIG=");
    expect(readme).toContain("docker build");
    expect(readme).toContain("POST /v1/search");
    expect(readme).toContain("/internal/cache/invalidate");
  });

  it("exposes the end-to-end smoke command from the workspace root", () => {
    const rootPackage = JSON.parse(readRepoFile("package.json")) as {
      scripts: Record<string, string>;
    };
    expect(rootPackage.scripts["test:e2e"]).toBeDefined();
    expect(rootPackage.scripts["test:e2e"]).toContain("e2e-smoke");
  });
});
