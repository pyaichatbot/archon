# Internal Security Audit — Week 18 (v0.2.0)

**Scope:** critical path (policy engine → tool router dispatch → approval → audit), sandbox (`bash` tool), audit integrity (hash chain / signing), secrets (broker + scoped credentials).
**Method:** static source review of the in-scope packages, `npm audit` against the full dependency tree, a targeted grep sweep for known-dangerous patterns, and a cross-check of every mitigation-status claim in `docs/specs/SECURITY.md` against the automated test suite (feeding `docs/compliance/owasp-ar-crosswalk.md`).
**As-of date:** 2026-07-06. **Auditor:** engineering self-audit (internal; external third-party audit is Phase 3 per week-18 out-of-scope).

This is a **self-audit**, not an independent third-party assessment. It should be weighted accordingly by anyone evaluating Archon for procurement — see `docs/compliance/eu-ai-act-readiness-guide.md` §6.

## 1. Dependency and supply-chain checks

- `npm audit --omit=dev` against the full workspace: **0 vulnerabilities** (info/low/moderate/high/critical all zero) as of this date.
- `package-lock.json` is committed and covers the full transitive dependency graph (the "npm shrinkwrap with pinned transitive dependencies" control from `docs/specs/SECURITY.md` AR-05).
- `npm outdated` shows `@noble/ed25519` at `2.3.0` with `3.x` available upstream. Not a vulnerability (no advisory), but tracked as a freshness item — do not treat "no known CVE" as "nothing to do."

## 2. Findings

### Finding 1 — Documentation overstated three AR mitigation statuses relative to shipped code (Low severity; **fixed this cycle**)

`docs/specs/SECURITY.md` labels AR-07 (cascading failures), AR-08 (agent-to-agent communication), and AR-10 (rogue agent behavior) as `FULL`. Grepping the test suite for the specific controls SECURITY.md describes (saga/compensation orchestration for arbitrary multi-step tool sequences, subagent constraint-only policy propagation, trust-decay scoring, session time limits) found no matching implementation:

- AR-07: only the kill-switch's `compensate()` callback (`packages/core/tests/kill-switch.test.ts`) and the gateway circuit breaker (`packages/gateway/tests/resilient-gateway.test.ts`) are implemented; there is no general saga orchestrator.
- AR-08: no subagent-spawning code path exists in this repository at all (grepped for `spawnSubagent`/`spawnAgent`/`subAgent` across every package's `src/`; zero matches). The only shipped, related control is dual user/agent identity attribution (`packages/tool-router/tests/agent-identity.test.ts`), which is orthogonal to the "constraint-only propagation" claim.
- AR-10: rate limiting (`packages/tool-router/tests/rate-limiter.test.ts`) and the kill switch are shipped; goal-drift semantic monitoring, trust-decay scoring, and configurable session time limits are not.

**Disposition:** this is a documentation-accuracy issue, not a code vulnerability — nothing shipped is less safe than believed, but a customer reading `SECURITY.md` in isolation would over-estimate what's covered, which is itself a compliance risk (see `docs/compliance/eu-ai-act-readiness-guide.md` §6, second bullet). **Fixed** by `docs/compliance/owasp-ar-crosswalk.md`, which is the new evidence-linked source of truth and is itself protected against future drift by `packages/compliance/tests/ar-crosswalk-drift.test.ts` (fails CI if a future doc edit re-introduces an unevidenced claim). `docs/specs/SECURITY.md` itself is left as-is for this cycle to keep the diff scoped to the compliance/evidence layer; updating it to point at the crosswalk is tracked as follow-up, not done here.

### Finding 2 — `bash` tool's network/background guards are pattern-based, not a full shell parser (informational; accepted residual risk, unchanged)

`guardBashCommand` (`packages/tool-router/src/index.ts`) blocks known network binaries by name (`curl`, `wget`, `nc`, …) and background-execution keywords via regex/tokenization. This is effective against the direct invocations exercised by `packages/tool-router/tests/bash-tool.test.ts` (`"denies network commands"`, `"denies background processes"`), but a sufficiently indirect invocation (e.g. invoking a network binary through an intermediate shell built-in or a renamed/symlinked binary within the workspace) is a theoretically possible bypass of the heuristic. This is a known, accepted limitation of any static command-pattern guard rather than a regression — `docs/specs/SECURITY.md` already recommends containerization (`docs/sandbox.md`) as the defense-in-depth layer for production, which is the correct mitigation for this residual risk. No code change made; recorded here so it isn't silently forgotten.

### Finding 3 — Confirmed control: semantic-memory table names are hash-derived, not raw-interpolated (positive finding, no action needed)

`packages/memory/src/index.ts`'s `semanticVectorTable()` builds SQL table identifiers from a SHA-256 hash of `namespace:model:dimensions` rather than interpolating the namespace string directly, even though the resulting identifier is spliced into `db.exec()`/`db.prepare()` template strings. This closes a SQL-identifier-injection surface that would otherwise exist wherever a namespace-derived string reaches raw SQL. Verified by reading the implementation; no test gap found (dimension validation is covered by `packages/memory/tests/memory-system.test.ts`'s mixed-dimension-rejection cases).

### Finding 4 — Secret values confirmed never logged or returned to callers (positive finding, no action needed)

`InjectedSecret`/`MintedCredential` (`packages/secrets/src/index.ts`, `packages/secrets/src/scopedCredentialBroker.ts`) deliberately carry only the env-var name and TTL/expiry — never the resolved value — and the `bash` tool injects secrets directly into the child process environment (`packages/tool-router/src/index.ts`, `resolveSecretEnv`) without writing them to any audit payload. Grep for `console.log`/`console.error` calls referencing secret/token/password/apiKey variables across all package sources returned zero matches.

### Finding 5 — No committed secrets or private keys found

Grep for PEM key headers (`BEGIN ... PRIVATE KEY`) across the repository matches only the DLP detector's own pattern strings and its test fixtures (`packages/tool-router/src/dlp.ts`, `packages/tool-router/tests/dlp.test.ts`), which are intentionally fake tokens used to exercise the secret-scanning regexes, not real credentials. `.gitignore` excludes `.archon/` (local SQLite audit DB and skill-governance state), `packages/*/dist/`, `node_modules/`, `coverage/`, and `*.tsbuildinfo`.

## 3. Items requiring a domain reviewer (not an engineering finding, but blocking for the exit checklist)

- `packages/policy/templates/healthcare.yaml` and `government.yaml` (new this week, W18-3) are engineering-authored starting points, not reviewed by a HIPAA/FedRAMP domain expert. See `docs/compliance/eu-ai-act-readiness-guide.md` §6 and §7 for the open sign-off tracker.

## 4. Exit disposition

No critical or high-severity findings from this audit cycle. Finding 1 (documentation drift) is fixed by this week's compliance-doc work. Finding 2 is an accepted, previously-known residual risk with an existing documented mitigation path (containerization). Findings 3–5 confirm existing controls rather than surface gaps. The domain-reviewer items in §3 are tracked open items, consistent with the week-18 risk register's explicit acknowledgment that template correctness without a domain reviewer is a known unknown — they do not block `v0.2.0` because the templates are labeled as unreviewed starting points, not as certified compliance postures, everywhere they are referenced.
