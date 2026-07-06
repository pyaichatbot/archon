# OWASP Agentic-Risk Evidence Crosswalk (AR-01…AR-10)

**Status:** Evidence report, not an attestation. **As-of:** 2026-07-06.
**Owner:** Archon Security Team. **Review cadence:** every 90 days or after any finding from `docs/security/internal-audit-w18.md`.

> **Framework note** (unchanged from `docs/specs/SECURITY.md`): Archon's `AR-01`…`AR-10` are an internal risk taxonomy, cross-walked to the closest published OWASP GenAI Security Project category (OWASP Top 10 for Agentic Applications 2026, OWASP Agentic AI Threats & Mitigations, OWASP Top 10 for LLM Applications 2025). The OWASP names below are paraphrased for traceability; verify wording against the current official OWASP documents before any compliance attestation.

## How to read this document

Every control claim below carries one or more **Evidence** lines in the exact machine-checked form:

```
- Evidence: `packages/<pkg>/tests/<file>.test.ts` — "<substring of the test's title>"
```

`packages/compliance/src/index.ts` (`parseCrosswalkEvidence` / `verifyCrosswalkEvidence`) parses every Evidence line in this file and confirms the referenced file exists and literally contains that test title. `packages/compliance/tests/ar-crosswalk-drift.test.ts` runs that check against this exact document on every CI run — this document cannot silently drift from the test suite without failing `npm test`. Where a control described in `docs/specs/SECURITY.md` has **no** corresponding automated evidence, this document says so explicitly rather than repeating the claim.

---

### AR-01 — Agent Goal / Behavior Hijacking (Prompt Injection)
*OWASP crosswalk: Agent Behavior Hijacking; LLM01:2025 Prompt Injection.*

**Mitigation status:** `PARTIAL` (unchanged from SECURITY.md — OWASP's own position is that no prompt-injection defense is complete).

Implemented and evidenced: approval gates in front of every ring-2 write/integration action, so even a successfully injected instruction cannot mutate state or call an integration without a shown diff and an explicit approval.

- Evidence: `packages/tool-router/tests/tool-registry.test.ts` — "gates file_write per action, shows exact diff, and applies only the approved diff hash"
- Evidence: `packages/tool-router/tests/integration-approval-gate.test.ts` — "a ring-2 integration tool is NOT executed on a bare 'allow' policy decision without going through approval"

**Not yet implemented (gap, tracked for a future week):** the semantic intent classifier and `content.source: EXTERNAL` isolation described conceptually in `docs/specs/SECURITY.md` §2 AR-01 have no corresponding module or test in this codebase today. Treat those two bullets in SECURITY.md as design intent, not a shipped control, until evidence exists here.

### AR-02 — Tool Misuse / Capability Abuse
*OWASP crosswalk: Tool Misuse and Exploitation.*

**Mitigation status:** `FULL`

- Evidence: `packages/tool-router/tests/bash-tool.test.ts` — "denies network commands"
- Evidence: `packages/tool-router/tests/bash-tool.test.ts` — "denies absolute-path targets outside the workspace, e.g. rm -rf /"
- Evidence: `packages/tool-router/tests/tool-registry.test.ts` — "blocks file_read path traversal"
- Evidence: `packages/tool-router/tests/rate-limiter.test.ts` — "denies once a tool exceeds calls-per-minute within a session"

### AR-03 — Identity Abuse / Agent Impersonation
*OWASP crosswalk: Identity and Privilege Abuse.*

**Mitigation status:** `FULL`

- Evidence: `packages/tool-router/tests/agent-identity.test.ts` — "tool_call_completed records both the human actorId and the agent's distinct agentId"
- Evidence: `packages/server/tests/mtls.test.ts` — "rejects a client certificate not signed by the trusted CA"

### AR-04 — Memory Poisoning (Skill Provenance)
*OWASP crosswalk: Memory Poisoning / Agent Memory threats.*

**Mitigation status:** `FULL`

- Evidence: `packages/skills/tests/skill-provenance.test.ts` — "rejects unsigned, tampered, unapproved, revoked, and stale-revocation skills with audit events"
- Evidence: `packages/skills/tests/skill-provenance.test.ts` — "classifies curation risk and gates approve/revoke to curator role with audit"

### AR-05 — Supply Chain Risks (Plugin/Extension Tampering)
*OWASP crosswalk: Supply Chain and Dependency risks; LLM03:2025.*

**Mitigation status:** `FULL` for skills (see AR-04); extension signing shipped this week (W19-3) — see `docs/extensions/README.md` for the extension-specific evidence trail, verified independently by `packages/sdk/tests/extension-registry-signing.test.ts`.

- Evidence: `packages/sdk/tests/extension-registry-signing.test.ts` — "refuses to load an unsigned extension manifest"
- Evidence: `packages/sdk/tests/extension-registry-signing.test.ts` — "refuses to load an extension whose publisher/name is not in the org allowlist"

`npm audit --omit=dev` reported zero known vulnerabilities as of this document's as-of date (see `docs/security/internal-audit-w18.md`).

### AR-06 — Insecure Code Execution
*OWASP crosswalk: Unexpected Code Execution / Insecure Tool Execution.*

**Mitigation status:** `FULL`

- Evidence: `packages/tool-router/tests/bash-tool.test.ts` — "denies background processes"
- Evidence: `packages/tool-router/tests/bash-tool.test.ts` — "enforces a timeout and kills long-running commands"
- Evidence: `packages/tool-router/tests/bash-tool.test.ts` — "enforces an output size limit"

### AR-07 — Cascading Failures / Orchestration Poisoning
*OWASP crosswalk: Cascading Failures; Orchestration and Multi-Agent risks.*

**Mitigation status:** `PARTIAL` (downgraded from SECURITY.md's `FULL` — see gap note below; this is a doc-vs-code drift correction made during the W18-4 internal audit).

- Evidence: `packages/core/tests/kill-switch.test.ts` — "terminates an active session immediately and records compensation results"
- Evidence: `packages/gateway/tests/resilient-gateway.test.ts` — "opens the circuit after consecutive failures and skips the provider without calling it"

**Gap:** the kill switch's `compensate()` callback and the gateway's circuit breaker are both implemented and tested, but there is no general-purpose saga/compensating-transaction orchestrator for arbitrary multi-step tool sequences (e.g. "create branch → write files → run tests → create PR" from SECURITY.md's example is illustrative, not a shipped module). Session-state checkpointing to a durable store is likewise not implemented. Track as future work rather than claiming `FULL`.

### AR-08 — Insecure Agent-to-Agent Communication
*OWASP crosswalk: Insecure Inter-Agent Communication / Multi-Agent risks.*

**Mitigation status:** `N/A — capability not yet built` (downgraded from SECURITY.md's `FULL`; another doc-vs-code drift correction from the W18-4 audit).

This codebase has no subagent-spawning capability yet (no code path creates a child session with inherited-and-restricted policy). The only related, evidenced control is dual user/agent identity attribution, which would be a building block for subagent audit isolation once subagent spawning exists:

- Evidence: `packages/tool-router/tests/agent-identity.test.ts` — "omits agentId entirely when the execution context does not carry one (back-compat)"

**Do not cite AR-08 as `FULL` in customer-facing material** until subagent spawning ships with its own constraint-only-propagation tests.

### AR-09 — Human-Agent Trust Exploitation
*OWASP crosswalk: Human-in-the-Loop / Trust Exploitation.*

**Mitigation status:** `PARTIAL` (unchanged from SECURITY.md).

- Evidence: `packages/tool-router/tests/tool-registry.test.ts` — "fails closed when the approval result diff hash does not match the shown diff"
- Evidence: `packages/approval/tests/approval-gate.test.ts` — "records approver identity, timestamp, diff hash, and latency when approved"

**Not yet implemented:** a configurable approval cooling-off period and sensitive-action fingerprinting (both described in SECURITY.md §2 AR-09) have no corresponding code or test in this repository.

### AR-10 — Rogue Agent Behavior
*OWASP crosswalk: Rogue Agents / Excessive Agency (LLM06:2025).*

**Mitigation status:** `PARTIAL` (downgraded from SECURITY.md's `FULL` — doc-vs-code drift correction from the W18-4 audit).

- Evidence: `packages/tool-router/tests/rate-limiter.test.ts` — "the sliding window allows new calls once older ones age out"
- Evidence: `packages/core/tests/kill-switch.test.ts` — "marks the session terminated even when compensation fails"

**Not yet implemented:** goal-declaration/semantic-drift monitoring, the trust-decay score, and configurable session time limits (all described in SECURITY.md §2 AR-10) have no corresponding code or test today. Rate limiting and the kill switch are the two rogue-agent controls that are actually shipped and evidenced.

---

## Summary table

| AR | OWASP crosswalk | Status here | Status in SECURITY.md | Drift? |
|---|---|---|---|---|
| AR-01 | Agent Behavior Hijacking / LLM01 | PARTIAL | PARTIAL | No |
| AR-02 | Tool Misuse | FULL | FULL | No |
| AR-03 | Identity/Privilege Abuse | FULL | FULL | No |
| AR-04 | Memory Poisoning | FULL | FULL | No |
| AR-05 | Supply Chain / LLM03 | FULL (skills), FULL (extensions, new W19) | FULL | No |
| AR-06 | Insecure Tool Execution | FULL | FULL | No |
| AR-07 | Cascading Failures | **PARTIAL** | FULL | **Yes — corrected here** |
| AR-08 | Insecure Inter-Agent Comms | **N/A (not built)** | FULL | **Yes — corrected here** |
| AR-09 | Trust Exploitation | PARTIAL | PARTIAL | No |
| AR-10 | Rogue Agents / LLM06 | **PARTIAL** | FULL | **Yes — corrected here** |

The three corrected rows are the internal-audit findings referenced in `docs/security/internal-audit-w18.md` §2. None are blocking for `v0.2.0` because none regress existing shipped behavior; they narrow an over-claim in `docs/specs/SECURITY.md` to what the test suite actually proves today. `docs/specs/SECURITY.md` should be updated to match on its next review cycle (tracked, not done as part of this change, to keep this week's diff scoped to the compliance/evidence layer).
