# Weeks 19–20 — SDK + Extension Marketplace (Phase 3)

**Depends on:** Phase 2
**Primary packages:** `@archon/sdk`, `@archon/tool-router`
**Deliverable:** Embeddable TS SDK, extension API (hooks/tools/slash commands), signed npm-based extension registry, 10+ first-party extensions, developer docs.

## 1. Tasks & Acceptance Criteria

| ID | Task | Acceptance criteria |
|---|---|---|
| W19-1 | `@archon/sdk`: embed Archon under a host orchestrator (LangGraph-above-core pattern) | A host app drives sessions via SDK; governance is non-bypassable through the SDK. |
| W19-2 | Extension API: `registerTool`, `on(event)`, `registerCommand` (TECH-SPEC §8) | Extensions add tools/hooks/commands but cannot disable policy/audit (Research: Pi "reject" — no hot-reload untrusted TS). |
| W19-3 | Ed25519-signed, allowlisted extension registry (npm-based) | Unsigned/tampered extension refuses to load; org allowlist enforced. |
| W19-4 | 10+ first-party extensions (GitHub, Jira, Slack, PagerDuty, Datadog, Confluence, …) | Each passes registry+policy+ring; documented. |
| W19-5 | Extension developer docs + tutorial | External dev ships a governed extension following docs alone. |

## 2. Out of scope
- Paid/marketplace monetization mechanics (commercial, later).
- Arbitrary hot-reload of untrusted project-local TS (explicitly rejected — Pi lesson).
- Third-party CLI providers as executors (P2 gated wrapping).

## 3. Risk register
### 3.1 Known knowns
- Teams want to embed the agent turn under their own orchestration (Pi pattern) — SDK must make that easy *and* keep governance non-bypassable (ADR-001).
- Extensions are a supply-chain surface (AR-05) — signing + allowlist mandatory.

### 3.2 Known unknowns
- Extension capability boundaries (what an extension may/may not touch) without crippling usefulness.
- Registry trust model (who signs community extensions) at scale.
- SDK API stability commitments (semver) this early.

### 3.3 Unknown knowns (surface now)
- We assume the SDK preserves governance; a poorly-designed SDK seam can let a host bypass the gate — the gate must live below the SDK boundary, not beside it.
- We assume signed = safe; a signed extension with over-broad tools is still dangerous — enforce least-privilege ring per extension.
- We assume docs make devs safe; most will copy examples — examples must model secure patterns, not shortcuts.

### 3.4 Unknown unknowns (probes)
- **Probe:** try to bypass policy *through* the SDK (the highest-value attack once embedding exists).
- **Probe:** publish a hostile extension to a test registry and confirm signing/allowlist/ring contain it.
- **Probe:** external dev usability test of the extension tutorial to expose insecure-default footguns.

## 4. Exit checklist
- [ ] No policy/audit bypass via SDK or extensions (test + review).
- [ ] Unsigned/over-broad extensions contained.
- [ ] 10+ extensions shipped; external dev succeeds from docs.
