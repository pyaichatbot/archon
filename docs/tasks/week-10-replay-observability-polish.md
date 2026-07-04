# Week 10 — Replay, Observability, Kill Switch, Polish (Phase 1)

**Depends on:** Weeks 4–9
**Primary packages:** `@archon/cli`, `@archon/telemetry`, `@archon/audit`
**Deliverable:** HTML + JSON replay, kill switch, OpenTelemetry traces + core metrics, TUI status/phase indicators. **`v0.1.1` + Product Hunt.**

## 1. Tasks & Acceptance Criteria

| ID | Task | Acceptance criteria |
|---|---|---|
| W10-1 | Session replay HTML (self-contained, shareable) + JSON | `archon audit replay --format html\|json` reproduces the run from the chain. |
| W10-2 | Kill switch: `archon session kill <id>` terminates + runs saga compensation | Runaway session stops immediately; compensation logged (AR-07/AR-10). |
| W10-3 | OpenTelemetry traces on critical path; trace IDs in audit events | Trace spans context→policy→approval→execute→verify; correlatable to audit (E5). |
| W10-4 | Core metrics: denials, approval latency, policy false-positive ratio, cost/session | Metrics exported; alert thresholds documented. |
| W10-5 | TUI: status bar, phase indicator, pending-approval indicator | Usable interactive session; no raw JSON dumps. |

## 2. Out of scope
- SIEM export connectors (Week 17).
- Web replay viewer (Week 15).
- Distributed tracing across server replicas (Phase 2).

## 3. Risk register
### 3.1 Known knowns
- Replay + kill switch + human oversight map to EU AI Act Art. 13/14 (SECURITY §3).
- Observability is a hard enterprise requirement, not polish.

### 3.2 Known unknowns
- Replay fidelity for non-deterministic model output (store hashes vs raw per policy).
- Metric cardinality/cost at scale (labels per session/user/tool).
- What the kill switch must compensate for a partially-applied write/PR.

### 3.3 Unknown knowns (surface now)
- We assume HTML replay is safe to share; it may embed sensitive prompts/diffs — apply the same DLP/redaction as egress before export.
- We assume kill = stop; without compensation it can leave a half-done saga — compensation is part of the switch, not optional.
- We assume traces are internal; trace attributes can leak content — scrub PII from span attributes.

### 3.4 Unknown unknowns (probes)
- **Probe:** replay a session on a machine with no API access to prove offline reconstruction.
- **Probe:** kill mid-write / mid-PR and verify no corrupted partial state remains.
- **Probe:** launch-day metric volume canary — confirm the metrics pipeline survives a traffic spike.

## 4. Exit checklist
- [ ] Offline replay reproduces a run.
- [ ] Kill switch stops + compensates (test).
- [ ] Replay/traces carry no un-redacted secrets.
- [ ] `v0.1.1` tagged.
