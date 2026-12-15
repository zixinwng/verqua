import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const fromRoot = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@verqua/demo-search/server": fromRoot("../demo-search/src/server.ts"),
      "@verqua/demo-search": fromRoot("../demo-search/src/index.ts"),
      "@verqua/runtime": fromRoot("../runtime/src/index.ts"),
      "@verqua/shared": fromRoot("../shared/src/index.ts"),
    },
  },
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
  },
});
