# Week 9 — OPA Policy Engine (Phase 1)

**Depends on:** Week 2 (YAML policy)
**Primary packages:** `@archon/policy`
**Deliverable:** OPA Rego via WASM (in-process), policy bundle versioning + hot-reload, `archon policy eval` dry-run, `finserv.yaml` + `default.yaml` templates.

## 1. Tasks & Acceptance Criteria

| ID | Task | Acceptance criteria |
|---|---|---|
| W9-1 | OPA Rego via `@open-policy-agent/opa-wasm` in a worker thread | Rego decision matches expected on a fixture suite; p99 eval within budget (ADR-003). |
| W9-2 | Pinned OPA WASM version; isolated evaluation | Version pinned in lockfile; eval sandboxed off the main thread (ADR-003 risk mitigation). |
| W9-3 | Policy bundle versioning (SHA-256) + hot-reload | New bundle activates without restart; version recorded on every decision. |
| W9-4 | `archon policy eval --request <json>` dry-run | Returns decision + matched rule without executing anything (P0/P1 dry-run). |
| W9-5 | `finserv.yaml` + `default.yaml` templates | Both validate and pass a scenario suite; documented. |

## 2. Out of scope
- Cedar backend (optional, later).
- Semantic intent classifier depth (defense-in-depth exists; ML classifier tuning is ongoing).
- Central policy server (Phase 2, Week 12+).

## 3. Risk register
### 3.1 Known knowns
- OPA is CNCF graduated; WASM gives in-process sub-ms eval (ADR-003, verified).
- YAML remains the default; OPA is the advanced path — both must coexist.

### 3.2 Known unknowns
- Rego authoring ergonomics for security engineers unfamiliar with it (adoption risk).
- Data/document size fed to OPA and its effect on latency/memory.
- Migration/translation between YAML rules and Rego for teams that outgrow YAML.

### 3.3 Unknown knowns (surface now)
- We assume OPA WASM is safe in-process; a WASM vuln affects all evals — pin + monitor CNCF advisories (already an ADR risk, keep it live).
- We assume Rego determinism; non-deterministic Rego (time, random, external data) breaks replay — forbid non-deterministic builtins in policy.
- We assume worker-thread isolation is enough; a hung eval must time out fail-closed.

### 3.4 Unknown unknowns (probes)
- **Probe:** fuzz Rego inputs to find evals that hang/OOM; enforce eval timeouts.
- **Probe:** differential test — same scenario through YAML vs Rego to catch semantic divergence.
- **Probe:** supply-chain check the opa-wasm artifact (hash pin, provenance) as a canary for the broader dependency risk.

## 4. Exit checklist
- [ ] Rego + YAML both pass the shared scenario suite.
- [ ] Eval timeout → fail closed.
- [ ] Bundle version on every decision; hot-reload works.
