# Archon — System Architecture

**Version:** 1.1  
**Status:** RFC → Approved  
**Last Updated:** 2026-07-04

---

## 1. Design Principles

**P1 — Stateless kernel.** The policy engine is stateless: every tool call evaluation carries its own full context. Enables horizontal scaling, sidecar deployment, and deterministic replay.

**P2 — Fail-closed.** If any security component is unavailable (policy engine, audit store, identity service), the session pauses rather than proceeds. Availability trades against security, not the reverse.

**P3 — Governance is not a wrapper.** Policy evaluation, identity, and audit are in the critical path of every tool call — not middleware that can be bypassed.

**P4 — Layered architecture with clean interfaces.** Each layer depends only on the layer below it. Extensions and integrations operate via well-defined contracts, never via internal coupling.

**P5 — Repo as system boundary.** The repository is the canonical state boundary for SDLC sessions. `.archon/` directory in git is the source of truth for plan, verification, and task state — survives context resets.

**P6 — Model agnosticism.** No architectural decision privileges any LLM provider. LiteLLM is the adapter layer; the harness is provider-neutral above it.

---

## 2. System Layers

```
┌─────────────────────────────────────────────────────────────────────┐
│                         Interface Layer                             │
│  CLI (Ink/React TUI)  │  Web UI  │  VSCode Extension  │  API/SDK   │
├─────────────────────────────────────────────────────────────────────┤
│                       Workflow Layer                                │
│  SDLC Phases   │  Slash Commands  │  Auto-Mode Orchestrator        │
├─────────────────────────────────────────────────────────────────────┤
│                      Governance Layer                               │
│  Policy Engine │  Identity/RBAC  │  Approval Gates  │  Audit Trail │
├─────────────────────────────────────────────────────────────────────┤
│                       Agent Core Layer                              │
│  Session Runtime │  Context Builder │  Planner │  Tool Router      │
├─────────────────────────────────────────────────────────────────────┤
│                       Execution Layer                               │
│  Tool Executor │  Sandbox (rings) │  Verifier │  Memory/Skills     │
├─────────────────────────────────────────────────────────────────────┤
│                      Persistence Layer                              │
│  SQLite (local) │  PostgreSQL (server) │  pgvector │  Git state    │
├─────────────────────────────────────────────────────────────────────┤
│                      Integration Layer                              │
│  LiteLLM / Model Gateway  │  MCP Server  │  GitHub / Jira / Slack  │
└─────────────────────────────────────────────────────────────────────┘
```

**P7 — Cross-cutting planes.** Three concerns span every layer rather than living in one:

- **Observability plane** — OpenTelemetry traces and metrics wrap the tool-call critical path; audit events carry trace IDs; streams export to SIEM (Splunk/Sentinel/Elastic) with hash-chain metadata preserved so the SIEM copy is independently verifiable.
- **Secrets plane** — a secret broker resolves `secret://` handles into tool process environments at execution time and mints short-lived, session-scoped integration credentials. Values never enter context, transcript, or audit payloads (only handles are logged).
- **Resilience plane** — the gateway adds ordered fallback chains, jittered retry, and per-provider circuit breakers; sagas provide compensation on partial failure; sessions checkpoint for crash recovery.

**Governed scheduler (optional).** A policy-bound scheduler runs pre-approved, non-interactive sessions (the governed reframing of Hermes crons): each scheduled run executes under a named policy, cannot exceed the approvals granted at scheduling time, and emits to the same audit chain. There is no autonomous, self-directed cron.

---

## 3. Core Component Design

### 3.1 Agent Session Runtime

The `AgentSessionRuntime` (ASR) is the central orchestrator. Every other component is a dependency of ASR; nothing bypasses it.

```typescript
interface AgentSessionRuntime {
  // Lifecycle
  start(config: SessionConfig): Promise<Session>
  pause(sessionId: string): Promise<void>
  resume(sessionId: string): Promise<Session>
  terminate(sessionId: string, reason: string): Promise<void>

  // Core loop
  processUserMessage(sessionId: string, message: string): AsyncIterable<SessionEvent>

  // State
  getSession(sessionId: string): Promise<Session>
  getSessionHistory(sessionId: string): Promise<Message[]>
}
```

**Session lifecycle:**
```
CREATED → IDENTITY_CHECK → POLICY_LOADED → CONTEXT_BUILT
    → ACTIVE ←──── tool calls, approvals ─────┐
         │                                      │
    PAUSED (approval waiting / policy blocked)──┘
         │
    TERMINATED (user, timeout, kill switch)
         │
    ARCHIVED (audit finalized, replay available)
```

### 3.2 Policy Engine

The policy engine is a stateless, fail-closed evaluation kernel. It intercepts every tool call and every significant agent action before execution.

```
Tool Call Request
      │
      ▼
┌─────────────────────────────────────────────────────┐
│                  PolicyEngine.evaluate()             │
│                                                     │
│  1. Deserialize PolicyRequest                       │
│  2. Load active policy bundle (versioned, cached)   │
│  3. Semantic intent classification                  │
│     (detects goal hijacking, prompt injection)      │
│  4. Data sensitivity scan (PII, credentials)        │
│  5. Rule evaluation (YAML / OPA Rego / Cedar)       │
│  6. RBAC check (user role vs action)                │
│  7. Rate limit check                                │
│  8. Build PolicyDecision                            │
│  9. Emit to audit stream (async, non-blocking)      │
│ 10. Return decision                                 │
└─────────────────────────────────────────────────────┘
      │
      ▼
 PolicyDecision:
   ALLOW → Tool executes
   DENY  → PolicyDenied error returned to agent
   REQUIRE_APPROVAL → Approval gate triggered
   REQUIRE_HUMAN_LOOP → Session paused, human notified
```

**Policy decision record (logged to audit store):**
```json
{
  "id": "pd_01HX...",
  "session_id": "sess_01HX...",
  "timestamp": "2026-07-04T10:23:45.123Z",
  "action": {
    "type": "write",
    "tool": "file_write",
    "path": "/workspace/src/auth.ts",
    "content_hash": "sha256:abc123..."
  },
  "policy_version": "2026-07-01-finserv-v3",
  "matched_rule": "require-approval-file-write",
  "decision": "REQUIRE_APPROVAL",
  "user_id": "praveen@org.com",
  "agent_id": "agent_coding_v1",
  "role": "developer",
  "latency_us": 87,
  "signature": "ed25519:base64..."
}
```

### 3.3 Context Builder

The context builder assembles the LLM context for each turn. It is repo-aware and applies lazy skill loading (Pi pattern) to minimize token cost.

```
Repository Root
      │
      ├── Project Summary (ARCHON.md or README, first 500 tokens)
      ├── Current File Context (files mentioned or opened, up to N tokens)
      ├── Git State (branch, recent commits, modified files)
      ├── Session Plan (.archon/plan/current.md if in SDLC mode)
      ├── Working Memory (accumulated this session)
      ├── Semantic Memory (pgvector similarity to current task, top-K)
      └── Skills (lazy: single-line stub per skill; full payload on demand)

Total context budget enforced: configurable, default 60% of provider max
```

**Lazy skill loading (Pi pattern applied to enterprise):**
```
System context (always loaded):
  - archon: [coding-v1] [documentation-v1] [incident-v1]   ← 1 line per skill

On task match → skill payload loads:
  - archon: [coding-v1 LOADED: 1,200 tokens]
```

Skills not used in a session = zero context cost. Skill matching uses semantic similarity against task description.

### 3.4 Tool Router

The tool router dispatches tool calls after policy evaluation. It maintains a tool registry per session, scoped to the active policy.

```typescript
interface ToolRegistry {
  register(tool: Tool): void
  resolve(name: string, sessionPolicy: Policy): Tool | PolicyDenied
  list(sessionPolicy: Policy): Tool[]  // returns only permitted tools
}

interface Tool {
  name: string
  description: string
  schema: JSONSchema
  execute(params: unknown, context: ExecutionContext): Promise<ToolResult>
  category: 'read' | 'write' | 'network' | 'exec' | 'integration'
  defaultRing: ExecutionRing  // privilege level
}
```

**Built-in tool categories and default permissions:**
```
READ    (ring 3, always allowed): file_read, repo_search, memory_search
WRITE   (ring 2, approval gate): file_write, file_edit, git_commit
EXEC    (ring 1, explicit allowlist): bash (restricted), test_runner
NETWORK (ring 1, blocklist by default): http (allowlist only)
INTEGRATION (ring 2, approval gate): github_pr, jira_update, slack_send, email_send
ADMIN   (ring 0, disabled by default): shell_unrestricted, env_access
```

### 3.5 Execution Rings (Privilege Model)

Borrowed from CPU privilege rings, adapted for agent execution:

```
Ring 0 — KERNEL  : Archon internal only. No agent access.
Ring 1 — SYSTEM  : Explicit allowlist required. Audit + approval mandatory.
Ring 2 — USER    : Policy check + approval gate. Default for writes/integrations.
Ring 3 — APP     : Policy check only. Default for reads and searches.
```

Each tool declares its minimum ring. Policy can elevate ring requirements but never lower them below the tool's declared minimum.

### 3.6 Approval Gate

```
Tool call requires approval
          │
          ▼
   ApprovalGate.request()
          │
    ┌─────┴──────────────────────────────┐
    │                                    │
  CLI Mode                          Server Mode
  (inline diff)                   (webhook + web UI)
    │                                    │
    ├── Display diff to user         ├── Notify via Slack/Teams
    ├── await y/n/edit               ├── Web UI review link
    └── timeout (default: 30min)     └── timeout (configurable)
                │
          ┌─────┴──────┐
          │            │
       APPROVED     REJECTED
          │            │
    Execute tool   Return rejection
    Log approval   to agent
    Continue       Agent re-plans
```

**Approval record:**
```json
{
  "id": "appr_01HX...",
  "session_id": "sess_01HX...",
  "policy_decision_id": "pd_01HX...",
  "approver_id": "praveen@org.com",
  "action": "APPROVED",
  "diff_hash": "sha256:abc...",
  "timestamp": "2026-07-04T10:25:12.000Z",
  "latency_seconds": 87,
  "signature": "ed25519:base64..."
}
```

### 3.7 Audit Trail

The audit trail is the system of record for all agent actions. It is append-only, Ed25519 signed, and SHA-256 hash-chained.

```
Event N-1 hash ──► Event N ──► hash(Event N) ──► Event N+1
                    │
                    ├── session_id
                    ├── event_type (TOOL_CALL, POLICY_DECISION, APPROVAL, etc.)
                    ├── payload (JSON)
                    ├── timestamp (microseconds, monotonic)
                    ├── actor_id (user or agent)
                    ├── prev_hash (SHA-256 of Event N-1)
                    └── signature (Ed25519 over all above fields)
```

**Audit event types:**
- `SESSION_START` / `SESSION_END` / `SESSION_PAUSE` / `SESSION_RESUME`
- `CONTEXT_BUILT` (token counts, sources used)
- `LLM_REQUEST` / `LLM_RESPONSE` (prompt hash, model, token usage)
- `TOOL_CALL_REQUESTED` / `TOOL_CALL_PERMITTED` / `TOOL_CALL_DENIED`
- `APPROVAL_REQUESTED` / `APPROVAL_GRANTED` / `APPROVAL_REJECTED` / `APPROVAL_TIMEOUT`
- `SKILL_LOADED` / `SKILL_REJECTED` (provenance failure)
- `MEMORY_READ` / `MEMORY_WRITE`
- `POLICY_DECISION` (full decision record)
- `KILL_SWITCH_TRIGGERED`

### 3.8 Memory Architecture

Three-tier memory system:

```
┌─────────────────────────────────────────────────────┐
│                 Working Memory                      │
│  In-session accumulation. Cleared on session end.   │
│  Storage: in-process (TypeScript Map)               │
│  Capacity: up to 20% of context budget              │
└────────────────────────┬────────────────────────────┘
                         │ (session end: consolidate)
┌────────────────────────▼────────────────────────────┐
│                 Semantic Memory                     │
│  Cross-session knowledge. Similarity search.        │
│  Storage: pgvector (server) / sqlite-vec (local)    │
│  Indexed: task outcomes, decisions, solutions       │
│  Retrieval: top-K nearest neighbors to current task │
└────────────────────────┬────────────────────────────┘
                         │
┌────────────────────────▼────────────────────────────┐
│                 Episodic Memory                     │
│  Full session history. Full-text search.            │
│  Storage: PostgreSQL (server) / SQLite FTS5 (local) │
│  Retention: configurable (default: 90 days)         │
│  Searchable: by session ID, date, task, actor       │
└─────────────────────────────────────────────────────┘
```

**Skill system (separate from memory):**
```
Skills = reusable capability packages
├── Stored as Markdown files with YAML front matter
├── Signed with Ed25519 (agent identity key)
├── Loaded lazily (1-line stub in context until invoked)
├── Curated: auto-review queue + human promotion
└── Org registry: signed skills shareable across the org
```

---

## 4. Data Flow: Tool Call Critical Path

This is the hottest path in Archon. Every LLM tool call traverses it.

```
LLM emits tool_call JSON
          │
          ▼ (1) deserialize + validate schema
    ToolRouter.resolve(name, policy)
          │
          ▼ (2) policy pre-check (< 0.1ms p99)
    PolicyEngine.evaluate(PolicyRequest)
          │
    ┌─────┴──────────────┐
    │                    │
  ALLOW              DENY / REQUIRE_APPROVAL
    │                    │
    │              ┌─────┴─────────────────┐
    │              │                       │
    │           DENY                REQUIRE_APPROVAL
    │           Return              ApprovalGate.request()
    │           PolicyDenied         (may pause session)
    │
    ▼ (3) emit audit event (async, non-blocking)
    AuditStore.append(TOOL_CALL_PERMITTED)
          │
          ▼ (4) execute in appropriate ring
    Executor.execute(tool, params, ring)
          │
          ▼ (5) capture result
    ToolResult { content, metadata, duration }
          │
          ▼ (6) emit audit event
    AuditStore.append(TOOL_CALL_COMPLETED)
          │
          ▼ (7) return to LLM
    { role: "tool", content: result.content }
```

**Total overhead target:** <10ms p99 (policy + audit emit, excluding tool execution)

---

## 5. SDLC Workflow State Machine

```
                    ┌─────────────────────────────┐
                    │          IDLE                │
                    │   (waiting for task input)   │
                    └────────────┬────────────────┘
                                 │ /plan <task>
                                 ▼
                    ┌─────────────────────────────┐
                    │         DISCUSS              │
                    │  Clarify requirements,       │
                    │  resolve ambiguity           │
                    └────────────┬────────────────┘
                                 │ /plan confirmed
                                 ▼
                    ┌─────────────────────────────┐
                    │           PLAN               │
                    │  Generate task plan,         │
                    │  write .archon/plan/         │
                    │  Estimate file changes       │
                    └────────────┬────────────────┘
                                 │ human reviews plan
                                 ▼
                    ┌─────────────────────────────┐
         ┌──────────│         EXECUTE              │◄──────────┐
         │          │  Tool calls (policy-gated)  │           │
         │          │  Approval gates on writes   │           │
         │          └────────────┬────────────────┘           │
         │                       │                            │
         │          ┌────────────▼────────────────┐           │
         │          │          VERIFY              │           │
         │          │  Run configured checks       │           │
         │          │  (test, lint, type-check)    │           │
         │          └────────────┬────────────────┘           │
         │                       │                            │
         │                 ┌─────┴───────┐                    │
         │                 │             │                    │
         │            PASS           FAIL                    │
         │                 │             │                    │
         │                 ▼             └────────────────────┘
         │          ┌─────────────────────────────┐
         │          │          AUDIT               │
         │          │  Session replay available    │
         │          │  Human reviews diff + log    │
         │          └────────────┬────────────────┘
         │                       │ approved
         │                       ▼
         │          ┌─────────────────────────────┐
         │          │          MERGE               │
         │          │  Atomic git commit           │
         │          │  PR creation (approval gate) │
         └──────────└─────────────────────────────┘
                      next slice or task complete

Terminal phase mapping: after final merge, the runtime transitions to `COMPLETE` (see `SDLCPhase` in TECH-SPEC).
```

---

## 6. Deployment Topologies

### 6.1 Local Developer Mode

```
Developer Workstation
├── archon CLI (npm package)
├── SQLite (session state + FTS5 episodic memory)
├── sqlite-vec (semantic memory)
├── Policy YAML (local file or ~/.archon/policies/)
└── LiteLLM → external LLM provider API
```

### 6.2 Team Server Mode

```
Enterprise Network
├── archon-server (Node.js, containerized)
│   ├── Policy server (central policy bundle serving)
│   ├── Audit store (PostgreSQL, append-only)
│   ├── Semantic memory (pgvector)
│   └── Approval notification (Slack/Teams webhook)
│
├── Per-developer: archon CLI → archon-server (mTLS)
│   └── Local tool execution in user process
│
└── LiteLLM Gateway → Azure OpenAI / Anthropic / Gemini
```

### 6.3 Kubernetes / Enterprise

```
Kubernetes Cluster (AKS / EKS / GKE)
├── archon-server Deployment (3+ replicas, HPA)
├── policy-engine Sidecar (stateless, per-pod)
├── PostgreSQL StatefulSet (or managed: Azure DB / RDS)
├── pgvector extension
├── LiteLLM Deployment (model gateway)
├── Ingress (mTLS, OAuth2 proxy)
└── Helm chart: archon/archon-runtime
```

```yaml
# values.yaml (Helm)
archon:
  replicas: 3
  policy:
    engine: opa                           # opa | cedar | yaml
    url: https://policy.internal/archon
  audit:
    store: postgres
    retention_days: 90
    signing_key_secret: archon-ed25519-key
  gateway:
    provider: litellm
    url: https://litellm.internal
  auth:
    oidc_issuer: https://login.microsoftonline.com/tenant-id
    rbac_enabled: true
```

---

### 6.4 High Availability & Disaster Recovery

- **Stateless server replicas** (P1) behind the gateway autoscale (HPA); no session affinity required because session state lives in Postgres + git, not in memory.
- **Audit durability:** append-only partitions are backed up continuously (WAL archiving / PITR); the transparency log of signing keys is replicated separately so audit can be verified even if the primary store is lost.
- **RPO/RTO targets:** audit store RPO ≤ 5 min (PITR), RTO ≤ 30 min (managed DB failover); policy bundles are cached in Redis and reloadable from a signed source of truth.
- **Fail-closed on dependency loss** (P2): if policy engine, audit store, or identity is unreachable, sessions pause rather than proceed.
- **Backups are tested:** restore drills are part of the release checklist; crypto-shredding key stores are backed up with the same rigor as the KMS/HSM.

## 7. Package Structure (Monorepo)

```
archon/
├── packages/
│   ├── @archon/core             # AgentSessionRuntime, session lifecycle
│   ├── @archon/policy          # PolicyEngine, YAML/OPA/Cedar evaluators
│   ├── @archon/identity        # RBAC, OIDC, API key auth
│   ├── @archon/audit           # AuditStore, Ed25519 signing, hash chain
│   ├── @archon/tool-router     # ToolRegistry, execution rings, dispatch
│   ├── @archon/context         # ContextBuilder, repo-aware RAG
│   ├── @archon/memory          # WorkingMemory, SemanticMemory, EpisodicMemory
│   ├── @archon/skills          # Skill loading, signing, curator
│   ├── @archon/workflow        # SDLC phases, slash commands, auto-mode
│   ├── @archon/approval        # ApprovalGate, notification adapters
│   ├── @archon/gateway         # LiteLLM adapter, provider abstraction, resilience/budget
│   ├── @archon/secrets         # Secret broker, scoped-credential minting, DLP redaction
│   ├── @archon/mcp             # Governed MCP client (import → registry → policy)
│   ├── @archon/telemetry       # OpenTelemetry traces/metrics, SIEM export
│   ├── @archon/scheduler       # Policy-bound scheduled runs (governed cron)
│   ├── @archon/cli             # CLI (Ink/React TUI), commands
│   ├── @archon/server          # archon-server, REST API, WebSocket
│   └── @archon/sdk             # TypeScript SDK for embedding Archon
│
├── packages/@archon/tool-router/tools/
│   ├── read/                   # Built-in: file read
│   ├── write/                  # Built-in: file write (ring 2)
│   ├── edit/                   # Built-in: file edit (ring 2)
│   ├── bash/                   # Built-in: restricted bash (ring 1)
│   ├── search/                 # Built-in: repo search (ring 3)
│   ├── github/                 # Integration: PR, issues (ring 2)
│   ├── jira/                   # Integration: tickets (ring 2)
│   └── slack/                  # Integration: messages (ring 2)
│
├── policies/
│   ├── default.yaml            # Sensible defaults
│   ├── finserv.yaml            # Financial services template
│   ├── healthcare.yaml         # HIPAA-aligned template
│   └── government.yaml        # High-security template
│
├── skills/
│   ├── coding/                 # Code generation, refactoring
│   ├── documentation/          # Docs generation, ADRs
│   ├── testing/                # Test generation, TDD
│   ├── incident/               # Incident analysis, postmortem
│   └── sdlc/                   # Planning, task decomposition
│
├── docs/
│   ├── PRD.md
│   ├── ARCHITECTURE.md
│   ├── TECH-SPEC.md
│   ├── SECURITY.md
│   ├── ROADMAP.md
│   └── adr/                    # Architecture Decision Records
│
├── helm/                       # Kubernetes Helm chart
├── docker/                     # Dockerfiles
└── examples/                   # Integration examples
```

---

## 8. Key Architecture Decisions

| Decision | Choice | Rationale |
|---|---|---|
| Runtime language | TypeScript (Node.js) | Follows Pi/GSD Pi proven pattern; vast npm ecosystem; Ink TUI available |
| Policy language | YAML (default) + OPA Rego (advanced) | YAML for 80% use cases; OPA for complex RBAC/ABAC |
| Audit signing | Ed25519 (`@noble/ed25519`) | Fast, compact signatures; zero dependencies in TypeScript; quantum-upgrade path via ML-DSA |
| Local storage | SQLite + sqlite-vec | Zero-dependency local mode; pgvector-compatible API |
| Server storage | PostgreSQL + pgvector | Enterprise-grade; mTLS; managed cloud options on every major provider |
| Model gateway | LiteLLM | Provider-neutral; proven at scale; supports Azure OpenAI, Anthropic, Gemini, local |
| Policy engine | OPA via WASM | CNCF graduated; in-process deterministic evaluation; YAML simple rules default, OPA/Rego advanced, Cedar optional |
| Architecture | Monorepo (npm workspaces) | Follows Pi/GSD Pi pattern; simplifies cross-package changes; single CI |

Full ADRs in `ADR-001-agent-session-runtime-as-foundation.md` and `ADR-002-to-005-key-decisions.md`.

---

*Document owner: Archon Core Team | Architecture review cadence: quarterly*
