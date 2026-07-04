import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/*/tests/**/*.test.ts"],
    globals: false,
    coverage: {
      provider: "v8",
      reporter: ["text", "json-summary"],
      reportsDirectory: "coverage",
      all: true,
      include: ["packages/*/src/**/*.ts"],
      thresholds: {
        lines: 92,
        functions: 92,
        statements: 92
      }
    }
  },
  resolve: {
    alias: {
      "@archon/core": new URL("./packages/core/src/index.ts", import.meta.url).pathname,
      "@archon/approval": new URL("./packages/approval/src/index.ts", import.meta.url).pathname,
      "@archon/audit": new URL("./packages/audit/src/index.ts", import.meta.url).pathname,
      "@archon/policy": new URL("./packages/policy/src/index.ts", import.meta.url).pathname,
      "@archon/tool-router": new URL("./packages/tool-router/src/index.ts", import.meta.url).pathname,
      "@archon/gateway": new URL("./packages/gateway/src/index.ts", import.meta.url).pathname,
      "@archon/secrets": new URL("./packages/secrets/src/index.ts", import.meta.url).pathname
    }
  }
});
