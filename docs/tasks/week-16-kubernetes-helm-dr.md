# Week 16 — Kubernetes, Helm + HA/DR (Phase 2)

**Depends on:** Weeks 12–15
**Primary packages:** `helm/`, `docker/`, `@archon/server`
**Deliverable:** Dockerfile, Helm chart (`archon/archon-runtime`), Postgres+pgvector deploy, Redis cache, health endpoints, HA replicas + DR runbook.

## 1. Tasks & Acceptance Criteria

| ID | Task | Acceptance criteria |
|---|---|---|
| W16-1 | Dockerfile (Node 22-alpine), non-root, minimal | Image passes a container scan; runs as non-root. |
| W16-2 | Helm chart with values for policy engine, audit store, gateway, auth | `helm install` stands up a working cluster deployment on AKS/EKS/GKE. |
| W16-3 | Postgres+pgvector (managed or in-cluster) + Redis policy cache | Semantic memory + policy cache functional; dimension templated (C6). |
| W16-4 | HA: 3+ stateless replicas + HPA; fail-closed on dependency loss | Replica loss → no session loss (state in Postgres+git) (Architecture P1/P2, E8). |
| W16-5 | DR: PITR/WAL archiving, RPO≤5m/RTO≤30m targets, tested restore | Restore drill documented and executed; transparency log replicated (E8). |

## 2. Out of scope
- Kubernetes operator + per-session ephemeral pods (P2 future).
- Kata/gVisor isolation classes (documented pattern; not default).
- Multi-region active-active (single-region + DR now).

## 3. Risk register
### 3.1 Known knowns
- Stateless replicas + external state = clean horizontal scaling (Architecture P1).
- Fail-closed on dependency loss is mandatory (P2).

### 3.2 Known unknowns
- Managed vs in-cluster Postgres tradeoffs per cloud (pgvector availability/version).
- Signing-key delivery to pods (Secret vs KMS/CSI driver) without leaking it.
- HPA signals that reflect real load (LLM latency skews CPU-based scaling).

### 3.3 Unknown knowns (surface now)
- We assume "stateless" replicas; in-memory approval waits or SSE buffers are hidden state — externalize or make them resumable.
- We assume backups exist; untested backups are not backups — the restore drill is the acceptance criterion, not the backup job.
- We assume the signing key is a K8s Secret; base64 is not encryption — use sealed secrets / KMS.

### 3.4 Unknown unknowns (probes)
- **Probe:** kill a replica mid-approval and confirm the approval survives on another replica.
- **Probe:** full DR game-day — restore from PITR into a clean cluster and verify audit chains still verify.
- **Probe:** node-pressure/OOM test to expose hidden per-pod state.

## 4. Exit checklist
- [ ] Replica loss loses no sessions/approvals (test).
- [ ] DR restore executed; restored audit verifies.
- [ ] Signing key never stored as plain base64.
