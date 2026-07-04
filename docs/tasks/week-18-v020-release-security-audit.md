# Week 18 — v0.2.0 Release + Internal Security Audit (Phase 2)

**Depends on:** Weeks 11–17
**Primary packages:** all
**Deliverable:** Full OWASP-agentic control coverage documented, EU AI Act readiness guide, `healthcare.yaml` + `government.yaml` templates, internal security audit, **v0.2.0 + enterprise blog post**.

## 1. Tasks & Acceptance Criteria

| ID | Task | Acceptance criteria |
|---|---|---|
| W18-1 | Document coverage of all `AR-01…AR-10` w/ OWASP crosswalk + evidence links | Each control has a test/artifact reference; `PARTIAL` items honestly labeled. |
| W18-2 | EU AI Act readiness guide (Art. 9–16 mapping, as-of dates, provisional caveats) | Guide reviewed by legal/compliance stakeholder. |
| W18-3 | `healthcare.yaml` (HIPAA-aligned) + `government.yaml` (high-security) templates | Both validate + pass scenario suites. |
| W18-4 | Internal security audit across critical path, sandbox, audit, secrets | Findings triaged; criticals fixed before tag. |
| W18-5 | `v0.2.0` release + enterprise blog post | Passes a security-team-style review checklist. |

## 2. Out of scope
- External third-party audit + bug bounty (Phase 3, Week 25–26).
- Cloud offering (Phase 3).
- Certification programs.

## 3. Risk register
### 3.1 Known knowns
- The pitch is "security teams can approve Archon" — this week is where that claim is earned.
- Some controls are honestly `PARTIAL` (prompt injection AR-01, trust exploitation AR-09) — do not overstate.

### 3.2 Known unknowns
- Whether the internal audit surfaces a critical that slips the release.
- HIPAA/gov template correctness without a domain reviewer.
- How buyers weight self-audit vs external audit (external comes Phase 3).

### 3.3 Unknown knowns (surface now)
- We assume documented coverage = actual coverage; docs drift from code — every claim needs a linked test/artifact, or it's marketing.
- We assume templates are safe defaults; a wrong default in a healthcare template is a compliance incident — require reviewer sign-off.
- We assume "internal audit" is credible; buyers discount self-audit — set expectations that external audit is Phase 3.

### 3.4 Unknown unknowns (probes)
- **Probe:** external-perspective review — have someone who didn't build it try to break the critical path.
- **Probe:** doc-vs-code drift check — automated test that every AR-* claim resolves to a passing test.
- **Probe:** dry-run a real security questionnaire (e.g., a bank's vendor assessment) against the docs to find gaps.

## 4. Exit checklist
- [ ] Every AR-* claim links to evidence; PARTIALs honest.
- [ ] Criticals from internal audit fixed.
- [ ] Templates reviewer-approved.
- [ ] `v0.2.0` tagged.
