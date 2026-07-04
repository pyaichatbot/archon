# Archon — Enterprise Agent Harness

> A secure runtime where employees use approved AI agents with identity, policy, permissions, tool controls, memory boundaries, approval workflows, audit, and replay.
>
> The product is not the agent. The product is the **enterprise control plane around agents**.

**Status:** Canonical overview  
**Last updated:** 2026-07-04

## One-line thesis

Employees do not need unrestricted autonomous agents. They need **governed task agents** — coding, documentation, SDLC, incident analysis, testing, knowledge search, workflow automation — that stay inside company-approved boundaries with a full audit trail.

## Why now

- Companies want agent productivity but block Hermes/OpenClaw-class agents: data leakage, uncontrolled shell, unclear auditability, prompt-injection risk.
- Pi's own README states it ships **no permission system** and tells users to containerize it themselves. The market leader in minimal harnesses explicitly punts on the enterprise problem.
- Vendors are adding lockdown/security modes reactively. No open-source project owns "governed agent runtime" as its identity.
- EU AI Act, DORA, and financial-services audit regimes make agent governance a compliance requirement, not a preference.

## Document map

| # | Document | Purpose |
|---|----------|---------|
| 00 | README (this file) | Orientation, thesis, doc map |
| 01 | [PRD](01-PRD.md) | Problem, goals, users, requirements, metrics |
| 02 | [Ecosystem Research](02-RESEARCH.md) | Hermes / Pi / GSD Pi dissection: adopt, adapt, reject |
| 03 | [Architecture](03-ARCHITECTURE.md) | System architecture, components, data flow, deployment |
| 04 | [ADRs](04-ADRS.md) | Foundational architecture decisions |
| 05 | [Spec: Agent Session Runtime](05-SPEC-SESSION-RUNTIME.md) | The core brick — loop, state machine, hooks |
| 06 | [Spec: Policy & Permission Engine](06-SPEC-POLICY-ENGINE.md) | Identity, roles, policy evaluation, data controls |
| 07 | [Spec: Tool Router, Approval Gates & Executor](07-SPEC-TOOLS-APPROVALS.md) | Tool registry, permission gate, sandboxed execution |
| 08 | [Spec: Audit, Replay & Evals](08-SPEC-AUDIT-REPLAY-EVALS.md) | Immutable audit, deterministic replay, eval harness |
| 09 | [Spec: Memory, Skills & Context](09-SPEC-MEMORY-SKILLS.md) | Governed memory, skill registry, repo-aware context |
| 10 | [Spec: Model Gateway](10-SPEC-MODEL-GATEWAY.md) | Provider adapters, routing, failover, cost controls |
| 11 | [Security & Threat Model](11-SECURITY-THREAT-MODEL.md) | STRIDE + agent-specific threats, mitigations |
| 12 | [Roadmap](12-ROADMAP.md) | MVP → v1.0 phased delivery |
| 13 | [OSS Growth Strategy](13-OSS-GROWTH-STRATEGY.md) | Path to 100k GitHub stars |
| 14 | [Review, Corrections & Enhancements](14-REVIEW-CORRECTIONS.md) | Log of every correction/enhancement from the production-readiness review, with sources |
| — | [`tasks/`](tasks/README.md) | Per-week execution plans: tasks, acceptance criteria, out-of-scope, and full risk registers (known/unknown quadrants) |

## The core pipeline

```
User Request
  → Identity & Session (who, which role, which workspace)
  → Policy Check (is this request class allowed at all?)
  → Context Builder (repo-aware, redacted, budgeted)
  → Planner (plan → act → verify, GSD-style phases)
  → Tool Router (only registered, policy-filtered tools)
  → Permission Gate (approval workflows for privileged actions)
  → Executor (sandboxed; no unrestricted shell by default)
  → Verifier (tests, checks, evidence artifacts)
  → Audit + Replay Store (immutable, signed, exportable)
  → Memory / Skill Update (governed, reviewable, never silent)
```

## Deployment environments

Archon runs anywhere Node.js 22.x runs:

| Deployment | Storage | Use case | Setup |
|---|---|---|---|
| **Developer workstation** | Local SQLite (`~/.archon/archon.db`) | Individual dev/local testing | `npm install -g @archon/cli` |
| **Coder workspace** | Local SQLite (containerized) | Remote dev environment, team workspaces | Run `archon session start` inside Coder terminal |
| **Docker container** | Local SQLite or PostgreSQL backend | CI/CD, isolated test runs | Docker image provided (week 16) |
| **Kubernetes (production)** | PostgreSQL + pgvector + Redis | Multi-tenant SaaS, enterprise deployments | Helm chart provided (week 16) |

All deployments use the same policy engine, approval workflow, and audit trail format. No changes to code or config needed when moving between them.

## Positioning in one table

| | Hermes | Pi | GSD Pi | **Archon** |
|---|---|---|---|---|
| Identity | Personal agent that grows with you | Minimal hackable harness | Spec-driven delivery workflow | **Governed enterprise runtime** |
| Permissions | Trust the agent | None by default | Inherits Pi's | **Policy engine, default-deny** |
| Audit | Session logs | JSONL sessions | Git-committed artifacts | **Immutable signed audit + replay** |
| Memory | Autonomous self-improvement | Skills/templates | `.planning/` state | **Governed, human-reviewed memory** |
| Shell | Multiple backends | Unrestricted bash | Via Pi | **Sandboxed, allowlisted, gated** |
| Buyer | Individual | Individual dev | Individual dev / small team | **Platform, security, compliance teams** |
| Deployment | Desktop/local | Desktop/local | Desktop/local | **Workstation, Coder, Docker, Kubernetes** |

## Naming note

Name finalized as **Archon**. Legacy references to "Warden" are deprecated in this repository.
