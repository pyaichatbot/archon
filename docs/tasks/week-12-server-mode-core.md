# Week 12 — Server Mode Core (Phase 2)

**Depends on:** Phase 1
**Primary packages:** `@archon/server`
**Deliverable:** Fastify 5 server; REST (sessions/audit/approvals/policy); SSE event streaming; mTLS CLI↔server; `archon server start`.

## 1. Tasks & Acceptance Criteria

| ID | Task | Acceptance criteria |
|---|---|---|
| W12-1 | Fastify 5 server + REST API (`/api/v1` sessions, audit, approvals, policy) | Endpoints match TECH-SPEC §3; OpenAPI published. |
| W12-2 | SSE `/sessions/:id/events` streaming | Client receives typed session events in order. |
| W12-3 | mTLS between CLI and server | Non-mTLS client rejected; cert rotation documented. |
| W12-4 | Central audit store (Postgres) with append-only rules + partitioning | UPDATE/DELETE on audit blocked at DB layer (TECH-SPEC §4). |
| W12-5 | `archon server start` + health/readiness endpoints | Liveness/readiness reflect dependency health (fail-closed). |

## 2. Out of scope
- SSO/RBAC (Week 13); auth stubbed to API keys for now.
- Web UI (Week 15); K8s/Helm (Week 16).
- Multi-region/HA depth (Week 16).

## 3. Risk register
### 3.1 Known knowns
- Server is stateless (session state in Postgres+git) → horizontal scale (Architecture P1).
- Audit must be append-only at the DB, not just the app.

### 3.2 Known unknowns
- Connection/session token model before OIDC lands (Week 13).
- Backpressure on SSE for long/hot sessions.
- Postgres partition automation (monthly) and retention pruning mechanics.

### 3.3 Unknown knowns (surface now)
- We assume mTLS = secure transport; misconfigured trust stores silently downgrade — verify cert pinning and reject on failure.
- We assume the app enforces append-only; a DBA/superuser can still bypass rules — document the operational control (least-privilege DB roles) as part of the guarantee.
- We assume one server; multiple replicas share one signing identity — decide per-server vs shared key now (affects audit verification).

### 3.4 Unknown unknowns (probes)
- **Probe:** attempt audit UPDATE/DELETE as various DB roles to find a bypass.
- **Probe:** SSE soak test with slow consumers to expose memory growth/backpressure bugs.
- **Probe:** mTLS misconfig drill — confirm the server refuses rather than downgrades.

## 4. Exit checklist
- [ ] Audit UPDATE/DELETE blocked for app role (test).
- [ ] mTLS enforced; non-mTLS rejected.
- [ ] Health reflects dependency loss (fail-closed).
