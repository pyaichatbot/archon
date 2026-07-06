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
      "@archon/secrets": new URL("./packages/secrets/src/index.ts", import.meta.url).pathname,
      "@archon/workflow": new URL("./packages/workflow/src/index.ts", import.meta.url).pathname,
      "@archon/context": new URL("./packages/context/src/index.ts", import.meta.url).pathname,
      "@archon/memory": new URL("./packages/memory/src/index.ts", import.meta.url).pathname,
      "@archon/telemetry": new URL("./packages/telemetry/src/index.ts", import.meta.url).pathname,
      "@archon/skills": new URL("./packages/skills/src/index.ts", import.meta.url).pathname,
      "@archon/identity": new URL("./packages/identity/src/index.ts", import.meta.url).pathname,
      "@archon/server": new URL("./packages/server/src/index.ts", import.meta.url).pathname,
      "@archon/mcp": new URL("./packages/mcp/src/index.ts", import.meta.url).pathname,
      "@archon/sdk": new URL("./packages/sdk/src/index.ts", import.meta.url).pathname
    }
  }
});
