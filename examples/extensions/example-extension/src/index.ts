import type { ExtensionAPI } from "@archon/sdk";

/**
 * Example governed extension for the W19-5 developer tutorial
 * (`docs/extensions/tutorial.md`): a "migration guard" that mirrors the
 * TECH-SPEC §8 sample almost verbatim, plus a read-only status tool and a
 * slash command, so it exercises all three `ExtensionAPI` methods —
 * `registerTool`, `on`, and `registerCommand` — in one small file.
 *
 * This file is imported directly (by relative path) from
 * `packages/sdk/tests/example-extension.test.ts`. It is not a standalone
 * npm package with its own build step: the tutorial's code sample and the
 * code that ships in this repo are the same file, so they cannot drift
 * apart the way a copy-pasted doc snippet could.
 *
 * Governance notes for anyone copying this pattern:
 * - The hook can only call `ctx.deny(...)`. There is no `allow()` — a hook
 *   can narrow what policy already allowed, never widen what it denied.
 * - `registerTool`'s ring is capped by the extension manifest's
 *   `minAllowedRing` at load time (see the tutorial); registering a tool at
 *   a lower (more privileged) ring than declared throws immediately.
 * - This extension only reads `event.params`; it never mints credentials,
 *   calls out to the network, or writes files itself — the actual
 *   read/write/network work stays in already-governed tools.
 */
export default function migrationGuardExtension(archon: ExtensionAPI): void {
  // 1. registerTool: a read-only reporting tool, ring 3 (least privileged).
  archon.registerTool({
    name: "migration_guard_status",
    description: "Reports whether the migration guard hook is active.",
    category: "read",
    defaultRing: 3,
    execute: () => Promise.resolve({ content: { active: true } })
  });

  // 2. on("tool_call_requested"): deny file writes to migrations/ paths that
  //    lack a required marker comment (TECH-SPEC §8's own example).
  archon.on("tool_call_requested", (event, ctx) => {
    if (event.tool !== "file_write") {
      return;
    }
    const path = typeof event.params.path === "string" ? event.params.path : "";
    const content = typeof event.params.content === "string" ? event.params.content : "";
    if (path.includes("migrations") && !content.includes("-- archon:migration")) {
      ctx.deny("Migration files must include the '-- archon:migration' marker comment.");
    }
  });

  // 3. registerCommand: a slash command a host can surface via
  //    `ArchonSessionHandle.runCommand`.
  archon.registerCommand("migration-guard-help", {
    description: "Explain what the migration guard extension checks for.",
    execute: (_args, ctx) => {
      ctx.print("migration-guard blocks writes to paths containing 'migrations' that lack a '-- archon:migration' marker comment.");
    }
  });
}
