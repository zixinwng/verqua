/// <reference types="vitest/config" />
import vue from "@vitejs/plugin-vue";
import { defineConfig, type Plugin } from "vite";

const apiTarget = process.env.VERQUA_API_URL ?? "http://127.0.0.1:8790";

function eagerRoutesInTestPlugin(): Plugin {
  return {
    name: "verqua-eager-routes-in-test",
    apply: (_config, env) => env.mode === "test",
    transform(code, id) {
      if (!id.endsWith("/src/router.ts")) return null;
      const imports: string[] = [];
      let idx = 0;
      const transformed = code.replace(
        /component:\s*\(\)\s*=>\s*import\((["']\.\/pages\/[^"']+["'])\)/gu,
        (_match, specifier: string) => {
          const name = `__TestRouteComp${idx++}`;
          imports.push(`import ${name} from ${specifier};`);
          return `component: ${name}`;
        },
      );
      if (imports.length === 0) return null;
      return { code: `${imports.join("\n")}\n${transformed}`, map: null };
    },
  };
}

export default defineConfig({
  plugins: [
    eagerRoutesInTestPlugin(),
    vue({
      template: {
        compilerOptions: {
          isCustomElement: (tag) => tag === "search",
        },
      },
    }),
  ],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes("node_modules")) return;
          if (id.includes("element-plus") || id.includes("@element-plus")) {
            return "vendor-element-plus";
          }
          if (
            id.includes("/vue/") ||
            id.includes("vue-router") ||
            id.includes("pinia") ||
            id.includes("vue-i18n") ||
            id.includes("@vue/") ||
            id.includes("@intlify/")
          ) {
            return "vendor-vue";
          }
          if (id.includes("@ai-sdk") || id.includes("/ai/")) {
            return "vendor-ai";
          }
          if (id.includes("marked") || id.includes("dompurify")) {
            return "vendor-markdown";
          }
        },
      },
    },
  },
  server: {
    proxy: {
      "/api": apiTarget,
      "/v1": apiTarget,
    },
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
    pool: "forks",
    testTimeout: 20_000,
    hookTimeout: 30_000,
  },
});
