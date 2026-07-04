# Ecosystem Research — Hermes Agent, Pi, GSD Pi

**Version:** 1.0  
**Last updated:** 2026-07-04

**Purpose:** Dissect the three reference projects for patterns worth adopting, patterns to adapt, and patterns to explicitly reject. Archon is not a clone of any of them; it is the enterprise-safe recombination.

**Method:** Public repos, official docs sites, DeepWiki architecture indexes, ecosystem lists, and third-party architecture write-ups, reviewed July 2026.

---

## 1. Hermes Agent (Nous Research)

### What it is
A self-improving autonomous personal agent — "the agent that grows with you." 134k+ GitHub stars; one of the fastest-starred OSS projects ever. Successor/migration path from OpenClaw.

### Architecture (five pillars)
1. **Memory** — agent-curated `user.md` + `memory.md`, periodic memory nudges, FTS5 full-text search across sessions with LLM summarization for cross-session recall, pluggable memory providers (Honcho dialectic user modeling, Hindsight, etc.).
2. **Skills** — autonomous skill creation after complex tasks (5+ tool calls), skills self-patch during use when outdated, agentskills.io-compatible portable skill format, an autonomous **Curator** that grades/consolidates/archives the skill library on a cron schedule.
3. **Soul** — SOUL.md personality/behavior definition.
4. **Crons** — built-in scheduler; unattended natural-language jobs delivered to any platform.
5. **Self-improving loop** — closed learning loop; a separate `hermes-agent-self-evolution` project applies DSPy + GEPA evolutionary prompt optimization over real execution traces.

Plus: 15–18 messaging platform gateways (Telegram, Slack, WhatsApp, Signal, Teams via plugin…), 6–7 execution backends (local, Docker, SSH, Daytona, Singularity, Modal, Vercel Sandbox), MCP client with tool filtering, profiles for multi-instance isolation, pluggable model providers with fallback chains, secret handling that writes tokens to a container env file rather than chat history.

### Why it won stars
Each pillar fixes a real failure mode of stateless agents (forgetting, re-learning, no persistence, no proactivity). Radical autonomy is the demo: it visibly gets smarter. Massive platform reach = massive audience surface. Vibrant ecosystem (awesome-lists, plugins, dashboards, mission-control fleet UIs).

### Enterprise verdict
The five pillars are exactly what enterprises fear:
- Autonomous skill creation + self-patching = **uncontrolled code/behavior change** with no review.
- Agent-curated memory = **ungoverned data accumulation** (PII, secrets, IP) outside retention policy.
- Cron autonomy = unattended privileged actions.
- Messaging-everywhere = data egress surface.
- Self-evolution loop = model behavior drift no CISO can attest to.

### Take / adapt / reject

| Adopt | Adapt | Reject (v1) |
|---|---|---|
| Skill file format compatibility (agentskills.io / SKILL.md) — ecosystem gravity | Memory: keep the concept, make every memory write a **reviewable proposal** (PR to a memory repo), never silent | Autonomous self-modification of skills/prompts |
| Multi-backend execution abstraction (local/Docker/…) → our sandbox driver interface | Curator: keep curation, make it a **human workflow with agent assistance**, not a cron | Autonomous curator on cron |
| Profiles → our workspace/tenant isolation concept | Cross-session recall: allowed, but scoped per workspace + retention policy + searchable audit | Messaging gateways (18 platforms) — enterprise entry points are CLI/CI/API/web |
| Secrets-never-in-transcript pattern | Cron: only for pre-approved, policy-bound scheduled runs | Soul/personality layer |
| Fallback provider chains | Self-evolution: reframe as offline **eval-driven prompt optimization with human sign-off** | Any silent learning loop |

---

## 2. Pi (badlogic / earendil-works, pi-mono)

### What it is
A minimal, self-extensible agent toolkit by Mario Zechner (libGDX creator), born from frustration with Claude Code's complexity. Powers OpenClaw. Three-layer TypeScript monorepo with build-enforced layering:

- **pi-ai** — unified multi-provider LLM API. Insight: every provider speaks one of ~4 wire protocols; normalize those instead of N adapters. 300+ model catalog auto-generated from models.dev/OpenRouter metadata. Auth via API key or subscription OAuth; cost tracking built in.
- **pi-agent-core** — the agent runtime: `agentLoop()` state machine, `AgentContext` (system prompt + tools + messages) as plain JSON, concurrent/serial tool execution with **pre/post hooks** (`beforeToolCall`/`afterToolCall`), steering + follow-up message queues, and a higher-level **AgentHarness**: session persistence, resource loading (skills, prompt templates), phase-based mutual exclusion (`AgentHarnessPhase`), typed event stream for observability, hooks for mutation (`before_agent_start`, `provider_request` header patching).
- **pi-coding-agent** — CLI on top: four default tools (read, write, edit, bash), four modes (interactive TUI, print, **RPC over stdio**, SDK), extensions loaded via jiti (runtime TS, hot-reload), skills, prompt templates, themes, packages; project trust model for project-local config.

**Session format:** append-only JSONL **DAG** — every entry has `id` + optional `parentId`; branching moves a leaf pointer. Save points after each assistant turn + tool results.

**Security posture (their own words, paraphrased):** Pi has **no built-in permission system**; it runs with the launching user's permissions; if you need boundaries, containerize it (documented patterns: micro-VM extension, devcontainers, etc.). Supply-chain hygiene is strong: shrinkwrap, `--ignore-scripts`, audit CI, lifecycle-script allowlist.

### Why it won mindshare
Small, inspectable, end-to-end readable. Strict layering enforced by build. Plain-JSON state that persists anywhere. Hooks that make it embeddable — teams choose pi-agent-core precisely because it is "just the agent turn" under their own durable orchestration.

### Enterprise verdict
Best-in-class runtime skeleton; deliberately zero governance. The gap between "containerize it yourself" and what a bank needs is Archon's entire market.

### Take / adapt / reject

| Adopt | Adapt | Reject (v1) |
|---|---|---|
| Layered monorepo with build-enforced dependency direction | AgentHarness hook points → our **mandatory policy interception points** (in Pi hooks are optional extensions; in Archon the gate is non-bypassable core) | "Run with user's permissions" default |
| JSONL append-only session DAG with branching + save points | Extension system: keep, but extensions are **signed + allowlisted**, and cannot disable policy/audit | Hot-reloading arbitrary project-local TS in untrusted repos |
| 4-wire-protocol provider normalization + generated model catalog | RPC/stdio mode → our external-agent wrapping interface (P2) | Bash as a default tool |
| Plain-JSON AgentContext (trivially persistable, replayable) | Trust model: expand from "trust this folder" to identity+role+workspace | Subscription-OAuth auth flows (enterprise = API/gateway creds) |
| Supply-chain hygiene playbook (shrinkwrap, ignore-scripts, audit CI) | Skills/prompt-template loading with sourced precedence | — |
| beforeToolCall/afterToolCall hook signature (familiar to ecosystem) | | |

---

## 3. GSD Pi / pi-gsd (Get-Shit-Done ecosystem)

### What it is
Structured software-delivery layered on agents. Two strands:
- **pi-gsd** (Pi extension): six-step phase lifecycle — new-project → discuss-phase → plan-phase → execute-phase → verify-work → validate-phase → complete-milestone — via slash commands, specialized subagents, hooks, model profiles per phase. All state in a **git-committed `.planning/` directory** (STATE.md, PROJECT.md, REQUIREMENTS.md, ROADMAP.md, per-phase CONTEXT/RESEARCH/PLAN/SUMMARY/VERIFICATION). v2 adds WXP, an XML preprocessing engine that runs shell/conditionals **before** the LLM sees the message, injecting clean data with zero setup tool calls.
- **GSD Pi** (open-gsd): a full local-first coding agent: milestones → slices → tasks, auto mode state machine (plan, implement, verify, advance), **git-worktree isolation** for implementation, local DB with **markdown projections** for human review, multi-provider routing including external CLI providers (Claude Code, Cursor), CI-parity verify commands (`verify:fast/pr/merge`).

### Core insights
- Context rot and scaling complexity are workflow problems, not model problems. Fix: phases with atomic execution boundaries, **fresh context per executor**, persistent file state that survives resets.
- Verification as a first-class phase producing **evidence artifacts**, not vibes.
- Repo as the system boundary; git as the durable, reviewable state layer.
- Model profiles per phase (cheap model for research, strong model for implementation).

### Enterprise verdict
Closest philosophical ancestor. "Plans, evidence, and state as reviewable artifacts in the repo" is already 60% of an audit story. Missing: identity, policy, permissions, sandboxing, tamper-evidence, org-level controls.

### Take / adapt / reject

| Adopt | Adapt | Reject (v1) |
|---|---|---|
| Phase lifecycle: discuss → plan → execute → verify → validate | `.planning/` → `.archon/` with the same artifact set **plus** policy snapshot + approval records per phase | Auto-advance across phases without gate checks |
| Git-committed planning state; markdown projections of DB state | Worktree isolation → default execution workspace inside the sandbox | XML/WXP preprocessing DSL (clever, heavy; use plain hooks) |
| Fresh-context executors per phase | Model profiles per phase → policy-controlled model routing (gateway decides, not the agent) | External CLI providers as executors (P2, behind gate) |
| Verification evidence artifacts (VERIFICATION.md, reports) | Gate checks → merge with our approval gate: phase transitions can require human sign-off by policy | |
| CI-parity verify commands | Milestone/slice/task decomposition schema | |

---

## 4. Synthesis — the Archon recombination

| Layer | Source of the pattern | Archon's change |
|---|---|---|
| Agent loop + session DAG + hooks | Pi | Hooks become mandatory policy interception points |
| Provider abstraction + catalog + cost | Pi (pi-ai) | Add org allowlists, routing policy, budget enforcement |
| Phase workflow + repo artifacts + verification | GSD | Add policy snapshots + approvals to every artifact |
| Skills/memory that compound | Hermes | Everything becomes a reviewed, versioned, signed proposal |
| Execution backends | Hermes | Collapse to sandbox drivers with default-deny capabilities |
| Ecosystem formats | Hermes/Pi (SKILL.md, agentskills.io, AGENTS.md) | Compatible import, gated activation |

**The one-sentence differentiator:** everything the reference projects made *optional or autonomous*, Archon makes *mandatory and governed* — and that inversion is the product.

## 5. Competitive adjacents (watchlist)

- Vendor lockdown modes (OpenAI enterprise security modes, Claude Code managed policies) — validate the pain, are single-vendor.
- LiteLLM — gateway only, no agent runtime, no tool governance. Complementary; integrate as provider.
- OPA/Cedar — policy engines without agent semantics. Pluggable backends later.
- Superpowers / pi-task-workflow — methodology layers; potential workflow packs on Archon.
- Microsoft AGT — governance-focused SDK and policy formats; monitor for interoperability opportunities and overlap in enterprise governance narratives.
- LangGraph et al. — orchestration frameworks for builders, not governed runtimes for enterprises; note the documented pattern of teams putting durable orchestration *above* pi-agent-core — Archon should be embeddable the same way.
