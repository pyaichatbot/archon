# Spec: Autonomous Agent Orchestration & Paperclip Framework

**Status:** Draft v1.0  
**Owner:** Archon Core Team  
**Last updated:** 2026-07-04  
**Related:** [21-SPEC-EVAL-HARNESS-ENHANCED.md](21-SPEC-EVAL-HARNESS-ENHANCED.md), [01-PRD.md](01-PRD.md), [ROADMAP.md](ROADMAP.md)

---

## Overview

Archon enables **autonomous agent spawning and multi-agent orchestration** through the **Paperclip framework**. Agents form hierarchical teams (coordinator → workers → sub-workers), spawn dynamically based on task complexity and failure patterns, and improve skills autonomously. All spawning is governed by policy in governed mode, or cost-bounded in autonomous mode.

This spec defines:
1. **Paperclip orchestration framework** — team structure, messaging, lifecycle
2. **Autonomous spawning triggers** — eval failure, skill degradation, complexity heuristics
3. **Cost management & escalation** — budgets, pausing, curator notification
4. **Skill quality telemetry** — metrics, variant generation, auto-deployment
5. **Persistence & recovery** — ACID state, checkpoints, rollback

---

## 1. Paperclip Orchestration Framework

### 1.1 Team Structure

**Hierarchical tree model:**

```
Session (root execution context)
  └─ Coordinator (primary agent, task planner)
      ├─ Worker 1 (specialist: coding, docs, testing, etc.)
      │   └─ Sub-worker 1a (nested executor)
      │   └─ Sub-worker 1b (nested executor)
      ├─ Worker 2 (specialist)
      └─ Worker 3 (specialist)
```

**Coordinator role:**
- Receives user task
- Decomposes into subtasks
- Spawns workers with task assignments
- Aggregates results
- Handles worker failures (retry, reassign, escalate)

**Worker role:**
- Executes assigned subtask
- May spawn sub-workers if task is complex
- Reports progress and results back to coordinator
- Escalates failures to coordinator

**Sub-worker role:**
- Executes specific sub-subtask (leaf execution)
- No further spawning (max nesting depth = 3)
- Reports to parent worker

### 1.2 Shared Context

All agents in a team share:

- **Episodic memory:** Session history, tool calls, results (`.jsonl` log)
- **Semantic memory:** Learned patterns, context embeddings (SQLite with vec)
- **Tool registry:** Approved tools, MCP servers, capabilities
- **Cost tracking:** Per-worker spend, per-task budget remaining
- **Policy enforcement:** Shared policy engine, audit trail

**Isolation:** Each team (session) has its own context. Teams do NOT share memory across sessions.

### 1.3 Agent Lifecycle

**Spawn → Execute → Report → Terminate**

```
1. Spawn:
   - Coordinator decides worker needed
   - Create agent record in SQLite
   - Assign task + budget allocation
   - Load context (read-only copy of episodic/semantic)

2. Execute:
   - Worker runs in isolated context
   - All tool calls logged to audit trail
   - Metrics tracked (duration, tokens, cost)
   - Failures logged

3. Report:
   - Worker returns (success, failure, timeout)
   - Results written to audit log
   - Cost charged to worker + coordinator
   - Coordinator aggregates results

4. Terminate:
   - Release resources (context, memory)
   - Persist final state to SQLite
   - Clean up ephemeral data
```

### 1.4 Worker Communication

**Message protocol (async over shared audit log):**

```json
{
  "timestamp": "2026-07-04T21:45:00Z",
  "from_agent_id": "coordinator-0",
  "to_agent_id": "worker-1",
  "message_type": "task_assignment",
  "payload": {
    "task": "fix failing test in payments module",
    "budget": "$2.50",
    "tools": ["file_read", "bash", "git"],
    "context_ref": "session-abc123"
  }
}

{
  "timestamp": "2026-07-04T21:45:15Z",
  "from_agent_id": "worker-1",
  "to_agent_id": "coordinator-0",
  "message_type": "task_complete",
  "payload": {
    "status": "success",
    "result": "Test fixed, PR created #1234",
    "cost_used": "$1.80",
    "confidence": 0.95
  }
}
```

**Communication happens via audit log to ensure auditability.** No side channels.

---

## 2. Autonomous Spawning Triggers

### 2.1 Trigger Types & Thresholds

| Trigger | Condition | Action | Bounds |
|---------|-----------|--------|--------|
| **Eval Failure** | Any eval test fails | Spawn 3 variant agents (different prompt temperatures, instructions) | Max 3 attempts, fail after 3 |
| **Skill Degradation** | success_rate < 70% for ≥1h of data | Spawn skill-improvement agent to generate prompt candidates | Max $50 spend, 5 candidate variants |
| **Task Complexity** | recursion_depth > 3 OR subtask_count > 5 | Coordinator spawns specialist workers (coding, docs, testing, etc.) | Max workers = floor(budget_remaining / worker_cost_estimate) |
| **Cost Overshoot** | spent > 80% of run budget | PAUSE execution, checkpoint state, escalate to curator | Await approval before resuming |
| **Integration Gap** | Agent detects missing tool (attempted but unavailable) | Spawn discovery agent to find MCP/tool, test, propose | Cost cap $20, 10min timeout, curator approval required |
| **Timeout** | Agent execution > 5min (configurable) | Timeout agent, try variant or escalate | Per-worker timeout, not global |

### 2.2 Eval Failure Spawning

**Scenario:**
- Skill `python_review` fails eval test: "detect memory leak in snippet X"
- SkillQualityMetrics shows: success_rate=65% (down from 85% baseline)

**Action:**
```
1. Create 3 variant agents:
   - Variant A: Same prompt, temperature=0.5 (more focused)
   - Variant B: Revised instructions with more examples
   - Variant C: Different model (if enabled in policy)

2. Run each variant on same eval test
3. Score results
4. If any variant passes: spawn improvement workflow
5. If all fail: escalate to curator
```

### 2.3 Skill Degradation Spawning

**Scenario:**
- `python_review` skill used 200 times in last hour
- success_rate = 68% (threshold is 70%)
- latency_p95 = 45s (baseline is 20s)

**Action:**
```
1. Spawn SkillImprovementAgent
2. Generate 5 prompt variants:
   - More specific examples
   - Clearer instruction structure
   - Different task framing
   - Reduced scope (subset of capabilities)
   - Focus on failure cases

3. A/B test each variant:
   - Run against representative test suite (100 samples)
   - Score by success_rate + latency
   - Track cost per variant

4. Deployment:
   - Governed mode: curator reviews results, approves best variant
   - Autonomous mode: auto-deploy if success_rate > 75%
```

### 2.4 Complexity-Triggered Spawning

**Scenario:**
- User task: "Refactor payments module for multi-currency support"
- Coordinator decomposes: 
  - Schema migrations (subtask 1)
  - API endpoint rewrites (subtask 2)
  - Integration tests (subtask 3)
  - Documentation (subtask 4)

**Action:**
```
1. Coordinator estimates complexity:
   - 4 independent subtasks = need 4 workers
   - Each estimated to cost $1.25
   - Total budget remaining: $5.00
   - Can afford all 4? Yes.

2. Spawn 4 specialist workers:
   - Worker 1: "migrations" (DBA specialist)
   - Worker 2: "api" (backend specialist)
   - Worker 3: "testing" (QA specialist)
   - Worker 4: "docs" (documentation specialist)

3. Assign budget: $5 / 4 = $1.25 per worker
4. Parallel execution (if resources allow)
5. Aggregate results when all complete
```

### 2.5 Cost Overshoot Escalation

**Scenario:**
- Run budget: $5.00
- Current spend: $4.10 (82% of budget)
- Coordinator is about to spawn 2 more workers at $2.00 each

**Action (Autonomous Mode):**
```
1. Cost check fails: $4.10 + $4.00 = $8.10 > $5.00 budget
2. PAUSE execution
3. Save checkpoint:
   - Current worker states
   - Completed results
   - Audit log up to this point
4. Notify curator:
   - "Budget exceeded. $4.10 spent, $2.00 requested. Approve, reject, or increase budget?"
5. Await curator response:
   - Approve: resume with increased budget
   - Reject: rollback to last successful state
   - Increase budget: resume with new limit
```

**Action (Governed Mode):**
```
1. Cost check fails
2. Queue spawning request for curator review
3. Curator sees: "Request to spawn 2 workers ($4.00) would exceed budget ($5.00)"
4. Curator approves/rejects before spawning
```

---

## 3. Skill Quality Telemetry & Variants

### 3.1 SkillExecution Telemetry

**Logged per tool call:**

```json
{
  "skill_id": "python_review",
  "skill_version": "1.2.3",
  "execution_id": "exec-xyz123",
  "timestamp": "2026-07-04T21:45:00Z",
  "status": "success",
  "duration_ms": 8500,
  "tokens_in": 2100,
  "tokens_out": 450,
  "cost_usd": 0.087,
  "user_rating": 0.95,
  "eval_pass": true,
  "policy_denials": 0,
  "error_category": null,
  "model": "claude-opus-4.8",
  "session_id": "sess-abc"
}
```

### 3.2 SkillQualityMetrics Aggregation

**Computed hourly per skill:**

```json
{
  "skill_id": "python_review",
  "window": "2026-07-04T21:00:00Z to 2026-07-04T22:00:00Z",
  "execution_count": 245,
  "success_rate": 0.78,
  "latency_ms": {
    "p50": 6800,
    "p95": 15200,
    "p99": 28500
  },
  "cost_per_use_usd": 0.085,
  "error_distribution": {
    "timeout": 12,
    "policy_denial": 5,
    "model_error": 8,
    "eval_failure": 22
  },
  "trend": "degrading",
  "confidence": 0.92
}
```

### 3.3 Variant Generation

**When triggered (skill degradation or eval failure):**

1. **Variant A - Prompt clarity:**
   - Add concrete examples to prompt
   - Clarify expected output format
   - Highlight edge cases

2. **Variant B - Instruction structure:**
   - Reframe as step-by-step guide
   - Add reasoning sections
   - Simplify language

3. **Variant C - Scope reduction:**
   - Focus on subset of capability
   - Remove lower-confidence features
   - Add guardrails

4. **Variant D - Model swap (if allowed):**
   - Different model (Claude 3.5 Sonnet vs. Opus)
   - Different temperature (0.5 vs 1.0)
   - Different top_p

5. **Variant E - Context optimization:**
   - Fewer examples (reduce token load)
   - Compressed context
   - Sparse memory

### 3.4 Variant Deployment

**Governed Mode:**
```
1. Spawn SkillImprovementAgent
2. Generate variants
3. A/B test each (100 samples)
4. Curator reviews results
5. Curator approves best variant
6. Deploy (version incremented, old version kept as fallback)
```

**Autonomous Mode:**
```
1. Generate variants
2. A/B test each
3. Auto-deploy if success_rate > 75% AND cost < original
4. Audit: record variant, deployment decision, rollout strategy
5. Monitor new variant for 10 uses
6. If regresses: auto-rollback to previous version
```

---

## 4. Cost Management & Budgeting

### 4.1 Budget Hierarchy

```
Organization level:
  - Monthly model spend cap
  - Per-team budget allocation

Session level (per run):
  - Run budget (default $5 in CI, $20 in enterprise)
  - Auto-allocation to coordinator + workers

Worker level:
  - Individual worker budget
  - Carved from run budget
  - Tracked per-execution
```

### 4.2 Cost Tracking

**Real-time tracking:**

```json
{
  "session_id": "sess-abc123",
  "budget_total": 5.00,
  "spent": 3.45,
  "remaining": 1.55,
  "allocation": {
    "coordinator": { "budget": 1.00, "spent": 0.50 },
    "worker-1": { "budget": 2.00, "spent": 1.75 },
    "worker-2": { "budget": 2.00, "spent": 1.20 }
  },
  "warnings": [
    { "agent": "worker-2", "level": "warning", "msg": "60% budget used" },
    { "level": "critical", "msg": "Session at 69% budget, approaching limit" }
  ]
}
```

### 4.3 Overspend Handling

| Spend Level | Action |
|---|---|
| 0-50% | Normal execution |
| 50-80% | Warn agents (reduce sub-worker spawning) |
| 80%+ | **PAUSE**, escalate to curator, await decision |
| 100%+ | Execution halted, results rolled back to last checkpoint |

---

## 5. ACID Persistence & Recovery

### 5.1 State Storage

**SQLite tables:**

```sql
-- Session state
CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  mode TEXT, -- 'governed' or 'autonomous'
  budget_total REAL,
  spent REAL,
  status TEXT, -- 'running', 'paused', 'complete', 'failed'
  checkpoint_at TEXT, -- timestamp of last successful checkpoint
  created_at TEXT
);

-- Agent instances
CREATE TABLE agents (
  id TEXT PRIMARY KEY,
  session_id TEXT,
  type TEXT, -- 'coordinator', 'worker', 'sub_worker'
  parent_agent_id TEXT,
  task TEXT,
  status TEXT,
  cost_budget REAL,
  cost_used REAL,
  started_at TEXT,
  ended_at TEXT
);

-- Tool calls (SkillExecution)
CREATE TABLE tool_calls (
  id TEXT PRIMARY KEY,
  agent_id TEXT,
  session_id TEXT,
  skill_id TEXT,
  status TEXT,
  duration_ms INT,
  tokens_in INT,
  tokens_out INT,
  cost_usd REAL,
  eval_pass BOOLEAN,
  executed_at TEXT
);

-- Quality metrics (aggregated hourly)
CREATE TABLE skill_metrics (
  skill_id TEXT,
  window_start TEXT,
  window_end TEXT,
  execution_count INT,
  success_rate REAL,
  latency_p95 INT,
  cost_per_use REAL,
  PRIMARY KEY (skill_id, window_start)
);
```

### 5.2 Audit Log (`.jsonl`)

**Append-only, hash-chained:**

```jsonl
{"index":0,"timestamp":"2026-07-04T21:45:00Z","event":"session_start","session_id":"sess-abc","mode":"autonomous","budget":5.00,"hash":"abc123"}
{"index":1,"prev_hash":"abc123","timestamp":"2026-07-04T21:45:05Z","event":"agent_spawn","agent_id":"coordinator-0","parent_session_id":"sess-abc","hash":"def456"}
{"index":2,"prev_hash":"def456","timestamp":"2026-07-04T21:45:10Z","event":"tool_call","agent_id":"coordinator-0","tool":"plan","result":"success","hash":"ghi789"}
{"index":3,"prev_hash":"ghi789","timestamp":"2026-07-04T21:45:15Z","event":"agent_spawn","agent_id":"worker-1","parent_agent_id":"coordinator-0","budget":2.50,"hash":"jkl012"}
...
```

**Hash-chaining:** Each entry includes `prev_hash` of previous entry. Tamper detection: verify chain integrity from first to last entry.

### 5.3 Checkpoints

**Atomic checkpoint per phase:**

```
Plan phase completes
  → Write all plan state to SQLite
  → Write checkpoint record: { phase: "plan", timestamp: ..., state_hash: ... }
  → Append to audit log

Act phase completes
  → Write all execution state to SQLite
  → Write checkpoint record: { phase: "act", ... }

Verify phase completes
  → Write all verification results to SQLite
  → Write checkpoint record: { phase: "verify", ... }
```

**Crash recovery:** If session crashes mid-act, restart loads from last checkpoint (e.g., plan phase), resumes from there.

### 5.4 Rollback on Failure

**On escalation or failure:**

```
1. Identify "last successful checkpoint"
2. Query SQLite: SELECT state FROM checkpoints WHERE phase <= last_successful
3. Restore state:
   - Active agents: terminate
   - Pending changes: discard
   - Cost tracking: reset to checkpoint point
4. Notify curator with rollback point
5. Await decision: resume or abort
```

---

## 6. Governance Modes

### 6.1 Governed Mode (Default)

**All autonomous actions require curator approval:**

- Agent spawning
- Skill variant deployment
- Integration proposals
- Cost escalation

**Workflow:**

```
Spawn request
  → Queued for curator review
  → Curator sees: agent type, task, estimated cost, policy
  → Curator: approve, reject, modify
  → Approved: execute
  → Rejected: log decision, continue with alternative
```

**Curator dashboard shows:**
- Pending approvals
- Spawning history
- Cost trends
- Variant test results

### 6.2 Autonomous Mode

**All autonomous actions execute freely, bounded by:**
- Hard budget limits
- Policy enforcement
- Cost monitoring

**On overspend or failure:**

```
Overspend detected
  → PAUSE execution
  → Save checkpoint
  → Send webhook: {"event": "budget_exceeded", "session": ..., "spent": ..., "budget": ...}
  → Curator can review and approve increase
  → Autonomous execution resumes
```

---

## 7. Safety & Guardrails

### 7.1 Max Nesting Depth

- Coordinator spawns workers: depth 1
- Workers spawn sub-workers: depth 2
- Sub-workers CANNOT spawn: max depth = 2

**Rationale:** Prevents accidental runaway spawning chains.

### 7.2 Max Agents Per Session

- Hard limit: 50 agents per session
- Soft limit: warn at 30 agents
- On hit: pause spawning, escalate to curator

### 7.3 Timeout Guards

- Per-agent timeout: 5 min (configurable)
- Per-session timeout: 30 min (configurable)
- On timeout: agent marked as failed, escalate

### 7.4 Policy Enforcement

- Both modes respect policy
- Governed mode: curator gates spawning
- Autonomous mode: policy gates tool access, cost gates spawning

---

## 8. References

- [21-SPEC-EVAL-HARNESS-ENHANCED.md](21-SPEC-EVAL-HARNESS-ENHANCED.md) — SkillExecution telemetry, SkillQualityMetrics
- [01-PRD.md](01-PRD.md) — Goals, requirements
- [ROADMAP.md](ROADMAP.md) — Week 21-23 timeline
- [week-21-22-eval-harness.md](../tasks/week-21-22-eval-harness.md) — Implementation tasks

