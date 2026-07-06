# Example extension: migration guard

A minimal, governed Archon extension used by
[`docs/extensions/tutorial.md`](../../../docs/extensions/tutorial.md) as its
worked example. It exercises all three `ExtensionAPI` methods:

- `registerTool` — a read-only `migration_guard_status` tool (ring 3).
- `on("tool_call_requested")` — denies `file_write` calls under a
  `migrations/` path that lack a `-- archon:migration` marker comment.
- `registerCommand` — a `migration-guard-help` slash command.

`src/index.ts` is not a standalone npm package with its own build step —
it's imported directly, by relative path, from
[`packages/sdk/tests/example-extension.test.ts`](../../../packages/sdk/tests/example-extension.test.ts),
which is what proves the tutorial's sample code actually works. Run it with:

```bash
NODE_OPTIONS=--disable-warning=ExperimentalWarning npx vitest run packages/sdk/tests/example-extension.test.ts
```

See the tutorial for the full walkthrough: writing the factory, generating
an Ed25519 signing key, signing the manifest, loading it through
`ArchonHost`, and testing it.
