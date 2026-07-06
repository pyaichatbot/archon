# Tutorial: write, sign, and load a governed Archon extension

This tutorial builds one complete extension — a **migration guard** that
blocks file writes under a `migrations/` path unless the content includes a
marker comment — using nothing but `@archon/sdk`. By the end you'll have
registered a tool, a hook, and a slash command, signed the extension, and
loaded it through `ArchonHost`.

Everything below matches a real file in this repository:
[`examples/extensions/example-extension/src/index.ts`](../../examples/extensions/example-extension/src/index.ts),
verified end to end by
[`packages/sdk/tests/example-extension.test.ts`](../../packages/sdk/tests/example-extension.test.ts).
If you get stuck, diff your extension against that file.

## Prerequisites

- Node.js 22+.
- `@archon/sdk` installed (this repo builds it from `packages/sdk`; once
  published, `npm install @archon/sdk`).

## Step 1 — Write the extension factory

An extension is a single function that receives an `ExtensionAPI` and
registers whatever it needs. Create `src/index.ts`:

```typescript
import type { ExtensionAPI } from "@archon/sdk";

export default function migrationGuardExtension(archon: ExtensionAPI): void {
  // 1. registerTool: a read-only reporting tool, ring 3 (least privileged).
  archon.registerTool({
    name: "migration_guard_status",
    description: "Reports whether the migration guard hook is active.",
    category: "read",
    defaultRing: 3,
    execute: () => Promise.resolve({ content: { active: true } })
  });

  // 2. on("tool_call_requested"): deny file writes to migrations/ paths
  //    that lack a required marker comment.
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

  // 3. registerCommand: a slash command a host can surface to users.
  archon.registerCommand("migration-guard-help", {
    description: "Explain what the migration guard extension checks for.",
    execute: (_args, ctx) => {
      ctx.print("migration-guard blocks writes to paths containing 'migrations' that lack a '-- archon:migration' marker comment.");
    }
  });
}
```

Three things to notice, because they are the governance model, not just
this example's style:

- **The hook can only `ctx.deny(...)`.** There's no `allow()` on
  `ExtensionHookContext`. If policy already denied a call, nothing your
  hook does can un-deny it — it can only add *more* restriction.
- **The tool is registered at ring 3** (least privileged; read-only). Rings
  run 0 (kernel, most privileged) to 3 (app, least privileged) — see
  TECH-SPEC §2.2. Declare the least-privileged ring your tool actually
  needs; the manifest's `minAllowedRing` (next step) enforces this as a
  floor.
- **The extension never performs the write itself.** It only inspects
  `event.params` and decides whether to block. The actual `file_write`
  tool call — if allowed — goes through Archon's normal
  policy/audit/approval pipeline exactly as it would without this
  extension installed.

## Step 2 — Generate a signing key and sign the manifest

Extensions must be signed (Ed25519) and allowlisted before
`ArchonHost.loadExtension` will run them — this mirrors the skill
provenance checks in `@archon/skills`.

**Sign over the factory function itself, not a separate file read.** The
manifest's content hash must be computed from `migrationGuardExtension
.toString()` — the literal source of the function you're about to load —
not from an independently-read file or string. If you sign one thing but
load another, `ArchonHost.loadExtension` has nothing to catch it with;
binding the hash directly to the function that will actually run is what
makes "unsigned/tampered extension refuses to load" a real guarantee
rather than a check on an unrelated string.

```typescript
import { generateExtensionSigningKey, signExtensionManifest } from "@archon/sdk";
import migrationGuardExtension from "./src/index.js";

// In a real release pipeline this key is generated once and its private
// key kept in a secrets manager; only the public key is distributed to
// hosts via `trustedKeys`.
const key = generateExtensionSigningKey("acme-releases");

const manifest = signExtensionManifest(
  {
    name: "migration-guard",
    publisher: "acme",
    version: "1.0.0",
    // Every tool this extension registers must declare
    // defaultRing >= minAllowedRing. We only need ring 3 (read-only), so
    // declare that — not a broader ring "to be safe".
    minAllowedRing: 3
  },
  migrationGuardExtension.toString(),
  key
);
```

## Step 3 — Load it through `ArchonHost`

```typescript
import { ArchonHost } from "@archon/sdk";

const host = new ArchonHost({
  policyEvaluator: { evaluate: (request) => /* wire in @archon/policy's evaluatePolicy here */ }
});

await host.loadExtension({
  manifest,
  trustedKeys: [key.publicKey],
  orgAllowlist: ["acme/migration-guard"], // `${publisher}/${name}`
  factory: migrationGuardExtension
});
```

`loadExtension` re-derives `factory.toString()` itself (there is no
separate "module source" field to pass) and verifies signature, content
hash, signer trust, and allowlist membership — in that order — before ever
calling `migrationGuardExtension`. Any failure rejects with a specific
error (`"Extension rejected: unsigned extension manifest."`,
`"... tampered content ..."`, `"... untrusted signer ..."`,
`"... tampered signature ..."`, `"... is not in the org allowlist."`) so you
can tell which check failed.

## Step 4 — Use it from a session

```typescript
const session = host.createSession({
  sessionId: "s1",
  userId: "user-1",
  workdir: process.cwd(),
  auditEmitter
});

session.listTools();
// includes { name: "migration_guard_status", category: "read", ring: 3 }

await session.callTool("migration_guard_status", {});
// { ok: true, value: { content: { active: true } } }

await session.callTool("file_write", { path: "db/migrations/0001_init.sql", content: "CREATE TABLE t (id int);" });
// { ok: false, error: ToolRouterError("EXTENSION_HOOK_DENIED", "Migration files must include ...") }

await session.runCommand("migration-guard-help", [], (text) => console.log(text));
// prints: "migration-guard blocks writes to paths containing 'migrations' ..."
```

## Step 5 — Test it

Write a Vitest test against the factory directly — no network, no real
file system, no live Archon deployment needed:

```typescript
import { ArchonHost, generateExtensionSigningKey, signExtensionManifest } from "@archon/sdk";
import { describe, expect, test } from "vitest";
import migrationGuardExtension from "../src/index.js";

test("denies a migrations write without the marker comment", async () => {
  const key = generateExtensionSigningKey("acme-releases");
  const manifest = signExtensionManifest(
    { name: "migration-guard", publisher: "acme", version: "1.0.0", minAllowedRing: 3 },
    migrationGuardExtension.toString(),
    key
  );
  const host = new ArchonHost({ policyEvaluator: { evaluate: () => ({ id: "pd", decision: "allow", matchedRuleId: undefined, reason: "allow", severity: "info", latencyMicros: 1 }) } });
  await host.loadExtension({
    manifest,
    trustedKeys: [key.publicKey],
    orgAllowlist: ["acme/migration-guard"],
    factory: migrationGuardExtension
  });
  const session = host.createSession({ sessionId: "s1", userId: "u1", workdir: "/tmp", auditEmitter: { emit: () => Promise.resolve() } });

  const result = await session.callTool("file_write", { path: "db/migrations/0001_init.sql", content: "no marker" });

  expect(result.ok).toBe(false);
});
```

For the full test suite covering all three `ExtensionAPI` methods (tool
registration, hook denial and non-denial, and the slash command), see
[`packages/sdk/tests/example-extension.test.ts`](../../packages/sdk/tests/example-extension.test.ts).

## Before you ship

- **Sign over `factory.toString()`, always — never a separately-supplied
  string.** `loadExtension` re-derives the hash from the exact `factory`
  function you pass it; there is no field for supplying a different
  "module source." If your signing step and your loading step ever
  reference different code, that's a bug in your release pipeline, not a
  supported configuration.
- **Declare the least-privileged `minAllowedRing` your extension actually
  needs.** Don't default to ring 0/1 "to be safe" — a signed extension
  with over-broad tools is still dangerous; the ring cap is your main
  blast-radius control.
- **Don't write anything sensitive to `event.params` in a hook** — hooks
  run synchronously in registration order before dispatch and are meant
  for validation/denial, not for side effects.
- **Don't assume `ctx.deny()` sets a global flag** — the current
  dispatcher stops calling further hooks once one denies, but always
  return promptly after calling `deny`; don't rely on later code in the
  same handler still mattering.
- **Only `tool_call_requested` is a supported hook event today.** If your
  design needs something like a phase-transition hook, check
  `packages/sdk/src/host.ts`'s `ArchonSessionEvent` union first — don't
  build against TECH-SPEC §8's aspirational examples without confirming
  they're implemented.
- **Get your extension allowlisted.** `orgAllowlist` is the host's list,
  not yours — coordinate with whoever operates the `ArchonHost` your
  extension will run under.
