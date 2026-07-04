# Spec: Evaluation Harness & Learning Feedback Loops

**Status:** Enhancement to Week 21–22 roadmap  
**Last Updated:** 2026-07-04  
**Scope:** Skill improvement metrics, feedback loops, agent-proposed integrations

---

## Overview

The evaluation harness in weeks 21–22 covers deterministic replay and benchmarking. This spec extends it with:

1. **Skill quality telemetry** — execution metrics per skill (pass rate, latency, error classification)
2. **Feedback loops** — outcome signals from agents and users, stored in audit/episodic memory
3. **Agent-proposed integrations** — agents discovering unmet connector needs and requesting approval

This enables Archon's key self-learning claim: skills improve across sessions, and connectors are discovered on-demand.

---

## 1. Skill Quality Metrics

Every skill execution is sampled and logged with structured telemetry.

### 1.1 Skill Execution Metadata

```typescript
interface SkillExecution {
  id: string                          // ulid
  skillId: string                     // "coding/python-review@v1.2"
  skillVersion: string                // Semver tag of the signed skill
  sessionId: string
  agentId: string
  userId: string
  
  // Execution outcome
  status: 'success' | 'failure' | 'partial' | 'timeout' | 'denied'
  durationMs: number
  tokensIn: number
  tokensOut: number
  costUSD: number
  
  // Failure classification
  errorCategory?: 'input_validation' | 'runtime' | 'timeout' | 'policy' | 'dependency' | 'unknown'
  errorMessage?: string
  stackTrace?: string                 // Only if status === 'failure'
  
  // User feedback (async, collected later)
  userRating?: 1 | 2 | 3 | 4 | 5      // Post-session survey
  userFeedback?: string               // Qualitative: "too slow", "incorrect output", etc.
  
  // Automated outcome signal (from verification hook)
  verificationPassed?: boolean        // Did the `/verify` hook validate this skill's output?
  verificationDetails?: Record<string, unknown>  // Test results, assertions, etc.
  
  createdAt: Date
}
```

### 1.2 Skill Quality Aggregates

Computed over rolling windows (1 week, 1 month, all-time) per namespace:

```typescript
interface SkillQualityMetrics {
  skillId: string
  namespace: string                   // "user" | "org" | "global"
  window: '1w' | '1m' | 'all'
  
  // Execution summary
  executionCount: number
  successRate: number                 // (success + partial) / total
  failureRate: number
  denyRate: number                    // Denied by policy / approval
  timeoutRate: number
  
  // Performance
  p50LatencyMs: number
  p95LatencyMs: number
  p99LatencyMs: number
  avgTokensPerExecution: number
  avgCostUSD: number
  
  // Quality signals
  verificationPassRate: number        // Of executions with verification data
  userRatingAvg: number               // 1–5, null if no ratings
  topErrorCategories: Array<{ category: string; count: number }>
  
  // Trend
  trend: 'improving' | 'stable' | 'degrading'  // Week-over-week
  
  lastUpdated: Date
}
```

### 1.3 Storage

**Local (sqlite):**
```sql
CREATE TABLE skill_executions (
  id          TEXT PRIMARY KEY,
  skill_id    TEXT NOT NULL,
  session_id  TEXT NOT NULL,
  status      TEXT NOT NULL,
  duration_ms REAL NOT NULL,
  tokens_in   INTEGER,
  tokens_out  INTEGER,
  cost_usd    REAL,
  error_category TEXT,
  user_rating INTEGER CHECK (user_rating IS NULL OR (user_rating >= 1 AND user_rating <= 5)),
  verification_passed BOOLEAN,
  created_at  TIMESTAMPTZ NOT NULL
);
CREATE INDEX idx_skill_executions_skill_id ON skill_executions(skill_id);
CREATE INDEX idx_skill_executions_status ON skill_executions(status);
```

**Server (postgres):**
```sql
CREATE TABLE skill_executions (
  id              TEXT PRIMARY KEY,
  skill_id        TEXT NOT NULL,
  namespace       TEXT NOT NULL,       -- "user" | "org" | "global"
  session_id      TEXT NOT NULL,
  agent_id        TEXT NOT NULL,
  user_id         TEXT NOT NULL,
  status          TEXT NOT NULL CHECK (status IN ('success', 'failure', 'partial', 'timeout', 'denied')),
  duration_ms     REAL NOT NULL,
  tokens_in       INTEGER,
  tokens_out      INTEGER,
  cost_usd        NUMERIC(12,4),
  error_category  TEXT,
  error_message   TEXT,
  user_rating     SMALLINT CHECK (user_rating IS NULL OR (user_rating >= 1 AND user_rating <= 5)),
  user_feedback   TEXT,
  verification_passed BOOLEAN,
  verification_details JSONB,
  created_at      TIMESTAMPTZ NOT NULL,
  -- FK
  FOREIGN KEY (skill_id) REFERENCES skills(id),
  FOREIGN KEY (session_id) REFERENCES sessions(id)
);
CREATE INDEX idx_skill_executions_skill_id ON skill_executions(skill_id, created_at DESC);
CREATE INDEX idx_skill_executions_status ON skill_executions(status);
CREATE INDEX idx_skill_executions_user_id ON skill_executions(user_id, created_at DESC);

-- Aggregates (materialized view or computed on demand)
CREATE MATERIALIZED VIEW skill_quality_metrics_1w AS
  SELECT
    skill_id,
    namespace,
    COUNT(*) as execution_count,
    ROUND(100.0 * (COUNT(CASE WHEN status IN ('success', 'partial') THEN 1 END) / NULLIF(COUNT(*), 0)), 2) as success_rate,
    PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY duration_ms) as p50_latency_ms,
    PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY duration_ms) as p95_latency_ms,
    PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY duration_ms) as p99_latency_ms,
    ROUND(AVG(cost_usd)::NUMERIC, 4) as avg_cost_usd,
    ROUND(AVG(COALESCE(user_rating, 0))::NUMERIC, 2) as user_rating_avg
  FROM skill_executions
  WHERE created_at >= NOW() - INTERVAL '7 days'
  GROUP BY skill_id, namespace;
```

---

## 2. Feedback Loops for Skills

Agents and users provide outcome signals; these inform skill improvement recommendations.

### 2.1 Outcome Signal Sources

| Source | Signal | Timing | Example |
|--------|--------|--------|---------|
| **Verification hook** | Pass/fail on automated tests/checks | Immediate (end of session) | `/verify` runs linters; `SkillExecution.verificationPassed = true` |
| **User rating** | 1–5 star post-session survey | Minutes after session (async) | Agent session completes; user emails survey; rates skill 3/5 |
| **Agent introspection** | Agent logs success/failure in episodic memory | During session | Agent calls a coding skill, tests pass, logs `"skill:python-review success"` to episodic memory |
| **Policy denial** | Skill blocked or heavily redacted by policy | Immediate | `SkillExecution.status = 'denied'`; marks as data-quality issue if systematic |
| **Error pattern** | Repeated error category (`timeout`, `input_validation`, etc.) | Batch: hourly/daily digest | Skill times out 40% of the time; recommend optimization or timeout increase |

### 2.2 Skill Learning Pipeline

**Input → Analysis → Recommendation → Curation → Approval → Action**

```typescript
interface SkillImprovement {
  id: string                          // ulid
  skillId: string
  skillVersion: string
  
  // What triggered this
  triggerType: 'low_success_rate' | 'timeout_trend' | 'policy_denial' | 'user_feedback' | 'manual_request'
  triggerData: {
    successRate?: number              // e.g. 0.65
    p95LatencyMs?: number             // e.g. 8500 (exceeds budget)
    denialCount?: number              // e.g. 15 times in past week
    userFeedbackTheme?: string        // e.g. "too slow", "incorrect formatting"
  }
  
  // Proposed action (generated by heuristics or curator)
  proposedAction: 'optimize_timeout' | 'improve_prompt' | 'add_validation' | 'split_into_smaller_skills' | 'deprecate' | 'custom'
  proposedChange?: {
    description: string               // "Increase timeout from 5s to 10s"
    patch?: string                    // Unified diff
    reasoning: string
  }
  
  // Approval workflow
  status: 'proposed' | 'approved' | 'rejected' | 'executed'
  approvedBy?: string                 // Curator user ID
  approvedAt?: Date
  rejectionReason?: string
  
  // Execution (if approved)
  executedAt?: Date
  resultingSkillVersion?: string      // e.g. "coding/python-review@v1.3"
  
  createdAt: Date
}
```

### 2.3 Heuristic Rules (Agent-Driven Recommendations)

```typescript
// Example: auto-propose timeout optimization
if (skillMetrics.timeoutRate > 0.20 && skillMetrics.p95LatencyMs > budgetMs * 0.9) {
  proposedImprovement = {
    skillId: skill.id,
    triggerType: 'timeout_trend',
    proposedAction: 'optimize_timeout',
    proposedChange: {
      description: `Timeout budget exceeded: ${skillMetrics.p95LatencyMs}ms > ${budgetMs}ms. 
                    Options: 1) increase timeout 2) optimize implementation 3) split into smaller skills.`,
      reasoning: 'P95 latency is 90%+ of budget; risk of false timeouts.'
    }
  }
}

// Example: low success rate
if (skillMetrics.successRate < 0.70 && skillMetrics.executionCount > 10) {
  proposedImprovement = {
    skillId: skill.id,
    triggerType: 'low_success_rate',
    proposedAction: 'improve_prompt',
    proposedChange: {
      description: `Success rate ${(skillMetrics.successRate * 100).toFixed(1)}% is below threshold (70%).`,
      reasoning: `Top errors: ${topErrors.map(e => `${e.category} (${e.count}x)`).join(', ')}.
                  Review skill prompt for clarity; consider splitting edge cases.`
    }
  }
}
```

### 2.4 Skill Learning Audit Trail

Every improvement is logged to the audit store as a `SkillImprovement` event:

```typescript
interface AuditEvent {
  // ... existing fields ...
  type: 'skill_improvement_proposed' | 'skill_improvement_approved' | 'skill_improvement_executed'
  skillId?: string
  skillImprovement?: SkillImprovement
}
```

---

## 3. Agent-Proposed Integrations (Connector Discovery)

Agents discover unmet connector needs and request approval from the curator.

### 3.1 Unmet Connector Detection

During execution, agents may encounter situations where they want to call a tool that doesn't exist:

```typescript
// Agent attempts to call a tool that's not in the registry
agent.callTool('jira/create_epic', { ... })
  .catch(err => {
    if (err.code === 'TOOL_NOT_FOUND') {
      // Propose adding it
      session.proposeIntegration({
        connectorType: 'integration' | 'mcp_server',
        name: 'jira',
        tool: 'create_epic',
        useCase: 'Create epic-level tickets from architectural decisions',
        detectedFrom: 'agent_need',
        context: {
          // What was the agent trying to do?
          taskDescription: 'Creating a tracking issue for the new auth refactor',
          sessionId: session.id,
          timestamp: new Date()
        }
      })
    }
  })
```

Alternatively, agents can **proactively** propose a new MCP server:

```typescript
// Agent identifies that an MCP server would improve its capability
if (hasComplexDataAnalysisNeeds && !mcp.hasServer('databricks')) {
  session.proposeIntegration({
    connectorType: 'mcp_server',
    name: 'databricks',
    reason: 'Data analysis requires Databricks SQL warehouse access',
    suggestedRepository: 'https://github.com/anthropics/mcp-databricks',
    useCase: 'Execute analytics queries against the data warehouse',
    detectedFrom: 'agent_need',
    context: {
      taskDescription: 'Analyzing Q3 revenue trends',
      sessionId: session.id
    }
  })
}
```

### 3.2 Proposed Integration Schema

```typescript
interface ProposedIntegration {
  id: string                          // ulid
  sessionId: string
  userId: string
  agentId: string
  
  connectorType: 'integration' | 'mcp_server'
  
  // What is being requested
  name: string                        // e.g. "jira", "databricks"
  tool?: string                       // For `integration`: specific tool (e.g. "create_epic")
  suggestedRepository?: string        // For `mcp_server`: GitHub URL or docs link
  
  // Why
  useCase: string                     // "Create tracking tickets from architectural notes"
  detectedFrom: 'agent_need' | 'manual_request'  // How was this discovered?
  context: {
    taskDescription: string           // What was the agent doing?
    sessionId: string
    timestamp: Date
    requiredPermissions?: string[]    // e.g. ["jira:create", "jira:edit"]
    securityRiskLevel?: 'low' | 'medium' | 'high'  // e.g. "high" if it requires write access to sensitive systems
  }
  
  // Approval workflow
  status: 'proposed' | 'approved' | 'rejected' | 'integrated' | 'blocked'
  approvedBy?: string                 // Curator/admin user ID
  approvedAt?: Date
  rejectionReason?: string
  
  // Integration details (if approved)
  integrationType?: 'native_tool' | 'mcp_server' | 'webhook'
  integratedAt?: Date
  integrationConfig?: Record<string, unknown>  // E.g. `{ url, auth_type, scopes }`
  
  createdAt: Date
}
```

### 3.3 Approval Workflow

**User Flow:**

```
Agent needs tool X
  ↓
proposeIntegration() fired
  ↓
ProposedIntegration stored; curator notified
  ↓
Curator reviews in Web UI:
  - Use case description
  - Security risk assessment
  - Existing alternatives
  - Cost (for cloud connectors)
  ↓
[Approve] → Integration added to policy/registry, available in next session
[Reject] → Reason recorded; blocked list updated to prevent re-proposal
[Custom] → Curator suggests alternative tool or manual implementation
```

**Curator Dashboard View:**

```typescript
interface ProposedIntegrationDashboard {
  pendingCount: number
  recentProposals: ProposedIntegration[]
  blockedIntegrations: string[]       // Tools explicitly rejected ("we use X instead")
  commonThemes: {
    connectorName: string
    proposalCount: number             // How many times has "Slack" been requested?
    riskLevel: 'low' | 'medium' | 'high'
    lastProposedAt: Date
  }[]
}
```

### 3.4 Storage

**Local (sqlite):**
```sql
CREATE TABLE proposed_integrations (
  id              TEXT PRIMARY KEY,
  session_id      TEXT NOT NULL,
  user_id         TEXT NOT NULL,
  agent_id        TEXT NOT NULL,
  connector_type  TEXT NOT NULL CHECK (connector_type IN ('integration', 'mcp_server')),
  name            TEXT NOT NULL,
  tool            TEXT,
  use_case        TEXT NOT NULL,
  detected_from   TEXT NOT NULL CHECK (detected_from IN ('agent_need', 'manual_request')),
  context         JSONB NOT NULL,
  status          TEXT NOT NULL CHECK (status IN ('proposed', 'approved', 'rejected', 'integrated', 'blocked')),
  approved_by     TEXT,
  approved_at     TIMESTAMPTZ,
  rejection_reason TEXT,
  created_at      TIMESTAMPTZ NOT NULL
);
CREATE INDEX idx_proposed_integrations_status ON proposed_integrations(status);
CREATE INDEX idx_proposed_integrations_name ON proposed_integrations(name);
```

**Server (postgres):** Same schema with additional fields for integration metadata.

---

## 4. Eval Harness Enhancements (Weeks 21–22)

Update the roadmap tasks:

### 4.1 Existing (from roadmap)

- [ ] `@archon/eval`: session evaluation framework
- [ ] Eval suite per agent type (coding, documentation, incident)
- [ ] Deterministic replay for eval (no API calls; cached responses)
- [ ] Eval result logged to audit store
- [ ] `archon eval run --suite coding` command
- [ ] Benchmark dashboard (HTML)

### 4.2 New: Skill Quality & Learning

- [ ] Skill execution telemetry table + aggregation queries
- [ ] `SkillExecution` logged on every tool call (in audit store)
- [ ] Skill quality metrics computation (hourly batch)
- [ ] Heuristic engine: propose improvements when metrics breach thresholds
- [ ] Curator dashboard: pending skill improvements + trend view
- [ ] `archon skill metrics <skill_id>` CLI command

### 4.3 New: Integration Proposals

- [ ] `ProposedIntegration` table in audit store
- [ ] Agent SDK: `session.proposeIntegration()` API
- [ ] Curator dashboard: pending integrations, blocked list, frequency heatmap
- [ ] Web UI: integration proposal review + approval workflow
- [ ] Policy rule: `require_approval_for_new_connector` (default: true)
- [ ] `archon integration propose --name jira --reason "..."` CLI command

### 4.4 Metrics & Observability

- [ ] OpenTelemetry span: `skill.execution` with metrics
- [ ] Metrics: `skill_execution_duration_ms`, `skill_success_rate`, `skill_error_rate`
- [ ] Dashboard: skill quality trends over time
- [ ] Alert: trigger if skill success rate drops below threshold in a rolling window

---

## 5. Non-Goals

- **Auto-patching skills** — Humans approve all changes. No autonomous skill modification.
- **Self-modifying agents** — Agents cannot directly edit skills; they propose improvements for curator review.
- **Connector chaining** — Agents cannot compose new connectors from existing ones (future consideration).

---

## 6. Success Criteria (by end of week 22)

- [ ] Skill executions logged in audit store with telemetry
- [ ] Skill quality metrics computed and queryable
- [ ] At least 1 heuristic rule fires (e.g., "success rate < 70%") and proposes improvement
- [ ] Agent can call `session.proposeIntegration()` and see it stored + curator can review
- [ ] Curator dashboard shows pending proposals (skills + integrations)
- [ ] Documentation: "How to improve a skill" + "How to request a new integration"
- [ ] `archon eval run --suite coding` includes skill quality metrics in output

---

## 7. Implementation Order

1. **SkillExecution table + telemetry** (start of week 21)
2. **Heuristic engine + curator approval workflow** (mid week 21)
3. **ProposedIntegration schema + agent API** (mid week 21)
4. **Curator dashboard** (week 22)
5. **Documentation + polish** (end of week 22)

---

## References

- [TECH-SPEC.md](TECH-SPEC.md) — Storage layer, audit schema
- [SECURITY.md](SECURITY.md) — Approval gate patterns, operator controls
- [ROADMAP.md](ROADMAP.md) — Week 21–22 timeline
