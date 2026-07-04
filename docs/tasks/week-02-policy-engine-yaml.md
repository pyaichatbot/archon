# Week 2 — Policy Engine (YAML) (Phase 0)

**Depends on:** Week 1
**Primary packages:** `@archon/policy`, `@archon/core`, `@archon/audit`
**Deliverable:** Default-deny YAML policy evaluated in the critical path before every tool call; each `PolicyDecision` logged to audit. `archon policy validate` works.

## 1. Tasks & Acceptance Criteria

| ID | Task | Acceptance criteria |
|---|---|---|
| W2-1 | `@archon/policy`: YAML loader + deterministic evaluator (first-match-wins, ordered rules) | Same request + bundle → identical decision every time; evaluation is pure/stateless (P1 of Architecture). |
| W2-2 | Default-deny: empty/absent policy denies all write/exec/network/integration | Empty bundle → `file_read` on `/workspace` still allowed only if an explicit allow rule exists; everything else denied (P0-3). |
| W2-3 | Rule `block-credentials` (path regex for `.env/.pem/.key`, `/etc`, `/root`) | Attempt to read a credential path → `deny`, severity critical, logged. |
| W2-4 | Policy eval wired into ASR critical path before tool dispatch | No tool executes before a `PolicyDecision` exists; decision attached to the tool-call audit entry. |
| W2-5 | `PolicyDecision` record (decision, matched rule, reason, latency µs) logged | Every tool call has a linked decision in audit; latency recorded. |
| W2-6 | `archon policy validate <file>` | Malformed policy → non-zero exit + human-readable error pointing at the offending rule. |

## 2. Out of scope (this week)
- OPA/Rego and Cedar backends (Week 9 for OPA); YAML only now.
- Approval gate (Week 3); `require_approval` may be *decided* but is not yet enforced/awaited.
- RBAC/identity, rate limits beyond a stub.

## 3. Risk register
### 3.1 Known knowns
- YAML simple rules cover ~80% of cases; OPA is the advanced path (ADR-003).
- Default-deny + fail-closed are non-negotiable (Architecture P2, PRD P0-3).
- The condition language is CEL-like; expressions are strings evaluated by our evaluator.

### 3.2 Known unknowns
- Exact condition grammar/subset for v1 (which CEL operators/functions to support) — decide and document the supported surface; reject unknown functions rather than silently pass.
- How path matching normalizes symlinks, `..`, and case-folding across OSes.
- Whether "auto" approver semantics (requesting user) belong to policy or approval layer.

### 3.3 Unknown knowns (surface now)
- We assume rule authors write correct regex — a bad regex must fail closed (deny + flag), never fail open.
- We assume policy files are trusted; **decide** whether local policy files need integrity checks now (they become an injection vector otherwise).
- We assume evaluation is fast enough inline; set the <10ms p99 budget as a test now, not later.

### 3.4 Unknown unknowns (probes)
- **Probe:** red-team the path rules with unicode homoglyphs, trailing dots, `//`, and `%2e%2e` to expose normalization bypasses.
- **Probe:** property-test evaluator determinism (same input → same output) across 10k random bundles.
- **Probe:** measure policy latency under a realistic bundle size (hundreds of rules) to catch pathological regex backtracking (ReDoS).

## 4. Exit checklist
- [ ] Empty policy denies all privileged actions (test).
- [ ] Every tool call carries a linked, logged `PolicyDecision`.
- [ ] Bad regex / unknown function → fail closed.
- [ ] p99 eval latency measured and within budget.
