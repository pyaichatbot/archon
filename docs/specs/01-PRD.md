# PRD — Archon: Enterprise Agent Harness

**Status:** Draft v1.1
**Owner:** Praveen Yellamaraju
**Last updated:** 2026-07-04

---

## 1. Problem Statement

Enterprises want the productivity of autonomous AI agents (Hermes, OpenClaw, Pi, Claude Code, Codex) **including their self-improving, multi-agent, and autonomous spawning capabilities** but security, compliance, and platform teams block them because these tools ship with unrestricted shell access, no identity model, no policy enforcement, opaque memory, and no audit trail suitable for regulators. The result: employees either get nothing, or they run shadow-IT agents with corporate data — the worst possible outcome. 

**What's missing:** There is no open-source, self-hostable runtime that combines **autonomous agent capabilities (spawning, self-improvement, team coordination) with enterprise governance (policies, approvals, auditability)**. Archon bridges this: all the autonomy of Hermes/Pi, with enterprise safety and compliance built in.

**Who is affected:** Every regulated or security-conscious organization (finance, insurance, healthcare, government) and every platform/AI-enablement team asked to "roll out agents safely." Also: CI/CD teams who want autonomous, self-healing agent workflows without human bottlenecks. Cost of not solving: blocked productivity, shadow AI risk, data-leakage incidents, failed audits under EU AI Act / DORA / SOC 2 regimes.

## 2. Goals

1. **Adoption:** A platform engineer can deploy Archon and run a governed coding-agent session against a repo within 30 minutes of cloning (`git clone` → first gated agent run). CI/CD teams can run autonomous agent workflows in pipelines with zero manual gates.
2. **Autonomy + Safety:** Agents spawn autonomously, form teams, improve skills, discover integrations — all while staying inside policy boundaries. Organizations choose governance level: strict (governed mode, HITL gates) or relaxed (autonomous mode, cost bounds only). Both modes use same code, policy is the only variable.
3. **Auditability:** Every agent run is fully reconstructable — every prompt, tool call, policy decision, approval, agent spawn, skill variation — exportable as a signed evidence bundle in <60 seconds. Full state recovery from any checkpoint.
4. **Model neutrality:** Same session works across Anthropic, OpenAI, Azure OpenAI, Gemini, and local/vLLM endpoints with no code change, only config.
5. **Community:** 10k stars in 6 months, 100k at 12 months (see growth strategy); ≥50 external contributors in year one; ≥5 published enterprise deployment case studies.

## 3. Non-Goals

1. **Not a coding agent competitor.** We do not compete with Claude Code/Codex on raw coding capability; we govern agents (including wrapping them where feasible). Rationale: capability is a losing race for a solo builder; governance is a defensible niche.
2. **Not a chat product or messaging gateway.** No Telegram/WhatsApp/Discord adapters in v1 (Hermes's strength, our distraction). Enterprise entry points: CLI, CI, web console, API.
3. **Not opaque self-improvement.** Archon IS self-improving: skills degrade → variants spawn → best variant deploys. But all improvements are auditable, versionable, and optional per-organization. In governed mode (default), curator reviews before deployment. In autonomous mode, improvements deploy automatically but are fully logged and rollbackable. Rationale: enterprises need to see and control self-modification, not block it.
4. **Not a model host.** We route to models; we do not serve them. LiteLLM/vLLM/Bedrock/Azure handle serving.
5. **Not an agent-builder GUI.** No drag-and-drop workflow designer in v1. Config is code (YAML/TS), reviewable in PRs.
6. **Not platform-specific.** Archon runs on any Node.js 22.x runtime: developer workstation, Coder workspace, Docker, Kubernetes, or CI/CD. We do not add Coder-only (or Kubernetes-only) features; deployment is config-driven, agnostic.

## 4. Target Users & Personas

| Persona | Need | Buying trigger |
|---|---|---|
| **Platform / AI CoE engineer** (primary) | Deploy one runtime that satisfies security so teams can use agents | "Security blocked OpenClaw; give me an approved alternative" |
| **Security / AppSec engineer** | Default-deny, sandboxing, audit, prompt-injection containment | Reviews and must approve any agent rollout |
| **Compliance / risk officer** | Evidence bundles, policy versioning, EU AI Act / DORA mapping | Audit season; regulator questionnaire |
| **Developer (end user)** | Agent help on real repos without ticket-to-security every time | Wants Claude-Code-class productivity, sanctioned |
| **Engineering manager** | Visibility into what agents changed, approved by whom | Post-incident "what did the agent do?" |

## 5. User Stories

**Platform engineer**
- As a platform engineer, I want to define org-wide policies (blocked tools, data classes, repos, models) in versioned config so that every agent session inherits them automatically.
- As a platform engineer, I want to register approved tools with scoped permissions so that agents can only call what security has signed off.
- As a platform engineer, I want to route all model calls through our gateway (Azure OpenAI / LiteLLM / internal endpoint) so that no traffic leaves approved paths.

**Security engineer**
- As a security engineer, I want agents to run with no shell/network/filesystem access unless a policy explicitly grants a scoped capability, so that a prompt-injected agent cannot exfiltrate data.
- As a security engineer, I want every tool call classified (read/write/exec/network/comms) and every write-class action gated behind approval or policy, so that blast radius is bounded.
- As a security engineer, I want an immutable, tamper-evident audit log so that incident response can reconstruct any run.

**Developer**
- As a developer, I want to run `archon run "fix flaky test in payments-service"` and get a plan → gated execution → verified diff → PR, so that I get agent productivity inside the rules.
- As a developer, I want to see exactly which action is awaiting approval and why, so that gates feel predictable, not arbitrary.
- As a developer, I want repo-aware context (AGENTS.md, planning state, code search) so the agent doesn't rediscover the project every session.

**Compliance officer**
- As a compliance officer, I want to export a signed evidence bundle for any run (inputs, policy decisions, approvals, outputs, model+version) so that I can answer auditors without engineering help.
- As a compliance officer, I want policy changes themselves to be audited and versioned so that I can show which rules were in force on any date.

**Engineering manager**
- As an engineering manager, I want a dashboard of agent runs, approvals, rejections, and cost per team so that I can manage rollout and spend.

## 6. Requirements

### P0 — Must have (MVP cannot ship without)

| ID | Requirement | Acceptance criteria (abridged) |
|---|---|---|
| P0-1 | **Agent Session Runtime** — deterministic plan→act→verify loop with typed events, append-only session log (JSONL DAG), resumable sessions | Given a task, session produces plan entry, tool-call entries, verify entry; kill -9 mid-run → resume reconstructs state exactly |
| P0-2 | **Tool registry with capability classes** — every tool declares class (read/write/exec/network/comms) + scopes; unregistered tools cannot be called | Model requests unknown tool → structured denial logged; no bypass path exists |
| P0-3 | **Default-deny policy engine** — YAML simple rules by default, OPA via WASM for advanced evaluation, Cedar optional; decisions: allow / deny / require-approval | Empty policy file → all write/exec/network denied; policy eval result attached to every tool-call audit entry |
| P0-4 | **Approval gate** — write-class actions (file changes, PRs, Jira, email, deploy) pause the run and require human approval via CLI/web; timeout → deny | Pending approval blocks executor; approver identity + timestamp recorded; approval scoped to the specific action, not the session |
| P0-5 | **No unrestricted shell** — exec runs only in sandbox (container/microVM) with allowlisted commands, read-only mounts by default, no network by default | `curl`, `rm -rf`, arbitrary binaries denied by default; allowlist changes require policy change, not runtime flag |
| P0-6 | **Audit log** — append-only, hash-chained record of every prompt, response, tool call, policy decision, approval; export to JSON | Tamper with any entry → chain verification fails; `archon audit export <run-id>` produces complete bundle |
| P0-7 | **Model gateway** — provider adapters for Anthropic, OpenAI, Azure OpenAI, OpenAI-compatible (LiteLLM/vLLM/Ollama); per-org model allowlist; token/cost tracking | Switch provider via config only; disallowed model → denied at gateway; cost recorded per run |
| P0-8 | **Repo-aware context builder** — AGENTS.md/CLAUDE.md ingestion, file read tools, git-aware; context budget enforcement | Agent answers repo-specific question using only granted read scopes |
| P0-9 | **CLI** — `archon run`, `archon approve`, `archon audit`, `archon policy test` | Full happy path executable from terminal |
| P0-10 | **Plan → Act → Verify workflow** — plan artifact produced and persisted before execution; verification step (tests/checks) produces evidence artifact | Run without passing verification is marked `unverified` in audit; artifacts stored in repo (`.archon/`) or configured store |

### P1 — Should have (fast follow)

| ID | Requirement |
|---|---|
| P1-1 | Web console: run viewer, approval inbox, audit search, policy editor with dry-run |
| P1-2 | Replay engine: re-run recorded session against new model/policy; diff outcomes |
| P1-3 | Eval harness: scripted scenario suites, trajectory scoring, regression gates in CI |
| P1-4 | Identity integration: OIDC/SSO (Okta, Entra); role→policy mapping |
| P1-5 | Governed memory: proposed lessons/skills as PRs to a memory repo; curator is a human workflow, not a cron |
| P1-6 | Skill registry: signed, versioned SKILL.md-compatible skills; org allowlist; agentskills.io import with review step |
| P1-7 | MCP client with tool filtering: connect MCP servers but every MCP tool passes registry + policy like native tools |
| P1-8 | DLP hooks: regex/classifier-based redaction on context in and content out; secret scanning on diffs |
| P1-9 | Postgres audit/metadata store option (JSONL remains source format); pgvector semantic code context |
| P1-10 | GSD-style phase workflow packs: discuss/plan/execute/verify/validate commands with `.archon/planning/` state |
| P1-11 | Secret broker: tools reference secrets by handle; values injected at exec time, never in context/transcript/audit; session-scoped short-lived integration credentials |
| P1-12 | Observability: OpenTelemetry traces on the tool-call critical path; core metrics (denials, approval latency, policy false-positive rate, cost/session); SIEM export preserving hash-chain metadata |
| P1-13 | Gateway resilience & cost governance: ordered fallback chains, retry+circuit breaker, prompt caching, enforced per-org token/USD budgets, provider data-handling controls (zero-retention/no-training/DPA) |
| P1-14 | Data lifecycle & residency: configurable retention for episodic memory and content store; crypto-shredding erasure path reconciling GDPR/CCPA with the immutable audit chain; region pinning |
| P1-15 | Signing-key rotation & continuity: per-event `key_id`/`alg`, signed rotation checkpoints, transparency log, revocation windows; Ed25519 default, ML-DSA-65 (FIPS 204) opt-in |
| **P1-16** | **Autonomous agent spawning:** Coordinator agents spawn workers on eval failure, skill degradation, or task complexity. Explicit thresholds (success_rate < 70%, recursion_depth > 3). Spawning gated by policy (governed mode) or cost bounds (autonomous mode). |
| **P1-17** | **Multi-agent orchestration (Paperclip):** Coordinator/worker/sub-worker hierarchy. Shared context (episodic + semantic memory). Cost tracking per worker. Failure propagation and recovery. |
| **P1-18** | **Skill quality telemetry:** Track success_rate, latency (p50/p95/p99), cost_per_use, error categories per skill per hour. Variant generation triggered at configurable thresholds. |
| **P1-19** | **Dual-mode runtime configuration:** `execution_mode: governed | autonomous` config flag. Governed mode: all spawning + improvements require curator approval. Autonomous mode: spawning free, cost-bounded, failures escalate. |
| **P1-20** | **Dual policy files:** `policy-governed.yaml` (strict defaults) and `policy-autonomous.yaml` (relaxed defaults). Both user-editable. Mode selection loads appropriate policy. |
| **P1-21** | **Cost escalation & budgeting:** Per-run hard budgets (default $5/run in CI). Execution pauses at 80% budget. State checkpoint saved. Curator notified for approval/rollback decision. |
| **P1-22** | **ACID persistence:** SQLite for session state (agents, workers, metrics). `.jsonl` append-only audit log with hash-chaining. Atomic checkpoints per phase. Crash recovery from last checkpoint. |

### P2 — Future considerations (design for, don't build)

- Multi-agent orchestration (planner/worker delegation) under a single policy envelope
- External agent wrapping: run Claude Code / Codex / Pi as governed executors behind Archon's gate (ACP/RPC)
- OPA and Cedar as pluggable policy backends
- Kubernetes operator; per-session ephemeral pods; Kata/gVisor isolation classes
- Fine-grained data classification integration (Purview, BigID)
- SIEM export (Splunk/Sentinel), OpenTelemetry traces
- Policy packs marketplace (EU AI Act pack, SOC 2 pack, FS-regulated pack)

## 7. Success Metrics

**Leading (first 90 days post-launch)**
- Time-to-first-governed-run < 30 min (measured via telemetry opt-in + docs feedback)
- ≥ 500 stars in launch month; ≥ 50 Discord/discussion members
- ≥ 10 external issues/PRs from non-author contributors
- Demo completion rate: quickstart script success ≥ 90% on Linux/macOS

**Lagging (6–18 months)**
- 10k stars @ 6 months, 100k @ 12 months (see growth strategy for mechanism)
- ≥ 5 companies publicly deploying (logos/case studies)
- ≥ 3 policy packs contributed by community
- Referenced by ≥ 2 analyst/industry reports on agent governance

## 8. Open Questions

| Question | Owner | Blocking? |
|---|---|---|
| Wrap existing agents (Pi/Claude Code via RPC) in v1, or native loop only? | Architecture (see ADR-001) | No — native first, wrapping P2 |
| Cedar vs OPA vs custom YAML for policy v1? | Architecture (see ADR-003) | Yes — decided: YAML simple rules default, OPA via WASM advanced default, Cedar optional |
| License: Apache-2.0 vs AGPL vs BSL? | Founder + legal review | Yes — decided Apache-2.0; trademark policy tracked in 13-OSS-GROWTH-STRATEGY.md |
| Telemetry: opt-in anonymous usage stats acceptable to target buyers? | Founder | No — opt-in, documented, off by default |
| Company namespace vs personal GitHub org? | Founder | Yes before launch |

## 9. Timeline & Phasing

See 12-ROADMAP.md. Summary: MVP baseline in 3 weeks; post-MVP hardening and P1 across subsequent phases; launch moments engineered around MVP, web console, and eval/replay releases.

## 10. Risks

- **Building too much too early.** Mitigation: MVP is CLI + repo context + gateway + tool calling + approval gate + audit log. Nothing else.
- **Governance framed as friction.** Mitigation: DX-first gates (fast approve UX, policy dry-run, clear denial messages); market "safety that ships."
- **Big vendors add lockdown modes.** Mitigation: neutrality (multi-model, self-hosted, open source) is the moat vendors can't copy.
- **Solo-builder bus factor.** Mitigation: small surface area (Pi's lesson), boring tech, aggressive docs, early co-maintainers.
