import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const fromRoot = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@verqua/demo-search/server": fromRoot("../../packages/demo-search/src/server.ts"),
      "@verqua/demo-search": fromRoot("../../packages/demo-search/src/index.ts"),
      "@verqua/adapters": fromRoot("../../packages/adapters/src/index.ts"),
      "@verqua/runtime": fromRoot("../../packages/runtime/src/index.ts"),
      "@verqua/shared": fromRoot("../../packages/shared/src/index.ts"),
    },
  },
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
  },
});
