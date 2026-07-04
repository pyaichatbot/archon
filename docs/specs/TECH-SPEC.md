# Archon — Technical Specification

**Version:** 1.1  
**Last Updated:** 2026-07-04

---

## 1. Technology Stack

### 1.1 Core Runtime

| Component | Technology | Version | Rationale |
|---|---|---|---|
| Runtime | Node.js | 22.x LTS | Pi/GSD Pi proven; Ink TUI; broad npm ecosystem |
| Language | TypeScript | 5.5+ | Type safety, inference, native Node compat |
| CLI framework | Ink (React) | 5.x | Rich TUI; proven in Pi and Claude Code |
| Monorepo | npm workspaces | — | Consistent with Pi architecture |
| Build | esbuild | latest | Fast bundling; ESM output |
| Test | Vitest | 2.x | Fast, ESM-native (GSD Pi uses Vitest) |
| Lint | ESLint (strict) | 9.x | No `any`; consistent with Pi codestyle |

### 1.2 Policy Engine

| Component | Technology | Rationale |
|---|---|---|
| YAML policy | js-yaml + custom evaluator | Zero-dependency simple rules |
| OPA Rego | @open-policy-agent/opa-wasm | WASM: in-process, <0.1ms p99 |
| Cedar | @cedar-policy/cedar-wasm | AWS Cedar, relationship-based policies |

### 1.3 Cryptography

| Primitive | Library | Rationale |
|---|---|---|
| Ed25519 signing | @noble/ed25519 | Audited, zero dependencies, fast |
| SHA-256 hashing | Node.js crypto (built-in) | No external dep |
| AES-GCM encryption | Node.js crypto (built-in) | For at-rest secrets |
| Key derivation | @noble/hashes (HKDF) | Deterministic key derivation |

### 1.4 Storage

| Mode | Store | Schema | Deployment |
|---|---|---|---|
| Local (dev) | SQLite 3.45+ | Single file: `~/.archon/archon.db` | Developer workstation, Coder workspace, Docker container |
| Local semantic | sqlite-vec | Embedded vector search (successor to the now-deprecated sqlite-vss; C, no deps, WASM-capable) | Included in local mode |
| Server audit | PostgreSQL 16+ | Append-only, partitioned by month | Production server (Kubernetes, VMs) |
| Server semantic | pgvector 0.7+ | HNSW index; embedding dimension matches configured embedding model | Production server |
| Server cache | Redis 7.x | Policy bundle cache, session tokens | Production server |

**Deployment scenarios:**
- **Developer workstation** (macOS/Linux/Windows WSL): Local mode, SQLite, interactive CLI
- **Coder workspace**: Local mode (containerized), SQLite, CLI access via terminal within Coder
- **Docker container**: Local or server mode, mounts or PostgreSQL backend
- **Kubernetes (production)**: Server mode with PostgreSQL, pgvector, Redis; Helm chart provided (week 16)

> **Vector dimension.** The semantic-memory embedding dimension is not hard-coded to 1536. It is bound to the configured embedding model at deploy time (e.g. 1536 for `text-embedding-3-small`, 3072 for `text-embedding-3-large`, 1024 for many local models). Changing embedding models requires a re-embed migration; mixed-dimension rows in one namespace are rejected.

### 1.5 Model Gateway

| Component | Technology | Rationale |
|---|---|---|
| Gateway | LiteLLM 1.x | Provider-neutral; Azure OAI / Anthropic / Gemini / Bedrock / local (vLLM, Ollama) |
| Fallback | Built-in adapter | Direct provider SDKs as fallback if LiteLLM unavailable |
| Embedding | LiteLLM + configurable model | Default `text-embedding-3-small`; configurable per org (dimension binds to model, see §1.4) |
| Resilience | Built-in | Ordered fallback chains, retry with jittered backoff, per-provider circuit breaker, prompt caching, per-org token/cost budget enforcement (see §2.7) |

### 1.6 Server Mode

| Component | Technology |
|---|---|
| API server | Fastify 5.x (TypeScript) |
| WebSocket | Fastify + ws |
| Auth | @fastify/oauth2 (OIDC) |
| Rate limiting | @fastify/rate-limit |
| Helm chart | Helm 3.x |
| Container | Docker (Node 22-alpine base) |

---

## 2. TypeScript Interfaces (Core)

### 2.1 Session

```typescript
interface Session {
  id: string                        // "sess_01HX..." (ULID)
  userId: string                    // Authenticated user ID
  agentId: string                   // "coding-v1", "documentation-v1", etc.
  status: SessionStatus
  policyVersion: string             // Policy bundle version hash
  contextBudget: number             // Max tokens for context
  workdir: string                   // Absolute path to workspace
  gitWorktree?: string              // For isolated slice execution
  createdAt: Date
  updatedAt: Date
  terminatedAt?: Date
  metadata: Record<string, unknown>
}

type SessionStatus =
  | 'created'
  | 'active'
  | 'paused'        // Waiting for approval or human input
  | 'terminated'
  | 'archived'

interface SessionConfig {
  agentId: string
  policyPath?: string              // Local policy file
  policyUrl?: string               // Remote policy server
  workdir: string
  model: ModelConfig
  tools: ToolConfig
  workflow?: WorkflowMode          // 'sdlc' | 'freeform'
  approvals: ApprovalConfig
}

interface ModelConfig {
  // `gateway` is how the call is routed; `provider` is the upstream vendor.
  // Illustrative model IDs only — the org allowlist defines what is actually permitted.
  gateway: 'litellm' | 'direct'
  provider: 'anthropic' | 'openai' | 'azure' | 'gemini' | 'bedrock' | 'openai_compatible'
  model: string                   // e.g. "claude-sonnet-5", "gpt-4.1", "llama-3.3-70b" (vLLM)
  maxTokens: number
  temperature: number
  contextBudgetFraction: number   // 0-1, default 0.6
  fallback?: ModelConfig[]        // ordered fallback chain (Hermes pattern, governed)
}
```

**Session runtime — streaming, steering, cancellation (Pi patterns, governed).** The core loop is not request/response only; production agents need mid-turn interaction and hard cancellation.

```typescript
interface AgentSessionRuntime {
  start(config: SessionConfig): Promise<Session>
  pause(sessionId: string): Promise<void>
  resume(sessionId: string): Promise<Session>
  terminate(sessionId: string, reason: string): Promise<void>

  // Streaming core loop: yields typed events as they happen (token deltas,
  // tool-call requests, policy decisions, approval waits, verification results).
  processUserMessage(sessionId: string, message: string): AsyncIterable<SessionEvent>

  // Steering: inject guidance mid-turn without aborting (Pi steering queue).
  steer(sessionId: string, message: string): Promise<void>
  // Follow-up: queue the next user message while a turn is still running.
  enqueueFollowUp(sessionId: string, message: string): Promise<void>
  // Cancellation: cooperative abort of the in-flight turn; partial work is
  // audited and any open saga runs compensation.
  cancel(sessionId: string, reason: string): Promise<void>
}

type SessionEvent =
  | { type: 'token'; delta: string }
  | { type: 'tool_call_requested'; tool: string; params: unknown }
  | { type: 'policy_decision'; decision: PolicyAction; rule?: string }
  | { type: 'approval_waiting'; approvalId: string; diffHash: string }
  | { type: 'tool_result'; tool: string; ok: boolean }
  | { type: 'phase_transition'; from: SDLCPhase; to: SDLCPhase }
  | { type: 'verification'; status: 'passed' | 'failed' }
  | { type: 'error'; code: string; message: string }
  | { type: 'done'; usage: TokenUsage }
```

### 2.2 Policy

```typescript
interface PolicyBundle {
  version: string                 // SHA-256 of bundle content
  name: string
  createdAt: Date
  rules: PolicyRule[]
  tools: ToolPolicyConfig
  identity: IdentityPolicyConfig
  memory: MemoryPolicyConfig
  rateLimit: RateLimitConfig
}

interface PolicyRule {
  name: string
  condition: string              // CEL expression or Rego fragment
  action: PolicyAction
  severity?: 'info' | 'warn' | 'critical'
  approvers?: string[]           // For REQUIRE_APPROVAL
  timeoutMinutes?: number
}

type PolicyAction =
  | 'allow'
  | 'deny'
  | 'require_approval'
  | 'require_human_loop'

interface PolicyRequest {
  sessionId: string
  userId: string
  role: string
  agentId: string
  action: AgentAction
  context: PolicyContext
}

interface AgentAction {
  type: 'read' | 'write' | 'exec' | 'network' | 'integration' | 'memory'
  tool: string
  params: Record<string, unknown>
  ring: ExecutionRing
  contentSources: ContentSource[]    // EXTERNAL, INTERNAL, USER_INPUT
}

interface PolicyDecision {
  id: string                         // ULID
  sessionId: string
  request: PolicyRequest
  decision: PolicyAction
  matchedRule?: string
  reason: string
  latencyMicros: number
  signature: string                  // Ed25519
  timestamp: Date
}

type ExecutionRing = 0 | 1 | 2 | 3   // 0=kernel, 3=app (lowest privilege)
```

### 2.3 Tool System

```typescript
interface Tool {
  name: string
  description: string               // Shown to LLM in context (< 200 chars)
  schema: JSONSchema
  category: ToolCategory
  defaultRing: ExecutionRing
  execute(
    params: unknown,
    context: ExecutionContext
  ): Promise<ToolResult>
}

type ToolCategory =
  | 'read'           // ring 3 default
  | 'write'          // ring 2 default
  | 'exec'           // ring 1 default
  | 'network'        // ring 1 default
  | 'integration'    // ring 2 default
  | 'admin'          // ring 0 default

interface ExecutionContext {
  sessionId: string
  userId: string
  workdir: string
  policyDecision: PolicyDecision
  auditEmitter: AuditEmitter
}

interface ToolResult {
  content: string | object          // Returned to LLM
  metadata?: {
    bytesRead?: number
    bytesWritten?: number
    duration?: number
    path?: string
  }
  error?: {
    code: string
    message: string
    hint?: string
  }
}
```

### 2.4 Audit

```typescript
interface AuditEvent {
  id: string                         // ULID
  sessionId: string
  seq: number                        // monotonic per session; makes deletions detectable
  eventType: AuditEventType
  actorId: string                    // userId or agentId
  traceId?: string                   // OpenTelemetry trace correlation
  payload: Record<string, unknown>   // may store content hashes, not raw sensitive content
  prevHash: string                   // SHA-256 of previous event
  // hash = SHA-256(prevHash || JCS(canonical event fields excl. hash & signature)).
  // Canonical fields include seq, sessionId, eventType, actorId, payload, timestamp —
  // NOT payload alone (see SECURITY §4.1). JCS = RFC 8785 canonical JSON.
  hash: string
  keyId: string                      // signing-key fingerprint (enables rotation)
  alg: 'ed25519' | 'ml-dsa-65'       // signature algorithm (per-event)
  signature: string                  // signature over hash
  timestamp: Date                    // Microsecond precision, inside canonical fields
}

type AuditEventType =
  | 'session_start'
  | 'session_end'
  | 'session_pause'
  | 'session_resume'
  | 'context_built'
  | 'llm_request'
  | 'llm_response'
  | 'tool_call_requested'
  | 'tool_call_permitted'
  | 'tool_call_denied'
  | 'tool_call_completed'
  | 'approval_requested'
  | 'approval_granted'
  | 'approval_rejected'
  | 'approval_timeout'
  | 'skill_loaded'
  | 'skill_rejected'
  | 'memory_read'
  | 'memory_write'
  | 'policy_decision'
  | 'kill_switch_triggered'
  | 'phase_transition'               // SDLC phase changes
  | 'verification_passed'
  | 'verification_failed'
  | 'git_commit'
  | 'pr_created'

interface AuditStore {
  // seq, prevHash, hash, keyId, alg, and signature are computed by the store,
  // never supplied by the caller.
  append(
    event: Omit<AuditEvent, 'id' | 'seq' | 'prevHash' | 'hash' | 'keyId' | 'alg' | 'signature'>
  ): Promise<AuditEvent>
  query(filter: AuditFilter): Promise<AuditEvent[]>
  verify(sessionId: string): Promise<VerificationResult>  // checks hashes, sigs, key windows, seq gaps
  export(filter: AuditFilter, format: ExportFormat): Promise<ReadableStream>
}
```

### 2.5 Memory and Skills

```typescript
interface WorkingMemory {
  set(key: string, value: unknown): void
  get(key: string): unknown | undefined
  getAll(): Record<string, unknown>
  clear(): void
  tokenEstimate(): number
}

interface SemanticMemory {
  store(entry: MemoryEntry): Promise<void>
  search(query: string, topK: number): Promise<MemoryEntry[]>
  delete(id: string): Promise<void>
  namespace: string
}

interface MemoryEntry {
  id: string
  content: string
  embedding: number[]
  metadata: {
    sessionId: string
    taskId?: string
    timestamp: Date
    source: 'task_outcome' | 'decision' | 'solution' | 'lesson'
  }
}

interface Skill {
  id: string                         // Stable identifier
  name: string
  version: string
  description: string               // Single-line stub for lazy loading
  content: string                   // Full Markdown content (loaded on demand)
  triggerPatterns: string[]         // Patterns that auto-load this skill
  signerPublicKey: string           // Ed25519 public key (base64)
  signature: string                 // Ed25519 signature over content hash
  contentHash: string               // SHA-256 of content
  status: 'draft' | 'pending_review' | 'approved' | 'revoked'
  approvedBy?: string
  approvedAt?: Date
}
```

### 2.6 SDLC Workflow

```typescript
interface SDLCSession {
  phase: SDLCPhase
  plan: TaskPlan | null
  slices: TaskSlice[]
  verificationResults: VerificationResult[]
}

type SDLCPhase =
  | 'idle'
  | 'discuss'
  | 'plan'
  | 'execute'
  | 'verify'
  | 'audit'
  | 'merge'
  | 'complete'

interface TaskPlan {
  id: string                         // Written to .archon/plan/<id>.md
  sessionId: string
  goal: string
  steps: PlanStep[]
  estimatedChanges: string[]        // File paths
  verificationCriteria: string[]
  createdAt: Date
  approvedAt?: Date
  approvedBy?: string
  gitCommit?: string                // Plan committed to repo
}

interface TaskSlice {
  id: string
  planId: string
  description: string
  status: 'pending' | 'executing' | 'verifying' | 'verified' | 'merged' | 'failed'
  worktree?: string                 // Git worktree path
  toolCalls: ToolCallRecord[]
  verificationResult?: VerificationResult
  gitCommit?: string
  prUrl?: string
}

interface VerificationResult {
  sliceId: string
  status: 'passed' | 'failed'
  checks: VerificationCheck[]
  timestamp: Date
  evidence: string                  // Written to .archon/verify/<id>.md
}

interface VerificationCheck {
  name: string                      // 'test', 'lint', 'typecheck', 'custom'
  command: string
  exitCode: number
  stdout: string
  stderr: string
  duration: number
  passed: boolean
}
```

### 2.7 Model Gateway (resilience, caching, cost)

```typescript
interface ModelGateway {
  // Routes through the org allowlist; denied models fail closed at the gateway.
  complete(req: LLMRequest, ctx: GatewayContext): AsyncIterable<LLMChunk>
  embed(texts: string[], model?: string): Promise<number[][]>
}

interface GatewayPolicy {
  allowlist: string[]               // permitted model IDs (org-scoped)
  fallbackChains: Record<string, string[]>   // model -> ordered fallbacks
  retry: { maxAttempts: number; baseMs: number; jitter: boolean }
  circuitBreaker: { failureThreshold: number; cooldownMs: number }   // per provider
  promptCache: { enabled: boolean; ttlSeconds: number }              // provider-native + local
  budget: {                          // enforced, not just recorded
    tokensPerSessionMax?: number
    usdPerDayMax?: number
    onExceed: 'deny' | 'require_approval'
  }
  dataControls: {                    // provider data-handling guarantees
    requireZeroRetention?: boolean
    requireNoTraining?: boolean
    blockProvidersWithoutDPA?: boolean
  }
}

interface TokenUsage {
  promptTokens: number
  completionTokens: number
  cachedTokens: number
  costUsd: number
  provider: string
  model: string
}
```

The gateway normalizes providers by **wire protocol family** (Pi's `pi-ai` insight — most providers speak one of a few protocols) rather than one bespoke adapter per vendor, and layers governance (allowlist, budget, data controls) above the normalization.

### 2.8 Secret Broker

Secrets never reach the model or the transcript (see SECURITY §5).

```typescript
interface SecretBroker {
  // Tools reference secrets by handle; the executor resolves them into the tool
  // process environment at call time. The resolved value is never logged or
  // returned to the LLM — audit records only the handle.
  resolve(handle: string, ctx: ExecutionContext): Promise<InjectedSecret>
  // Mint short-lived, session-scoped integration credentials (GitHub/Jira/Slack).
  mintScoped(provider: string, scopes: string[], sessionId: string): Promise<ScopedCredential>
  revokeSession(sessionId: string): Promise<void>   // called at session end
}

interface InjectedSecret { envVar: string; ttlSeconds: number }   // value not exposed in type
interface ScopedCredential { provider: string; expiresAt: Date; scopes: string[] }
```

### 2.9 MCP Client (governed)

MCP servers are connected, but every MCP tool passes the same registry + policy + ring checks as a native tool (PRD P1-7).

```typescript
interface MCPClient {
  connect(server: MCPServerConfig): Promise<MCPConnection>
  // Imported tools are wrapped as native Tools with category/ring assigned by policy,
  // then filtered by the allowlist before exposure to the model.
  importTools(conn: MCPConnection, policy: PolicyBundle): Promise<Tool[]>
}

interface MCPServerConfig {
  name: string
  transport: 'stdio' | 'http'
  command?: string                  // stdio
  url?: string                      // http
  trust: 'org_signed' | 'allowlisted'   // untrusted MCP servers are rejected
  toolAllowlist?: string[]          // optional per-server tool filter
}
```

### 2.10 Observability

```typescript
interface Telemetry {
  startSpan(name: string, attrs: Record<string, string>): Span   // OpenTelemetry
  metric(name: string, value: number, labels?: Record<string, string>): void
}
// Standard metrics: policy_denies_total, approval_latency_seconds,
// policy_false_positive_ratio, circuit_breaker_trips_total, session_cost_usd,
// tool_call_overhead_ms. Traces span context_build → policy → approval → execute → verify.
// SIEM export (Splunk/Sentinel/Elastic) preserves hash-chain metadata for independent verification.
```

---

## 3. REST API (Server Mode)

Base URL: `https://archon.internal/api/v1`  
Auth: `Authorization: Bearer <oidc_token>` or `X-Archon-Key: <api_key>`

### Sessions

```
POST   /sessions                    Create new session
GET    /sessions                    List sessions (paginated)
GET    /sessions/:id                Get session
DELETE /sessions/:id                Terminate session
POST   /sessions/:id/pause          Pause session
POST   /sessions/:id/resume         Resume session
POST   /sessions/:id/kill           Kill switch

POST   /sessions/:id/messages       Send user message
GET    /sessions/:id/events         SSE stream of session events
GET    /sessions/:id/history        Get message history
```

### Approvals

```
GET    /approvals                   List pending approvals (for approver)
GET    /approvals/:id               Get approval request + diff
POST   /approvals/:id/approve       Approve action
POST   /approvals/:id/reject        Reject action
```

### Audit

```
GET    /audit/events                Query audit events
GET    /audit/sessions/:id/verify   Verify chain integrity
POST   /audit/sessions/:id/replay   Generate replay report
GET    /audit/compliance/report     Generate compliance report
```

### Policy

```
GET    /policy/bundles              List policy bundles
POST   /policy/bundles              Upload new bundle
GET    /policy/bundles/:version     Get bundle
POST   /policy/evaluate             Dry-run policy evaluation
```

### Skills

```
GET    /skills                      List skills
POST   /skills                      Create skill (enters review queue)
GET    /skills/:id                  Get skill
POST   /skills/:id/sign             Sign skill
POST   /skills/:id/approve          Approve skill (curator role)
POST   /skills/:id/revoke           Revoke skill
GET    /skills/revocation-list      Get CRL
```

---

## 4. Database Schema

### 4.1 PostgreSQL (Server Mode)

```sql
-- Sessions
CREATE TABLE sessions (
  id          TEXT PRIMARY KEY,                    -- ULID
  user_id     TEXT NOT NULL,
  agent_id    TEXT NOT NULL,
  status      TEXT NOT NULL,
  policy_version TEXT NOT NULL,
  workdir     TEXT NOT NULL,
  config      JSONB NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  terminated_at TIMESTAMPTZ
);
CREATE INDEX idx_sessions_user_id ON sessions(user_id);
CREATE INDEX idx_sessions_status ON sessions(status);

-- Audit events (append-only, partitioned by month)
CREATE TABLE audit_events (
  id          TEXT NOT NULL,                       -- ULID
  session_id  TEXT NOT NULL,
  seq         BIGINT NOT NULL,                     -- monotonic per session (gap detection)
  event_type  TEXT NOT NULL,
  actor_id    TEXT NOT NULL,
  trace_id    TEXT,                                -- OpenTelemetry correlation
  payload     JSONB NOT NULL,                      -- content hashes, not raw sensitive content
  prev_hash   TEXT NOT NULL,                       -- SHA-256
  hash        TEXT NOT NULL,                       -- SHA-256 over canonical event (JCS)
  key_id      TEXT NOT NULL,                       -- signing-key fingerprint (rotation)
  alg         TEXT NOT NULL,                       -- 'ed25519' | 'ml-dsa-65'
  signature   TEXT NOT NULL,                       -- base64
  timestamp   TIMESTAMPTZ NOT NULL,
  UNIQUE (session_id, seq)
) PARTITION BY RANGE (timestamp);

CREATE TABLE audit_events_2026_07 PARTITION OF audit_events
  FOR VALUES FROM ('2026-07-01') TO ('2026-08-01');

-- No UPDATE or DELETE allowed on audit_events (enforced via Postgres rules)
CREATE RULE no_update_audit AS ON UPDATE TO audit_events DO INSTEAD NOTHING;
CREATE RULE no_delete_audit AS ON DELETE TO audit_events DO INSTEAD NOTHING;

-- Policy decisions (subset of audit for fast query)
CREATE TABLE policy_decisions (
  id              TEXT PRIMARY KEY,
  session_id      TEXT NOT NULL,
  timestamp       TIMESTAMPTZ NOT NULL,
  decision        TEXT NOT NULL,
  matched_rule    TEXT,
  tool            TEXT,
  user_id         TEXT NOT NULL,
  role            TEXT NOT NULL,
  latency_micros  INTEGER NOT NULL,
  signature       TEXT NOT NULL
);
CREATE INDEX idx_pd_session ON policy_decisions(session_id);
CREATE INDEX idx_pd_decision ON policy_decisions(decision);
CREATE INDEX idx_pd_timestamp ON policy_decisions(timestamp);

-- Approvals
CREATE TABLE approvals (
  id                  TEXT PRIMARY KEY,
  session_id          TEXT NOT NULL,
  policy_decision_id  TEXT NOT NULL,
  requester_id        TEXT NOT NULL,
  approver_id         TEXT,
  status              TEXT NOT NULL,           -- pending|approved|rejected|timeout
  diff_hash           TEXT NOT NULL,           -- SHA-256 of proposed diff
  diff_content        TEXT NOT NULL,           -- Full diff (may be large)
  requested_at        TIMESTAMPTZ NOT NULL,
  resolved_at         TIMESTAMPTZ,
  signature           TEXT
);

-- Semantic memory (pgvector)
CREATE EXTENSION IF NOT EXISTS vector;
CREATE TABLE semantic_memory (
  id          TEXT PRIMARY KEY,
  session_id  TEXT NOT NULL,
  namespace   TEXT NOT NULL,
  content     TEXT NOT NULL,
  embedding   VECTOR(1536) NOT NULL,   -- dimension bound to configured embedding model (see §1.4); templated at deploy
  metadata    JSONB NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL
);
CREATE INDEX idx_sem_namespace ON semantic_memory(namespace);
CREATE INDEX idx_sem_embedding ON semantic_memory USING hnsw (embedding vector_cosine_ops)
  WITH (m = 16, ef_construction = 64);

-- Skills
CREATE TABLE skills (
  id              TEXT PRIMARY KEY,
  name            TEXT NOT NULL,
  version         TEXT NOT NULL,
  description     TEXT NOT NULL,
  content         TEXT NOT NULL,
  content_hash    TEXT NOT NULL,           -- SHA-256
  trigger_patterns JSONB NOT NULL,
  signer_id       TEXT NOT NULL,
  signature       TEXT NOT NULL,           -- Ed25519
  status          TEXT NOT NULL,           -- draft|pending_review|approved|revoked
  approved_by     TEXT,
  approved_at     TIMESTAMPTZ,
  revoked_at      TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL,
  UNIQUE(name, version)
);
```

### 4.2 SQLite (Local Mode)

Same schema as above, adapted for SQLite (no partitioning, **sqlite-vec** for embeddings — successor to the deprecated sqlite-vss — and FTS5 for episodic search). The audit-immutability guarantee that Postgres enforces with rules is enforced in SQLite by an `AFTER UPDATE`/`AFTER DELETE` trigger that raises, plus application-level append-only access.

```sql
-- FTS5 for episodic memory search
CREATE VIRTUAL TABLE session_fts USING fts5(
  session_id,
  content,
  event_type,
  tokenize='porter ascii'
);
```

---

## 5. Policy YAML Schema

```yaml
# policies/example.yaml
apiVersion: archon/v1
kind: PolicyBundle
metadata:
  name: example-policy
  version: "1.0.0"
  description: "Example policy for SDLC sessions"

# Identity requirements
identity:
  require_sso: false                     # true for enterprise server mode
  allowed_roles: ["developer", "lead", "readonly"]
  session_timeout_minutes: 120
  require_mfa: false

# Tool configuration
tools:
  # Which categories are enabled
  allowlist_categories: ["read", "write", "exec", "integration"]
  blocklist_categories: ["admin"]

  # Per-tool overrides
  overrides:
    bash:
      ring: 1
      params:
        cwd_prefix_required: "/workspace"
        network_allowed: false
        timeout_seconds: 60
    file_write:
      ring: 2
      require_approval: true

# Memory configuration
memory:
  semantic:
    enabled: true
    namespace_isolation: true           # per-project namespacing
    cross_project_access: false
  skills:
    require_signature: true
    auto_approve_patterns: ["coding/*", "documentation/*"]
    human_review_required: ["admin/*", "exec/*"]

# Rate limits
rate_limits:
  tool_calls_per_minute: 60
  llm_requests_per_hour: 200
  file_writes_per_session: 100

# Rules (evaluated in order; first match wins)
rules:
  - name: block-credentials
    condition: |
      action.params.path.matches(".*\\.(env|pem|key|secret|credential)$") ||
      action.params.path.startswith("/etc/") ||
      action.params.path.startswith("/root/")
    action: deny
    severity: critical

  - name: block-external-network
    condition: |
      action.type == "network" &&
      !action.params.url.matches("^https://api\\.internal\\..*")
    action: deny

  - name: require-approval-write
    condition: "action.type == 'write'"
    action: require_approval
    approvers: ["auto"]               # "auto" = requesting user
    timeout_minutes: 30

  - name: require-approval-integration
    condition: "action.type == 'integration'"
    action: require_approval
    approvers: ["tech-lead"]
    timeout_minutes: 60

  - name: allow-read
    condition: "action.type == 'read' && action.params.path.startswith('/workspace')"
    action: allow

  - name: default-deny
    condition: "true"
    action: deny
```

---

## 6. Skill File Format

```markdown
---
# Skill front matter (YAML)
id: "skill_coding_refactor_v1"
name: "refactor"
version: "1.2.0"
description: "Refactor code for clarity, performance, and maintainability"
trigger_patterns:
  - "refactor"
  - "clean up"
  - "improve code quality"
category: "coding"
ring: 2
signer_id: "praveen@org.com"
content_hash: "sha256:abc123..."
signature: "ed25519:base64encodedSignature..."
status: "approved"
approved_by: "tech-lead@org.com"
approved_at: "2026-07-01T10:00:00Z"
---

# Refactor Skill

## When to use
Use when the user asks to refactor, clean up, or improve existing code without changing behavior.

## Process

1. **Understand before changing** — Read the target file(s) fully. Identify the scope.
2. **Write a refactor plan** — Document what will change and why. Store in working memory.
3. **One concern at a time** — Extract functions, rename variables, improve types. One change type per commit.
4. **Tests must pass** — Run the verification hook after every change. No merging if tests fail.
5. **Preserve behavior** — If behavior must change, stop and ask the user.

## Tools allowed
- `file_read` — always
- `file_edit` — with approval gate
- `bash` — only to run tests, not arbitrary commands

## Verification
- Run: `npm test` (or configured test command)
- Run: `npm run typecheck`
- Zero new lint errors

## Do not
- Change public API signatures without explicit user instruction
- Modify test files unless tests are outdated
- Delete code unless verified dead
```

---

## 7. CLI Reference

```bash
# Session management
archon session start [--policy <path>] [--model <model>] [--workflow sdlc]
archon session list
archon session status <session-id>
archon session pause <session-id>
archon session resume <session-id>
archon session kill <session-id>

# SDLC workflow
archon plan "<task description>"
archon execute [--slice <n>]
archon verify
archon audit
archon merge [--pr-title "<title>"]

# Policy management
archon policy validate <policy-file>
archon policy eval --request <json>       # Dry-run policy evaluation
archon policy diff <old> <new>            # Compare policy versions

# Audit and replay
archon audit events --session <id>
archon audit verify --session <id>
archon audit replay --session <id> --format html|json|terminal
archon compliance report --from <date> --to <date>

# Skills
archon skill list
archon skill sign <skill-file>
archon skill verify <skill-file>
archon skill approve <skill-id>           # Curator role required
archon skill revoke <skill-id>

# Configuration
archon config set <key> <value>
archon config get <key>
archon login                              # SSO login
archon logout

# Server (self-hosted)
archon server start [--config <path>]
archon server status
archon server health
```

---

## 8. Extension API

Extensions are TypeScript modules loaded at session start:

```typescript
import type { ExtensionAPI, ArchonContext } from '@archon/sdk';

export default async function myExtension(archon: ExtensionAPI) {
  // Register a custom tool
  archon.registerTool({
    name: 'my_tool',
    description: 'Does something useful',
    category: 'integration',
    ring: 2,
    schema: { /* JSON Schema */ },
    async execute(params, ctx) {
      // ctx.policyDecision is already approved at this point
      return { content: 'result' };
    }
  });

  // Hook into tool calls before dispatch
  archon.on('tool_call_requested', async (event, ctx) => {
    if (event.tool === 'file_write' && event.params.path.includes('migrations')) {
      // Custom validation beyond policy
      if (!event.params.content.includes('-- archon:migration')) {
        ctx.deny('Migration files must include archon marker comment');
      }
    }
  });

  // Hook into phase transitions (SDLC)
  archon.on('phase_transition', async (event, ctx) => {
    if (event.to === 'merge') {
      // Custom pre-merge check
      await ctx.runCheck('security-scan', 'npm run security:scan');
    }
  });

  // Register a slash command
  archon.registerCommand('coverage', {
    description: 'Show test coverage for current session changes',
    async execute(args, ctx) {
      const result = await ctx.runBash('npm run coverage -- --changed');
      ctx.print(result.stdout);
    }
  });
}
```

---

*Document owner: Archon Core Team | Tech spec review: per release*
