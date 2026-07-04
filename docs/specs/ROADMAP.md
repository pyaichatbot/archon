# Archon — Roadmap

**Version:** 1.1  
**Last Updated:** 2026-07-04

---

## Overview

Four phases from zero to enterprise-grade, targeting 100k GitHub stars at 12 months. The phase-0 "MVP" is a **thin but complete vertical of the production system** — not a throwaway prototype. Every layer it touches (policy, audit, gateway) ships in its real, fail-closed form; later phases widen surface area, they do not retrofit security or observability.

Cross-cutting production workstreams — **observability (OTel/SIEM), the secret broker, gateway resilience & cost governance, data lifecycle/erasure, and signing-key rotation** — are threaded through the phases rather than deferred to the end.

**Deployment:** Archon CLI runs on **Node.js 22.x** anywhere — developer workstations, Coder workspaces, Docker containers, or Kubernetes. All deployments use the same code, policy engine, and audit format. No Coder-specific features; all config is portable.

```
Phase 0 (Weeks 1-3)  : Production-grade vertical — critical P0 path (runtime, policy, approvals, audit)
Phase 1 (Weeks 4-10) : Hardening & depth — full toolset, SDLC workflow, memory, OPA, replay, observability, secrets
Phase 2 (Weeks 11-18): Enterprise — server mode, SSO, compliance, DR, Helm chart
Phase 3 (Weeks 19-27): Platform — SDK, marketplace, eval harness, autonomous orchestration, Archon Cloud, commercial support
```

> **Detailed execution plans:** each week has a dedicated task file under `tasks/` with scoped tasks, acceptance criteria, out-of-scope boundaries, and a full risk register (known knowns, known unknowns, unknown knowns, and named unknown-unknown probes).

---

## Phase 0 — MVP Baseline (Weeks 1–3)

**Goal:** Compiling skeleton. One end-to-end flow from user message → policy check → tool call → audit log. No feature gaps; no skipped security layers.

### Week 1: Core scaffold

- [ ] Monorepo init: `npm workspaces` + `packages/` structure
- [ ] `@archon/core`: `AgentSessionRuntime` interface + stub implementation
- [ ] `@archon/gateway`: LiteLLM adapter (Anthropic provider first)
- [ ] `@archon/tool-router`: `ToolRegistry` + 1 tool: `file_read` (ring 3)
- [ ] `@archon/audit`: `AuditStore` interface + SQLite append implementation
- [ ] Basic CLI: `archon session start` → reads file → prints output
- [ ] CI: GitHub Actions (typecheck + vitest + build)

### Week 2: Policy engine (YAML)

- [ ] `@archon/policy`: YAML policy loader + evaluator
- [ ] First rule: `block-credentials` (path regex)
- [ ] Policy evaluation in critical path (before tool call)
- [ ] `PolicyDecision` logged to audit store
- [ ] `archon policy validate` CLI command

### Week 3: Approval gate + write tools

- [ ] `@archon/approval`: `ApprovalGate` (CLI inline diff mode)
- [ ] `file_write` tool (ring 2) + `file_edit` tool (ring 2)
- [ ] Approval gate triggered on file write
- [ ] Approval logged to audit store with diff hash
- [ ] `archon audit events` CLI command

### Week 4: Hardening handoff (post-MVP)

- [ ] Ed25519 signing on audit events
- [ ] SHA-256 hash chain construction
- [ ] `archon audit verify` — chain integrity check
- [ ] Session replay (terminal format)
- [ ] **README v1 — launch on GitHub**
- [ ] Discord server + GitHub Discussions open

**Phase 0 deliverable:** `archon session start` works. Policy blocks credential access. File writes require approval. Audit chain verifiable. README live. **MVP baseline (`v0.1.0`) ships by end of Week 3.**

---

## Phase 1 — Post-MVP Hardening (Weeks 4–10)

**Goal:** Harden and expand the MVP baseline for broader SDLC usage and operational reliability.

### Week 5: Full tool set

- [ ] `bash` tool (ring 1, restricted to `/workspace`, no network)
- [ ] `repo_search` tool (ripgrep-backed, ring 3)
- [ ] `git_status` / `git_diff` / `git_commit` tools (ring 2)
- [ ] Tool category enforcement (allow/blocklist in policy)
- [ ] Rate limiting per tool per session

### Week 6: SDLC workflow

- [ ] `/plan` command → generates `.archon/plan/<id>.md`
- [ ] Plan committed to git automatically
- [ ] `/execute` command → enters SDLC execute phase
- [ ] `/verify` command → runs configurable verification hooks
- [ ] Phase transitions logged to audit store
- [ ] `.archon/` directory structure established

### Week 7: Semantic intent + context builder

- [ ] `@archon/context`: repo-aware context builder
  - Project summary (README/ARCHON.md)
  - Git state (branch, recent commits, modified files)
  - Active plan injection
  - Working memory injection
- [ ] Context budget enforcement (configurable fraction)
- [ ] Lazy skill loading (1-line stubs)
- [ ] First skills: `coding/`, `documentation/`, `testing/`

### Week 8: Memory system

- [ ] `@archon/memory`: `WorkingMemory` implementation
- [ ] `SemanticMemory` with sqlite-vec (local mode; successor to the deprecated sqlite-vss)
- [ ] `EpisodicMemory` with SQLite FTS5
- [ ] Memory namespace isolation per project
- [ ] Memory write policy enforcement

### Week 9: OPA policy engine

- [ ] `@archon/policy`: OPA Rego via WASM
- [ ] Policy bundle versioning + hot-reload
- [ ] Policy dry-run endpoint: `archon policy eval`
- [ ] `finserv.yaml` policy template (financial services)
- [ ] `default.yaml` policy template (sensible defaults)

### Week 10: Session replay + polish

- [ ] Session replay: HTML format (self-contained, shareable)
- [ ] Session replay: JSON format (machine-readable)
- [ ] `archon audit replay --session <id> --format html`
- [ ] Kill switch: `archon session kill <id>`
- [ ] `@archon/cli`: TUI improvements (status bar, phase indicator)
- [ ] **v0.1.1 hardening release + Product Hunt launch**

**Phase 1 deliverable:** A working, usable agent harness for SDLC. Policy engine with OPA. SDLC workflow. Session replay. npm installable in 1 command.

---

## Phase 2 — Enterprise (Weeks 11–18)

**Goal:** Security teams can approve Archon. Platform engineers can deploy it. Compliance officers can generate audit evidence.

### Week 11: Skill provenance system

- [ ] Ed25519 skill signing (`archon skill sign`)
- [ ] Skill verification at session load
- [ ] Skill revocation list (local + remote)
- [ ] Skill curator queue (auto-approve + human review)
- [ ] `archon skill approve / revoke` (curator role)

### Week 12: Server mode — core

- [ ] `@archon/server`: Fastify 5 server
- [ ] REST API: sessions, audit events, approvals, policy
- [ ] WebSocket: SSE session event streaming
- [ ] mTLS between CLI and server
- [ ] `archon server start` command

### Week 13: SSO + RBAC

- [ ] OIDC integration (`@fastify/oauth2`)
- [ ] `archon login` → SSO redirect
- [ ] RBAC: roles (`developer`, `lead`, `readonly`, `curator`, `admin`)
- [ ] Role-based tool allowlist in policy
- [ ] Session token refresh

### Week 14: Integration tools

- [ ] GitHub integration: PR creation, issue linking (ring 2)
- [ ] Jira integration: ticket update (ring 2)
- [ ] Slack integration: approval notifications (ring 2)
- [ ] All integrations require approval gate
- [ ] Integration tokens scoped per session

### Week 15: Web approval UI

- [ ] `@archon/web`: minimal Next.js approval interface
- [ ] Pending approvals list
- [ ] Diff viewer (GitHub-style) in browser
- [ ] Approve / reject from browser
- [ ] Session replay viewer in browser

### Week 16: Kubernetes + Helm

- [ ] Dockerfile: `archon-server` (Node 22-alpine)
- [ ] Helm chart: `archon/archon-runtime`
- [ ] Helm values: policy engine, audit store, gateway, auth
- [ ] PostgreSQL + pgvector deployment (or managed DB support)
- [ ] Redis cache for policy bundles
- [ ] Kubernetes health endpoints

### Week 17: Compliance module

- [ ] EU AI Act Article mapping
- [ ] OWASP Agentic AI Top 10 evidence generation
- [ ] `archon compliance report` → PDF + HTML
- [ ] SOC 2 evidence export
- [ ] Policy version history audit

### Week 18: v0.2.0 release

- [ ] Full OWASP Agentic AI Top 10 coverage documented
- [ ] EU AI Act readiness guide
- [ ] `healthcare.yaml` and `government.yaml` policy templates
- [ ] Security audit (internal)
- [ ] **v0.2.0 release + enterprise blog post**

**Phase 2 deliverable:** Archon passes a security review. Deployable on Kubernetes. SSO works. Compliance reports generated. Skills are signed.

---

## Phase 3 — Platform (Weeks 19–26)

**Goal:** Community flywheel spinning. Archon Cloud launched. Commercial traction begins.

### Weeks 19–20: SDK + Extension marketplace

- [ ] `@archon/sdk`: TypeScript SDK for embedding Archon
- [ ] Extension API (hooks, custom tools, slash commands)
- [ ] Extension registry (npm-based, signed)
- [ ] 10+ first-party extensions (GitHub, Jira, Slack, PagerDuty, Datadog, Confluence)
- [ ] Extension developer docs + tutorial

### Weeks 21–23: Eval harness + autonomous agent orchestration

**Core eval harness (W21-1 to W21-5):**
- [ ] `@archon/eval`: session evaluation framework
- [ ] Eval suite per agent type (coding, documentation, incident)
- [ ] Deterministic replay for eval (no API calls; cached responses)
- [ ] Eval result logged to audit store
- [ ] `archon eval run --suite coding` command
- [ ] Benchmark dashboard (HTML)

**Skill quality metrics & learning feedback (W21-6 to W22-4):**
- [ ] `SkillExecution` table: telemetry (duration, tokens, cost, status, user rating, verification pass/fail)
- [ ] `SkillQualityMetrics` aggregates: success rate, latency (p50/p95/p99), error categories, trend
- [ ] `SkillImprovement` workflow: proposed → approved → executed by curator
- [ ] Skill variant generation: 5+ variants per degradation (prompt, instruction, scope, model, context)
- [ ] Heuristic engine: auto-propose improvements when metrics breach thresholds (e.g., success_rate < 70%)
- [ ] Curator dashboard: pending skill improvements, quality trends, ranked skills by reliability
- [ ] CLI: `archon skill metrics <skill_id>`, `archon skill improve <skill_id>`

**Agent-proposed integrations (connector discovery, W22-1 to W22-4):**
- [ ] `ProposedIntegration` schema: agents request tools/MCP servers during execution
- [ ] Agent SDK: `session.proposeIntegration({ name, useCase, context })`
- [ ] Curator dashboard: pending integration requests, frequency heatmap, blocked list
- [ ] Approval workflow: integrations require curator review before next-session availability
- [ ] Policy rule: `require_approval_for_new_connector = true` (default: secure)
- [ ] CLI: `archon integration propose --name <name> --reason "..."`

**Cost management & budgeting (W22-5):**
- [ ] Hard budgets per run (default $5 CI, $20 enterprise)
- [ ] Execution pauses at 80% budget threshold
- [ ] State checkpoint saved on pause, curator notified via webhook
- [ ] Curator approval/rejection/budget-increase workflow
- [ ] Cost tracking visible in audit trail and dashboard
- [ ] Rollback on failure from last successful checkpoint

**NEW: Autonomous agent orchestration (W23-1 to W23-6):**
- [ ] `@archon/orchestration`: Paperclip framework (coordinator → workers → sub-workers)
- [ ] Autonomous agent spawning triggers: eval failure, skill degradation, task complexity, cost overshoot, integration gaps
- [ ] Worker communication protocol (via audit log for auditability)
- [ ] Shared context (episodic + semantic memory) per team
- [ ] Max nesting depth = 2 (coordinator → worker → sub-worker) to prevent runaway chains
- [ ] Dual-mode runtime config (`execution_mode: governed | autonomous`)
- [ ] Governed mode: all spawning requires curator approval
- [ ] Autonomous mode: spawning free, cost-bounded, failures escalate
- [ ] Dual policy files: `policy-governed.yaml` (strict) vs `policy-autonomous.yaml` (relaxed)
- [ ] ACID persistence: SQLite state + `.jsonl` append-only audit log with hash-chaining
- [ ] Session recovery from checkpoints on crash

**Observability & testing:**
- [ ] OpenTelemetry spans: `skill.execution`, `agent.spawn`, `agent.complete` with metrics
- [ ] Metrics export: `skill_execution_duration_ms`, `skill_success_rate`, `skill_error_rate`, `agent_spawn_count`, `cost_per_run`
- [ ] Integration tests: skill improvement flow, integration proposal flow, autonomous spawning, cost escalation
- [ ] Demo: end-to-end walkthrough of autonomous team spawning, skill learning, cost management

**Documentation:**
- [ ] Guide: "How to improve a skill (data-driven feedback loop)"
- [ ] Guide: "How to propose a new integration"
- [ ] Guide: "Autonomous agent orchestration and Paperclip framework"
- [ ] Guide: "Dual-mode execution: governed vs autonomous"
- [ ] Update TECH-SPEC.md with SkillExecution, SkillQualityMetrics, Paperclip schemas
- [ ] Reference: [21-SPEC-EVAL-HARNESS-ENHANCED.md](21-SPEC-EVAL-HARNESS-ENHANCED.md), [22-SPEC-AUTONOMOUS-ORCHESTRATION.md](22-SPEC-AUTONOMOUS-ORCHESTRATION.md)

### Weeks 25–26: Archon Cloud (private beta)

- [ ] Cloud-hosted archon-server (AWS / Azure)
- [ ] Managed audit store (90-day retention, compliant)
- [ ] Managed policy server with version history
- [ ] Web dashboard: sessions, approvals, compliance
- [ ] Invite-based private beta (25 organizations)

### Weeks 26–27: v1.0 release

- [ ] External security audit (Cure53 or equivalent)
- [ ] Bug bounty program launch
- [ ] `v1.0.0` semantic release
- [ ] Archon Cloud public beta
- [ ] Enterprise support SLA offering
- [ ] Conference talk submissions (KubeCon, Black Hat, DevSecOps Days)

---

## 100k GitHub Stars Strategy

### Why developers star projects

1. **Solves a real pain** — Developers want agent productivity; security blocks it. Archon is the bridge.
2. **Developer-first UX** — Policy should be easy to write; approval gates should be non-annoying; defaults should work.
3. **Competitor gap narrative** — Memory/skill poisoning is a real class of agent risk. Archon explicitly adds provenance, approval, and revocation controls.
4. **Viral moments** — One great demo drives thousands of stars (Pi hit 58k stars when OpenClaw launched on it).

### Growth milestones and levers

| Stars | Timeline | Primary Lever |
|---|---|---|
| 1,000 | Week 4 | README launch, HackerNews post |
| 5,000 | Week 8 | Product Hunt launch, dev Twitter thread |
| 20,000 | Week 12 | Memory/skill poisoning mitigation deep-dive |
| 50,000 | Week 18 | Enterprise blog post, KubeCon talk |
| 100,000 | Month 12 | Platform momentum, Archon Cloud launch |

### Content strategy (for yellamaraju.com / LinkedIn)

1. **Launch post:** "Why every enterprise is blocking AI agents — and how to fix it" (security angle)
2. **Technical post:** "Memory and skill poisoning in autonomous agents — and how Archon mitigates it"
3. **Tutorial:** "Run your first governed agent session in 10 minutes"
4. **Policy guide:** "Writing OPA policies for AI agents — a field guide for security engineers"
5. **Comparison:** "Archon vs Pi vs Hermes vs Claude Code — an enterprise security comparison"
6. **Case study:** "How we got security sign-off for AI agents in a regulated environment"
7. **Compliance guide:** "Using Archon's audit trail to satisfy EU AI Act Article 12"

### Community building

- **Discord** with `#policy-help`, `#showcase`, `#enterprise` channels
- **Weekly office hours** (live sessions showing Archon solving real problems)
- **Policy template library** (community-contributed, officially reviewed)
- **"Archon Certified" skill registry** (trusted community skills)
- **Sponsor program** for extension developers

---

## Commercial Model

| Tier | Description | Price |
|---|---|---|
| Open Source | Full runtime, CLI, policy engine | Free forever |
| Archon Cloud Starter | Managed server, 5 users, 10k sessions/mo | $99/mo |
| Archon Cloud Team | Managed server, 25 users, SSO, compliance reports | $499/mo |
| Archon Cloud Enterprise | Unlimited users, SLA, dedicated support, EU data residency | Custom |
| Enterprise Support | Priority support for self-hosted | $2,000/mo |
| Compliance Pack | Pre-built policy templates + audit templates per regulation | $500/pack |

**Open core commitment:** The runtime, policy engine, audit system, CLI, and server are Apache-2.0 forever. Revenue comes from managed services and enterprise support, not feature gating.

---

## Known Risks

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Microsoft AGT becomes the de-facto standard | Medium | High | Focus on developer UX (AGT is SDK-first, not CLI-first); be earlier and simpler |
| Anthropic or OpenAI ships enterprise governance | Medium | High | Deep community before they ship; enterprise features they won't open-source |
| Policy false-positive rate annoys developers | High | High | Tune default policies aggressively; target <1.6% false-positive rate |
| LiteLLM breaks a provider integration | Medium | Medium | Pin LiteLLM version; fallback provider adapters |
| Security vulnerability in Archon itself | Low | Critical | External audit at v1.0; bug bounty; stateless policy engine (small attack surface) |

---

*Document owner: Archon Core Team | Roadmap reviewed: monthly*
