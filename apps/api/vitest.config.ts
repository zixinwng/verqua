import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const fromRoot = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@verqua/shared": fromRoot("../../packages/shared/src/index.ts"),
      "@verqua/runtime": fromRoot("../../packages/runtime/src/index.ts"),
      "@verqua/adapters": fromRoot("../../packages/adapters/src/index.ts"),
      "@verqua/demo-search": fromRoot("../../packages/demo-search/src/index.ts"),
      "@verqua/platform": fromRoot("../../packages/platform/src/index.ts"),
      "@verqua/telemetry": fromRoot("../../packages/telemetry/src/index.ts"),
      "@verqua/eval": fromRoot("../../packages/eval/src/index.ts"),
      "@verqua/cases": fromRoot("../../packages/cases/src/index.ts"),
      "@verqua/rules": fromRoot("../../packages/rules/src/index.ts"),
      "@verqua/experiments": fromRoot("../../packages/experiments/src/index.ts"),
    },
  },
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
