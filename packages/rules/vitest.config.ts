import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const fromRoot = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@verqua/shared": fromRoot("../shared/src/index.ts"),
      "@verqua/platform": fromRoot("../platform/src/index.ts"),
      "@verqua/runtime": fromRoot("../runtime/src/index.ts"),
      "@verqua/adapters": fromRoot("../adapters/src/index.ts"),
      "@verqua/demo-search": fromRoot("../demo-search/src/index.ts"),
    },
  },
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
