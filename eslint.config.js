import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        project: "./tsconfig.eslint.json",
        tsconfigRootDir: import.meta.dirname
      }
    },
    rules: {
      "@typescript-eslint/no-explicit-any": "error"
    }
  },
  {
    // `stdio-fixture-server.mjs` (W14-2) is a deliberately plain, non-TS
    // runtime script — it is spawned directly by Node as a real MCP server
    // subprocess in packages/mcp's tests, not compiled/type-checked source,
    // so it is excluded the same way `*.config.*` already is.
    ignores: ["**/dist/**", "coverage/**", "node_modules/**", "*.config.*", "eslint.config.js", "**/tests/fixtures/**/*.mjs"]
  }
);
