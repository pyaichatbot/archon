# Weeks 25–26 — v1.0 Release + External Audit + Bug Bounty (Phase 3)

**Depends on:** all prior weeks
**Primary packages:** all
**Deliverable:** External security audit (Cure53 or equivalent), bug bounty launch, `v1.0.0` semantic release, Archon Cloud public beta, enterprise support SLA, conference submissions.

## 1. Tasks & Acceptance Criteria

| ID | Task | Acceptance criteria |
|---|---|---|
| W25-1 | External security audit (Cure53/equiv) on critical path, sandbox, audit, secrets, multi-tenant | Report received; all criticals/highs remediated before tag. |
| W25-2 | Bug bounty program launch | Scope, safe-harbor, payout tiers published; intake working. |
| W25-3 | `v1.0.0` semantic release + changelog + upgrade guide | Green pipeline; documented migration from 0.x. |
| W25-4 | Archon Cloud public beta | Self-serve onboarding within isolation guarantees. |
| W25-5 | Enterprise support SLA + conference submissions (KubeCon/BlackHat/DevSecOps) | SLA offering published; ≥3 talks submitted. |

## 2. Out of scope
- Post-v1 roadmap (multi-agent orchestration, external-agent wrapping — PRD P2).
- Certifications (SOC 2 Type II accrues over time post-v1).
- Marketplace monetization GA.

## 3. Risk register
### 3.1 Known knowns
- External audit + bug bounty are the credibility unlock buyers actually weight (vs self-audit).
- v1.0 is a stability + compatibility commitment (semver, upgrade path).

### 3.2 Known unknowns
- What the external audit finds (could delay the tag) — budget remediation time.
- Bug-bounty triage load on a small team.
- Public-beta abuse/cost exposure (free-tier gaming).

### 3.3 Unknown knowns (surface now)
- We assume v1.0 = done; v1.0 is a support commitment — breaking changes now cost users. Freeze public API surfaces deliberately.
- We assume the audit validates us; it may invalidate a headline claim — be ready to correct docs, not defend them.
- We assume bounty = free security; unmanaged bounty is a DoS on the team — rate-limit scope and triage.

### 3.4 Unknown unknowns (probes)
- **Probe:** treat the external audit itself as the ultimate unknown-unknown probe — its job is to find what we don't know we don't know.
- **Probe:** public-beta abuse simulation (cost bombs, scraping, tenant-enumeration).
- **Probe:** upgrade a real 0.x deployment to 1.0 to expose migration gaps before customers do.

## 4. Exit checklist
- [ ] External audit criticals/highs remediated.
- [ ] `v1.0.0` tagged with upgrade guide.
- [ ] Bug bounty live with triage capacity.
- [ ] Public beta within isolation guarantees.
