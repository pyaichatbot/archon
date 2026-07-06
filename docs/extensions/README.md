# Archon Extensions (W19-2 / W19-3 / W19-4)

Extensions let a team add tools, session-event hooks, and slash commands to
an Archon session without forking Archon or re-implementing governance.
They are loaded through `@archon/sdk`'s `ArchonHost`, which is also the
embeddable SDK a host application uses to drive Archon sessions under its
own orchestration (the "embed Archon under your own orchestrator" pattern,
W19-1).

If you are writing your first extension, start with
[`tutorial.md`](./tutorial.md) — it walks through a complete, working
example step by step. This document is the reference: what the API
surface is, what the governance guarantees are, and what the built-in
first-party extensions cover.

## 1. The governance guarantee

The single most important fact about the extension system: **an extension
cannot disable, widen, or bypass policy or audit.** This is enforced
structurally, not by convention:

- `ArchonHost.loadExtension()` is the only supported way to load a signed
  extension, and the `ExtensionAPI` it hands the extension's factory
  function has exactly three methods: `registerTool`, `on`, and
  `registerCommand`. There is no method that reaches the underlying tool
  registry's `execute` path directly, no method that touches the policy
  evaluator, and no method that touches the audit emitter.
- A tool an extension registers via `registerTool` is not special — the
  next time a session calls it, it goes through the exact same
  policy-evaluate → audit-emit → (approval-gate, if ring-2 write/integration)
  → execute pipeline as any built-in tool. First-party status is not a
  governance shortcut (see `packages/sdk/tests/first-party-extensions.test.ts`).
- A hook registered via `on("tool_call_requested", handler)` receives an
  `ExtensionHookContext` with exactly one method: `deny(reason)`. There is
  deliberately no `allow()`. A hook can narrow what policy already allowed;
  it can never widen what policy already denied.
- Every tool an extension registers is capped to the ring declared in its
  signed manifest (`minAllowedRing`). Registering a tool more privileged
  (numerically lower ring) than the manifest declares throws immediately,
  before the tool is ever added to the registry.

These properties are enforced by
[`packages/sdk/src/host.ts`](../../packages/sdk/src/host.ts) and tested in
[`packages/sdk/tests/archon-host-governance.test.ts`](../../packages/sdk/tests/archon-host-governance.test.ts).

## 2. Extension API surface

```typescript
export interface ExtensionAPI {
  registerTool(tool: Tool): void;
  on(type: "tool_call_requested", handler: ExtensionHookHandler): void;
  registerCommand(name: string, command: ExtensionCommand): void;
}
```

- **`registerTool(tool)`** — adds a tool (`name`, `description`, `category`,
  `defaultRing`, `execute(params, context)`) to the session's tool registry.
- **`on("tool_call_requested", handler)`** — registers a hook that runs
  before a tool call is dispatched. `event` carries `tool`, `category`,
  `ring`, and `params`; `ctx.deny(reason)` is the only available action.
  Today `tool_call_requested` is the only supported event type. (TECH-SPEC
  §8 sketches a future `phase_transition` event and a richer command
  context with `ctx.runBash`/`ctx.print`/`ctx.runCheck` — those are not
  implemented yet; do not rely on them. `ExtensionCommandContext` today has
  only `sessionId` and `print`.)
- **`registerCommand(name, command)`** — adds a slash command
  (`description`, `execute(args, ctx)`) invoked via
  `ArchonSessionHandle.runCommand(name, args, print)`.

An extension is a single default-exported factory function:

```typescript
import type { ExtensionAPI } from "@archon/sdk";

export default function myExtension(archon: ExtensionAPI): void {
  archon.registerTool({ /* ... */ });
  archon.on("tool_call_requested", (event, ctx) => { /* ... */ });
  archon.registerCommand("my-command", { /* ... */ });
}
```

## 3. Signing and the allowlist (W19-3)

Extensions are ordinary npm packages — you install and resolve them with
your own package manager exactly as you would any other dependency; Archon
does not reimplement a package registry client. What Archon adds is a
verification layer: an `ExtensionManifest` that must be signed over the
*exact function* that will actually run, checked by `ArchonHost` before
that function is ever invoked. This mirrors the skill-provenance pattern in
`@archon/skills` so the two "signed artifact loaded into a governed
runtime" flows in this codebase are reviewed the same way.

```typescript
import { generateExtensionSigningKey, signExtensionManifest } from "@archon/sdk";
import myExtensionFactory from "acme-migration-guard-extension"; // resolved via normal npm/Node module resolution

const key = generateExtensionSigningKey("acme-releases"); // Ed25519 keypair
const manifest = signExtensionManifest(
  { name: "migration-guard", publisher: "acme", version: "1.0.0", minAllowedRing: 3 },
  myExtensionFactory.toString(), // hash the factory's own source, not an independent string
  key
);
```

**Important:** sign over `factory.toString()` — the literal source of the
function you are about to pass to `loadExtension` — not some other string
that merely claims to describe it. `ArchonHost.loadExtension()` re-derives
`options.factory.toString()` itself and checks it against the manifest;
there is no field for supplying a separate "module source" independent of
the factory. This is deliberate: an earlier version of this API accepted
`moduleSource` as an independent parameter, which meant a caller could sign
one (innocuous) string while actually invoking a different `factory` —
nothing tied the two together. Binding the hash to `factory.toString()`
itself closes that gap; see
[`packages/sdk/tests/extension-registry-signing.test.ts`](../../packages/sdk/tests/extension-registry-signing.test.ts)'s
"a manifest signed over one factory's source cannot be used to load a
different factory" test.

`ArchonHost.loadExtension()` verifies, in order:

1. **Unsigned** — no `signature`/`signerId` on the manifest → rejected.
2. **Tampered content** — `factory.toString()`'s hash doesn't match the
   manifest's `contentSha256` → rejected.
3. **Untrusted signer** — `signerId` isn't in the `trustedKeys` you pass in
   → rejected.
4. **Tampered signature** — signature doesn't verify against the trusted
   key → rejected.
5. **Not allowlisted** — `${publisher}/${name}` isn't in `orgAllowlist` →
   rejected.

Only after all five checks pass does `loadExtension` invoke the factory,
against an `ExtensionAPI` scoped to the manifest's `minAllowedRing`. See
[`packages/sdk/src/registry.ts`](../../packages/sdk/src/registry.ts) (the
lower-level `loadVerifiedExtension` primitive, useful for verifying an
arbitrary resolved file's contents before `import()`ing it) and
[`packages/sdk/src/host.ts`](../../packages/sdk/src/host.ts) (`ArchonHost.loadExtension`,
the safe wrapper described above).

There is intentionally no hot-reload of untrusted project-local TypeScript
— every extension must be a signed, allowlisted artifact resolved through
your own package manager (Pi's "reject" lesson, recorded in
`docs/tasks/week-19-20-sdk-extension-marketplace.md` §2 Out of scope).

## 4. First-party extensions (W19-4)

`@archon/sdk` ships 11 first-party extensions, each wrapping an existing,
already-governed `@archon/tool-router` connector — first-party status
carries no governance shortcut; each one loads through the same
signed/allowlisted/ring-capped path as a third-party extension
(`packages/sdk/tests/first-party-extensions.test.ts`):

GitHub, Jira, Slack, GitLab, MS Teams, Mattermost, RocketChat, Discord,
PagerDuty, Datadog, and Confluence.

Import them from `@archon/sdk`:

```typescript
import { createGitHubExtension, FIRST_PARTY_EXTENSIONS } from "@archon/sdk";

const factory = createGitHubExtension({ credentialBroker, /* ... */ });
```

`FIRST_PARTY_EXTENSIONS` is an enumerable descriptor list
(`{ name, minAllowedRing, createFactory }`) useful for bulk-loading all of
them or for documentation/inventory tooling.

## 5. Embedding Archon (W19-1)

A host application drives sessions through `ArchonHost` directly — this is
the same seam extensions load into, so "embed Archon under our own
orchestrator" and "load a governed extension" are the same governance
boundary, not two different ones:

```typescript
import { ArchonHost } from "@archon/sdk";
import { evaluatePolicy, loadPolicyTemplates } from "@archon/policy";

const templates = await loadPolicyTemplates();
const host = new ArchonHost({
  policyEvaluator: { evaluate: (request) => evaluatePolicy(templates.default, request) }
});

const session = host.createSession({
  sessionId: "s1",
  userId: "user-1",
  workdir: process.cwd(),
  auditEmitter
});

const result = await session.callTool("file_read", { path: "README.md" });
```

`ArchonSessionHandle` exposes only `sessionId`, `callTool`, `listTools`,
and `runCommand` — there is no escape hatch to the underlying registry.

## 6. Next step

Follow [`tutorial.md`](./tutorial.md) to write, sign, load, and test your
own extension end to end. The tutorial's sample code is the real,
CI-tested file at
[`examples/extensions/example-extension/src/index.ts`](../../examples/extensions/example-extension/src/index.ts) —
not a separate doc snippet that could drift out of sync with what actually
ships.
