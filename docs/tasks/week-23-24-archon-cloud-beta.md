# Weeks 23–24 — Archon Cloud (Private Beta) (Phase 3)

**Depends on:** Phase 2 + Weeks 19–22
**Primary packages:** `@archon/server`, cloud infra
**Deliverable:** Cloud-hosted archon-server (AWS/Azure), managed compliant audit store (90-day retention), managed policy server w/ version history, web dashboard, invite-only beta (25 orgs).

## 1. Tasks & Acceptance Criteria

| ID | Task | Acceptance criteria |
|---|---|---|
| W23-1 | Multi-tenant cloud server (AWS/Azure) with hard tenant isolation | No cross-tenant data access provable (audit/memory/policy scoped by tenant). |
| W23-2 | Managed audit store, retention + PITR, per-tenant signing identity | Each tenant's chain verifiable independently; retention enforced. |
| W23-3 | Managed policy server w/ version history + dry-run | Tenants edit policy with history; point-in-time "what was in force" query. |
| W23-4 | Web dashboard: sessions, approvals, compliance, cost | Per-tenant visibility + spend; RBAC-scoped. |
| W23-5 | Invite-only private beta (25 orgs), onboarding + support loop | 25 orgs onboarded; feedback + incident channel live. |

## 2. Out of scope
- Public self-serve signup (public beta is Week 25–26).
- EU data residency GA (design for; enterprise tier later).
- Billing automation depth (manual/beta pricing acceptable).

## 3. Risk register
### 3.1 Known knowns
- Multi-tenant means tenant isolation is the #1 security property.
- Open core stays Apache-2.0; cloud is managed convenience, not feature-gating (ROADMAP commercial model).

### 3.2 Known unknowns
- Data residency commitments per tenant/region at beta scale.
- Per-tenant signing key custody (managed HSM/KMS) and rotation ops.
- Incident SLAs the small team can actually honor during beta.

### 3.3 Unknown knowns (surface now)
- We assume tenant isolation from schema scoping; noisy-neighbor + shared embedding models can leak — isolate at every layer and test it, don't assume.
- We assume beta = forgiving; regulated beta customers still expect real security — treat beta audit/erasure as production-grade.
- We assume we can support 25 orgs; support load can swamp a solo/small team — cap intake to what's serviceable.

### 3.4 Unknown unknowns (probes)
- **Probe:** cross-tenant penetration test (the existential risk for a multi-tenant governance product).
- **Probe:** noisy-neighbor load test — one tenant's runaway must not degrade others.
- **Probe:** run a real incident drill with a beta tenant to expose gaps in the support/response loop.

## 4. Exit checklist
- [ ] Cross-tenant isolation proven by pen-test.
- [ ] Per-tenant chains independently verifiable.
- [ ] Beta support/incident loop exercised.
