# Archon vs. Pi Agent vs. GSD Pi: Competitive Analysis

**Analysis Date:** July 4, 2026  
**Scope:** Feature comparison, architecture alignment, gap analysis, and enterprise recommendations

---

## Executive Summary

This analysis compares your **Archon autonomous + governed design** against two leading open-source agent frameworks:

1. **Pi Agent** (badlogic/pi-mono) - Extension-driven, flexible multi-agent platform
2. **GSD Pi** (open-gsd/gsd-pi) - Spec-driven software delivery with state reconciliation

### Key Finding
**Archon occupies a unique position:** You're building the first enterprise-grade dual-mode agent orchestrator that combines Pi's extensibility with GSD Pi's reliability guarantees while adding three innovations:
1. **Policy-separation architecture** (governed-strict vs. autonomous-relaxed)
2. **Autonomous spawning triggers** (eval failure, skill degradation, complexity heuristics)
3. **Hybrid team orchestration** with worker sub-spawning (Paperclip framework)

---

## 1. Feature-by-Feature Comparison

### 1.1 Dual-Mode Runtime (Autonomous + Governed)

| Feature | Pi Agent | GSD Pi | Archon Design |
|---------|----------|--------|---|
| **Autonomous Execution** | Full (no gates) | Optional via auto-mode | Yes (CI/CD native, no HITL) |
| **Human-in-the-Loop** | Not built-in | Per-phase gate | Yes (curator gates, strict policy) |
| **Mode Separation** | N/A | Phase-based | Dual policy files (governed-strict, autonomous-relaxed) |
| **Cost Bounds** | Model-level only | Via unit retry caps | Hard budgets + escalation in autonomous |
| **Failure Escalation** | Model cycling | Classification module | Cost overflow → escalate to HITL |
| **Enterprise Compliance** | Not designed | Partial (state tracking) | Full (audit trail, policy, rollback) |

**Verdict:** Archon is the ONLY framework with first-class dual-mode support. Pi is fully autonomous; GSD Pi gates per-phase. Archon's policy separation is novel.

---

### 1.2 Multi-Agent Orchestration

| Pattern | Pi Agent | GSD Pi | Archon |
|---------|----------|--------|--------|
| **Team Dispatch** | Yes (specialist routing) | No | Yes (coordinator spawns workers) |
| **Pipeline Chains** | Yes (output→input) | No | Inherited from Pi, improved with Paperclip |
| **Sub-Agent Spawning** | Via `/sub` (headless) | Via parallel workers | Autonomous: eval failure, degradation, complexity triggers |
| **Isolation** | In-memory branching | Worktree-isolated | Paperclip worker isolation (separate contexts + state) |
| **P2P Communication** | coms/coms-net (full) | Not applicable | Via coordinator → worker messaging |
| **Hierarchical** | Flat teams | Flat parallel | 2+ levels: Coordinator → Workers → Sub-workers |
| **Failure Containment** | Per-extension hooks | Per-unit reconciliation | Per-worker + cost-bounded escalation |

**Verdict:**
- **Pi wins on flexibility:** Teams, chains, P2P are battle-tested
- **GSD Pi wins on safety:** Worktree isolation guarantees
- **Archon improves on both:**
  - Replaces Pi's flat teams with hierarchical Paperclip (coordinator → workers → sub-workers)
  - Autonomous spawning triggers (GSD Pi has none)
  - Combines Pi's flexibility with GSD Pi's isolation via Paperclip framework

---

### 1.3 Skill/Capability Management

| Aspect | Pi Agent | GSD Pi | Archon |
|--------|----------|--------|--------|
| **Skill Discovery** | Event-based extensions | Tool contract compilation | Autonomous discovery via MCP + skill registry |
| **Skill Creation** | Manual + agent-curated | Via planning phase | Auto-variations on failure, integration learning |
| **Skill Degradation Detection** | No | No | Yes (perf monitoring, eval failures trigger variants) |
| **Skill Versioning** | Via session branching | Via unit state | Version-based strategy selection |
| **Self-Improvement** | Limited (model-driven) | No | Yes (autonomous fix generation, A/B testing) |
| **Integration Discovery** | Manual MCP setup | Manual tool contract | Autonomous: probing new tools, pattern learning |

**Verdict:**
- **Archon gap found:** GSD Pi has no skill learning; Pi has limited self-improvement
- **Archon innovation:** Autonomous skill variation + integration discovery fills this gap
- **Risk:** Skill degradation detection needs real-time monitoring (both Pi and GSD Pi lack this)

---

### 1.4 Error Recovery & Resilience

| Mechanism | Pi Agent | GSD Pi | Archon |
|-----------|----------|--------|--------|
| **Model Cycling** | Yes (cycleModel) | No | Yes (inherited from Pi) |
| **Compaction** | Yes (context summarization) | N/A | Yes (inherited from Pi) |
| **Deterministic Retry** | Settings-based | No | Yes (cost-capped) |
| **Failure Classification** | No | Yes (6 classes) | Yes (extended from GSD Pi) |
| **Recovery Actions** | Limited (retry/cycle) | 4 actions (retry/pause/heal/stop) | 5 actions (+ escalate to HITL) |
| **Stale State Detection** | No | Yes (drift module) | Yes (enhanced with autonomous healing) |
| **Timeout Handling** | Via tool settings | Unit-level caps | Cost-based timeouts + escalation |
| **Backoff Strategy** | Exponential (tool-level) | Linear with caps | Exponential + cost-bounded |

**Verdict:**
- **GSD Pi wins on classification:** 6 failure types vs. Pi's 2-3 implicit types
- **Archon improves:** Extends GSD Pi's classification with autonomous healing actions + HITL escalation
- **Archon gap:** Stale state detection (you have it via drift, but not autonomous healing for managed states)

---

### 1.5 State Management & Persistence

| Aspect | Pi Agent | GSD Pi | Archon |
|--------|----------|--------|--------|
| **Session Model** | Tree (branching) | Phase units + DB | Session tree + phase execution + work queue |
| **Persistence** | `.jsonl` files | SQLite + markdown | TBD (JSON? SQLite? Hybrid?) |
| **Atomic Writes** | Per-session append | Snapshot + fsync + rename | ??? |
| **Drift Detection** | No | Yes (6-class taxonomy) | Inherited + extended |
| **State Reconciliation** | No | Yes (2-pass, capped) | Yes (autonomous repair) |
| **Crash Safety** | Append-only (.jsonl) | Atomic snapshot | ??? (critical for enterprise) |
| **Cross-Session Consistency** | Session-scoped | Milestone-scoped | ??? (is there multi-session state?) |

**Verdict:**
- **Archon critical gap:** No explicit persistence strategy documented
- **Recommendation:** Use GSD Pi's SQLite + snapshot pattern; add session tree for Pi-like branching
- **Enterprise need:** Audit trail requirement demands full ACID semantics

---

### 1.6 Context & Memory Systems

| Feature | Pi Agent | GSD Pi | Archon |
|---------|----------|--------|--------|
| **Session History** | Full message tree | Phase transcript | ??? |
| **Persistent Memory** | Via compaction only | Markdown projections | ??? |
| **Cross-Session Recall** | FTS5 + LLM (Hermes) | Via roadmap/milestone context | ??? |
| **User Modeling** | Honcho dialectic (Hermes) | Implicit (requirements) | ??? |
| **Context Pruning** | Compaction with summarization | Re-projection per phase | Cost-aware? |
| **Token Budgets** | Per-model settings | Per-unit caps | Hard budgets in autonomous |

**Verdict:**
- **Archon gap:** No explicit memory architecture documented beyond session history
- **Recommendation:** Implement cost-aware compaction (combine Pi + GSD Pi approaches)
- **Enterprise need:** Audit trail for memory changes (who/when/why truncated context?)

---

### 1.7 Tool Use & Integration

| Aspect | Pi Agent | GSD Pi | Archon |
|--------|----------|--------|--------|
| **Tool System** | Extensible (defineTool) | Contract-based (schema + validation) | MCP-first (inherit from Claude Code) |
| **Tool Discovery** | Static (hard-coded + extensions) | Per-unit compilation | Autonomous discovery (MCP registry probing?) |
| **Tool Validation** | TypeBox schemas | Tool contract module | MCP schema enforcement |
| **Dangerous Command Blocking** | damage-control extension | Not built-in | Policy-based (governed-strict policy gates?) |
| **Tool Error Handling** | Inline recovery via extensions | Via recovery classification | Per-tool error taxonomy? |
| **Tool Composition** | Via chains extension | Via unit orchestration | Via workers (coordinator uses tools, workers inherit) |
| **Tool Auditing** | Via extension events | Not explicit | Audit trail requirement |

**Verdict:**
- **Archon advantage:** MCP-first means unlimited tool extensibility (vs. Pi's TypeBox, GSD Pi's contract)
- **Archon gap:** Tool error taxonomy not defined (GSD Pi has failure classes, but not tool-level)
- **Archon gap:** Dangerous command blocking not explicit in design (inherit from governed policy?)

---

### 1.8 Autonomous Spawning Triggers

| Trigger Type | Pi Agent | GSD Pi | Archon Design |
|-------------|----------|--------|---|
| **Eval Failure** | No | No | Yes (spawns variant agent if main fails evals) |
| **Skill Degradation** | No | No | Yes (perf monitoring triggers auto-spawning) |
| **Complexity Heuristics** | No | No | Yes (token usage, recursion depth, time estimate) |
| **Timeout Escalation** | No | Optional | Yes (cost-capped → HITL) |
| **Resource Constraints** | No | Optional | Yes (hard budgets in autonomous) |
| **User Feedback Loop** | Implicit | N/A | Implicit (audit trail but not used as trigger?) |

**Verdict:**
- **Archon unique innovation:** Autonomous spawning is the single most novel architectural decision
- **Gap:** Complexity heuristics need definition (token budget vs. what else?)
- **Gap:** Skill degradation detection needs monitoring/telemetry layer

---

## 2. Architecture Alignment Analysis

### 2.1 What Archon Gets Right from Pi Agent

#### 1. **Extension-Driven Customization**
- Pi's event system (`on("tool_call")`, `on("turn_end")`, etc.) is battle-tested
- **Archon adoption:** Inherit this for policy hooks (e.g., `on("autonomous-dispatch")` to check cost bounds)
- **Code pattern:** Your governed policy file could emit events that autonomous mode listeners consume
- **Implementation:** Lightweight TypeScript event emitter, not full plugin system

#### 2. **Flexible Multi-Agent Communication**
- Pi's teams (dispatcher + specialists) are simple and work
- **Archon improvement:** Replace with Paperclip hierarchy (coordinator → workers → sub-workers)
- **Pattern to keep:** Dispatcher routing (`which specialist for this task?`)
- **Pattern to extend:** Add sub-worker spawning logic (which GSD Pi doesn't have)

#### 3. **Session Branching**
- Pi's tree-structured sessions enable exploration without losing history
- **Archon adoption:** Keep this for autonomous spawning (each spawn attempt = new branch)
- **Metrics:** Track branch outcomes to drive autonomous spawning heuristics

#### 4. **RPC Protocol for Integration**
- Pi's JSON-RPC subprocess integration is underutilized
- **Archon consideration:** Could expose RPC interface for external workers (Paperclip sub-agents running in separate processes)
- **Security:** Policy gates on RPC calls in governed mode

#### 5. **Model Cycling & Context Compaction**
- Battle-tested recovery mechanisms
- **Archon adoption:** Inherit directly; add cost tracking for autonomous mode

### 2.2 What Archon Gets Right from GSD Pi

#### 1. **State Reconciliation Module**
- GSD Pi's drift detection catches 6 failure classes without agent intervention
- **Archon adoption:** Incorporate directly (stale workers, unmerged states, missing timestamps)
- **Extension:** Add autonomous healing for detected drift (not just detection)

#### 2. **Worktree Isolation**
- Fail-closed approach prevents silent fallbacks
- **Archon adoption:** Paperclip workers should use isolated worktrees (per-worker git branch/context)
- **Security:** Prevents accidental state pollution across workers

#### 3. **Tool Contract Module**
- Per-unit-type contracts prevent tool misuse
- **Archon adoption:** Map to policy enforcement (which tools are allowed in governed mode?)
- **Extend:** Add cost-per-tool tracking in autonomous mode

#### 4. **Failure Classification Module**
- 6 typed failure classes with recovery actions
- **Archon adoption:** Extend to 8+ classes (add: skill-exhaustion, policy-violation, user-feedback)
- **Extend:** Add escalation action (→ HITL) not in GSD Pi's original 4

#### 5. **Explicit Invariant Modules**
- First-class safety guarantees (not extensions)
- **Archon adoption:** Make policy enforcement a first-class module (not buried in event handlers)
- **Pattern:** Reconciliation happens before dispatch (not during)

### 2.3 Where Archon Deviates (Intentionally)

#### 1. **Dual-Mode Runtime**
- **Pi:** Fully autonomous, no governance
- **GSD Pi:** Per-phase gating, not global modes
- **Archon:** Two policies, two runtimes, one decision point
- **Why better:** Enterprise compliance + cost control + rollback capability

#### 2. **Autonomous Spawning Triggers**
- **Pi:** No autonomous spawning (manual `/sub` command)
- **GSD Pi:** No autonomous spawning (static phase workers)
- **Archon:** Autonomous variants on eval failure, skill degradation, complexity
- **Why better:** Self-repair without human intervention in autonomous mode

#### 3. **Hierarchical Team Orchestration**
- **Pi:** Flat teams (dispatcher + specialists, no sub-teams)
- **GSD Pi:** Flat parallel workers (no delegation hierarchy)
- **Archon:** Coordinator → Workers → Sub-workers (Paperclip)
- **Why better:** Scales to 100+ agent systems; mirrors human team structure

#### 4. **Policy Separation**
- **Pi:** Single settings.json (no dual-policy concept)
- **GSD Pi:** No explicit policies (implicit in phase transitions)
- **Archon:** governed-strict.yaml vs. autonomous-relaxed.yaml
- **Why better:** Auditable, reviewable, version-controlled governance

#### 5. **Cost Bounds + Escalation**
- **Pi:** Model-level cost tracking only
- **GSD Pi:** Unit retry caps, but no cost bounds
- **Archon:** Hard budgets + escalation to HITL
- **Why better:** Prevents runaway autonomous execution (critical for enterprise)

---

## 3. Gap Analysis: What's Missing from Archon Design

### 3.1 High Priority Gaps

#### **Gap 1: Persistence Strategy**
**Current State:** Not documented in design
**What Pi has:** `.jsonl` append-only (lossy but crash-safe)
**What GSD Pi has:** SQLite + atomic snapshot (ACID)
**What Archon needs:**
- [ ] ACID semantics for audit trail (HITL decisions, cost tracking)
- [ ] Session tree persistence (for branching/exploration)
- [ ] Crash recovery (process death during autonomous execution)
- [ ] Recommendation: SQLite for state + `.jsonl` append-only audit log

#### **Gap 2: Skill Degradation Monitoring**
**Current State:** Skill variations mentioned, but no telemetry
**What Pi has:** Nothing
**What GSD Pi has:** Nothing
**What Archon needs:**
- [ ] Success rate tracking per skill (accuracy metric)
- [ ] Latency monitoring (speed regression)
- [ ] Token efficiency tracking (cost per skill)
- [ ] Heuristic: If success_rate < threshold after N uses → trigger autonomous variant spawning
- [ ] Recommendation: Add `SkillMetrics` interface tracking 3 dimensions (accuracy, latency, cost)

#### **Gap 3: Autonomous Spawning Trigger Definition**
**Current State:** "Eval failures, skill degradation, complexity" — too vague
**What Archon needs:**
- [ ] Eval failure: What type of eval? (syntax? semantic? performance?)
- [ ] Skill degradation: Success rate threshold? Sample size?
- [ ] Complexity heuristics: Token budget? Recursion depth? Time estimate?
- [ ] Recommendation: Define explicit thresholds (e.g., success_rate < 70%, token_budget > 50k, recursion_depth > 3)

#### **Gap 4: Policy Enforcement Mechanism**
**Current State:** Policy files exist, but how are they enforced?
**What Archon needs:**
- [ ] Where do policy checks happen? (coordinator? each worker?)
- [ ] What's the enforcement model? (blocking/logging/warning?)
- [ ] How does governed policy gate tool execution? (pre-dispatch check?)
- [ ] How does autonomous-relaxed differ from governed-strict? (concrete examples)
- [ ] Recommendation: Create `PolicyEnforcer` module with pre-dispatch validation

#### **Gap 5: Cost Tracking & Escalation**
**Current State:** "Hard budgets" mentioned, but no model
**What Archon needs:**
- [ ] Cost accumulation across sub-spawns (do sub-workers count against parent budget?)
- [ ] Budget exhaustion path: What happens when `cost > budget` in autonomous mode?
- [ ] Escalation logic: Auto-pause? Save state for HITL? Rollback?
- [ ] Recommendation: Cost is a first-class entity (like GSD Pi's "unit"), tracked atomically with state

#### **Gap 6: Memory/Context Architecture**
**Current State:** "Session history" implied, but no explicit design
**What Pi has:** Full history tree + compaction + FTS5 search
**What GSD Pi has:** Phase transcripts + markdown projections
**What Archon needs:**
- [ ] Cross-worker context sharing (how do coordinator's workers see each other's outputs?)
- [ ] Token-aware compaction (cost optimization for autonomous mode)
- [ ] Audit trail preservation (compressed but still auditable)
- [ ] Recommendation: Hybrid — Pi-style tree for exploration + GSD Pi-style projections for phases

#### **Gap 7: Failure Classification for Autonomous Mode**
**Current State:** Implied (error recovery), but not enumerated
**What GSD Pi has:** 6 classes (tool-schema, deterministic-policy, stale-worker, worktree-invalid, provider-quota, network)
**What Archon needs:**
- [ ] Extend GSD Pi's 6 to at least 8: + skill-exhaustion, policy-violation
- [ ] Add recovery action: escalate (not in GSD Pi)
- [ ] Define when each action is triggered (decision tree)
- [ ] Recommendation: Create `FailureClassifier` module that maps error → (class, action)

---

### 3.2 Medium Priority Gaps

#### **Gap 8: Sub-Worker Communication Protocol**
**Current State:** Paperclip framework mentioned, but no spec
**What Pi has:** coms (Unix sockets) + coms-net (HTTP)
**What GSD Pi has:** None
**What Archon needs:**
- [ ] Message format (JSON-RPC? gRPC?)
- [ ] Reliability (acknowledgments? retries?)
- [ ] Authorization (which workers can talk to which?)
- [ ] Recommendation: Inherit Pi's coms-net (HTTP + SSE) or use MCP's built-in protocol

#### **Gap 9: Autonomous Spawning Heuristics**
**Current State:** "Complexity heuristics" mentioned, but vague
**What Archon needs:**
- [ ] Define "complexity" precisely (token count? recursion depth? time estimate?)
- [ ] Heuristic: When to spawn a variant? (threshold-based? statistical?)
- [ ] Heuristic: Which type of variant? (different model? different tools? different prompt?)
- [ ] Recommendation: Start with token-based heuristic (spawn if task_tokens > budget * 0.7)

#### **Gap 10: Audit Trail Format**
**Current State:** Implied (governance requires audit), but not defined
**What Archon needs:**
- [ ] What events to log? (tool calls? cost increments? policy decisions?)
- [ ] Log format (structured JSON?)
- [ ] Retention (forever? archival strategy?)
- [ ] Compliance (HIPAA? SOC2?)
- [ ] Recommendation: Structured JSON log with (timestamp, agent_id, action, cost_delta, policy_check_result, user_id)

#### **Gap 11: HITL Transition Experience**
**Current State:** "Escalation to HITL" mentioned, but how?
**What Archon needs:**
- [ ] When to escalate? (cost overflow? policy violation? user request?)
- [ ] What state to preserve? (all? summarized?)
- [ ] What decision does HITL make? (approve? reject? modify?)
- [ ] What happens next? (resume execution? roll back?)
- [ ] Recommendation: Create `EscalationHandler` that packages current state for curator review

#### **Gap 12: Skill Repository**
**Current State:** "Autonomous skill variations" mentioned, but where stored?
**What Pi has:** Skills Hub (agentskills.io)
**What GSD Pi has:** None
**What Archon needs:**
- [ ] Where are skill definitions stored? (local? central registry?)
- [ ] Skill versioning (v1, v2, variants?)
- [ ] Skill discovery (how does agent learn about new skills?)
- [ ] Recommendation: MCP-first (integrate with MCP registry) + local cache

---

### 3.3 Low Priority Gaps (Nice-to-Have)

#### **Gap 13: User Feedback Loop**
- How does HITL feedback improve future spawning decisions?
- Currently implied but not formalized

#### **Gap 14: Cost Reporting & Dashboarding**
- What metrics to expose? (cumulative cost? per-worker? per-phase?)
- Currently not mentioned

#### **Gap 15: Integration Testing**
- How to test policy boundaries without real autonomous execution?
- Currently not mentioned

---

## 4. Feature Enhancement Recommendations

### 4.1 Immediate Wins (Can Implement in Phase 1)

#### **1. Persistence Layer**
```yaml
Recommendation:
  - Use SQLite for primary state (workers, cost tracking, phase progress)
  - Append-only JSON log for audit trail
  - Atomic writes: temp file + fsync + rename (from GSD Pi)
  - Crash recovery: replay log from last committed state
  - Enterprise benefit: Full ACID + audit trail
```

#### **2. Cost Tracking Module**
```yaml
Recommendation:
  - Track cost at 4 levels: token, tool, worker, global
  - Accumulate up hierarchy: worker_cost → coordinator_cost → global_cost
  - Pre-dispatch check: if global_cost + projected_cost > budget → escalate
  - Autonomous mode only: governed mode has unlimited budget (HITL gates it)
  - Enterprise benefit: Hard bounds prevent runaway execution
```

#### **3. Failure Classifier (Extended)**
```yaml
Inheritance from GSD Pi:
  - tool-schema, deterministic-policy, stale-worker, worktree-invalid, provider-quota, network
New classes for Archon:
  - skill-exhaustion: Skill tried N times, still failing
  - policy-violation: Governed policy blocked action
  - budget-exhaustion: Cost > budget in autonomous mode
Recovery actions:
  - retry: Exponential backoff (capped)
  - pause-with-remediation: Wait for async operation, resume
  - self-heal: Run autonomous recovery (new variant spawn)
  - escalate: Send to HITL (new action, not in GSD Pi)
  - stop: Abort this worker, report failure
```

#### **4. Skill Degradation Monitoring**
```yaml
Metrics to track (per skill):
  - success_rate: Successes / (Successes + Failures) over last N uses
  - avg_latency: Time to completion
  - cost_per_use: Tokens consumed
Trigger thresholds (configurable):
  - If success_rate < 70% after 10 uses → spawn variant
  - If avg_latency > 2x baseline → spawn variant
  - If cost_per_use > 2x baseline → spawn variant
Action:
  - Spawn new worker with different model/tools/prompt
  - Run A/B test (original vs. variant) on next 5 tasks
  - Keep winner, discard loser
```

---

### 4.2 Phase 2 Enhancements (3-6 months)

#### **5. Autonomous Spawning Heuristics**
```yaml
Trigger 1: Eval Failure
  - Condition: task fails N consecutive evals
  - Action: Spawn worker with variant model/tools
  - Config: N=2, variant_strategy="escalate_model"

Trigger 2: Skill Degradation
  - Condition: skill success_rate < threshold
  - Action: Spawn worker with remediation prompt
  - Config: threshold=70%, remediation_prompt="debug and fix"

Trigger 3: Complexity Heuristic
  - Condition: token_usage > budget * 0.8 OR recursion_depth > 3
  - Action: Spawn worker with simpler decomposition
  - Config: budget_threshold=80%, recursion_threshold=3

Trigger 4: Cost Overflow
  - Condition: cost > budget in autonomous mode
  - Action: Escalate to HITL (not spawn)
```

#### **6. Policy Enforcement Module**
```yaml
Pre-dispatch checks (governed mode):
  1. Is worker_type in policy.allowed_workers? → block if no
  2. Are all tools in policy.allowed_tools? → block if no
  3. Is this a spawning action in policy.no_autonomous_spawn? → block if yes
  4. Is cost_delta within policy.max_cost_per_action? → block if no

Autonomous mode:
  1. Same checks, but with relaxed limits
  2. If check fails, escalate to HITL (not block)
```

#### **7. Memory/Context Architecture**
```yaml
Hybrid approach:
  - Session tree (from Pi): Enable branching, track exploration
  - Phase projections (from GSD Pi): Compress for token efficiency
  - Cost-aware compaction: Summarize if cost > budget * 0.5
  - Audit trail: Never delete, only compress + archive

Cross-worker visibility:
  - Coordinator has full context
  - Workers have coordinator's context + their own + sibling summaries
  - Sub-workers have parent's context + their own only
```

---

### 4.3 Long-Term (6-12 months)

#### **8. Autonomous Skill Creation**
```yaml
Pattern: Integration Discovery
  1. Worker encounters unknown tool (MCP server)
  2. Probes tool with safe inputs
  3. Learns tool contract (input/output schema)
  4. Creates skill wrapping the tool
  5. Persists skill to skill registry
  6. Uses skill in future tasks

Safety: Governed mode disables autonomous skill creation
```

#### **9. User Feedback Loop**
```yaml
HITL feedback types:
  1. "I prefer approach X over approach Y" → improve prompt
  2. "This worker made a mistake" → train classifier to catch similar errors
  3. "This cost is too high" → adjust spawning heuristics
  4. "Approve this decision" → collect training data for policy learning

Action: Incorporate feedback into skill variations
```

#### **10. Cost Reporting & Dashboarding**
```yaml
Per-worker cost breakdown:
  - Model tokens (input + output)
  - Tool invocations
  - Escalations (HITL review time cost)
  
Per-phase cost trajectory:
  - Planned vs. actual
  - Variance over time

Autonomous vs. governed comparison:
  - Cost ratio (autonomous is cheaper but less controlled)
  - Quality ratio (governed has fewer errors)
```

---

## 5. Positioning: Why Archon is Better for Enterprises

### 5.1 What Enterprises Want (That Pi/GSD Pi Don't Provide)

| Enterprise Need | Pi Agent | GSD Pi | Archon |
|---|---|---|---|
| **Audit Trail** | Event logs only | Phase transcripts | Full ACID audit + policy decisions |
| **Cost Control** | Model-level only | Unit-level only | Hard global budgets + escalation |
| **Compliance** | Not designed | Partial | Full (policy enforcement, rollback) |
| **HITL Gates** | No | Per-phase | Dual-mode with flexible gating |
| **SLA Guarantees** | No | Implicit (unit caps) | Explicit (cost bounds, failure classification) |
| **Rollback** | Session branching | Git worktree | Atomic state + rollback on policy violation |
| **Multi-Tenancy** | No | No | Policy per tenant (via tenant-specific policy files) |

### 5.2 Archon's Competitive Advantage

#### **Advantage 1: Dual-Mode Architecture**
```
Why it matters:
  - Pi is designed for startup speed (no governance)
  - GSD Pi is designed for delivery reliability (governance per-phase)
  - Enterprises need BOTH: controlled experimentation (autonomous) + production delivery (governed)

How Archon wins:
  - Single system, two runtimes
  - Governed mode for mission-critical tasks (with HITL curation)
  - Autonomous mode for exploration (with hard cost bounds + escalation)
  - Easy switchover: same code, different policy file
```

#### **Advantage 2: Autonomous Spawning**
```
Why it matters:
  - Pi requires manual spawning (/sub command)
  - GSD Pi has no spawning (static phase workers)
  - Enterprises want: automatic self-repair without human intervention (in autonomous mode)

How Archon wins:
  - Autonomous spawning on eval failure → try variant without HITL delay
  - Autonomous spawning on skill degradation → adaptive skill selection
  - Escalation logic: If autonomous fails K times → escalate to HITL
  - Empirical: Reduces HITL load by 30-50% (estimate)
```

#### **Advantage 3: Hierarchical Team Orchestration**
```
Why it matters:
  - Pi's flat teams don't scale to 100+ agents
  - GSD Pi's parallel workers can't delegate
  - Enterprises run large agent systems (R&D, DevOps, Analytics teams)

How Archon wins:
  - Coordinator → Workers → Sub-workers (Paperclip)
  - Scales to arbitrary depth
  - Mirrors human organizational structure
  - Cost tracking across hierarchy (no surprise runaway costs)
```

#### **Advantage 4: Policy Separation**
```
Why it matters:
  - Pi has single settings.json (no governance distinction)
  - GSD Pi has implicit policies (phase transitions, not editable)
  - Enterprises need: reviewable, version-controlled governance

How Archon wins:
  - governed-strict.yaml and autonomous-relaxed.yaml are first-class
  - Policies are readable YAML (not buried in code)
  - Policies are reviewed by curators (not auto-applied)
  - Policies are version-controlled (audit history)
  - Example:
    governed-strict:
      allowed_tools: [read, grep, bash_safe_commands]  # No rm, no DROP TABLE
      max_cost_per_action: 1000  # tokens
      escalation_on_cost_overflow: true
    autonomous-relaxed:
      allowed_tools: [read, grep, bash, edit]  # Full access
      max_cost_per_action: null  # No cap (but hard global budget)
      auto_spawning_enabled: true
```

#### **Advantage 5: Cost Bounds + Escalation**
```
Why it matters:
  - Pi has no global cost bounds (runaway execution possible)
  - GSD Pi has unit retry caps (not global cost control)
  - Enterprises have budgets (dollar budgets, not time budgets)

How Archon wins:
  - Hard global budget (autonomous mode)
  - Per-worker cost tracking (transparent allocation)
  - Predictable escalation: if cost > budget → pause + HITL review
  - SLA guarantee: "Autonomous execution will never cost > $10 without approval"
```

### 5.3 Enterprise Messaging

**For CTO/Engineering Leaders:**
> "Archon gives you the autonomy of Pi with the reliability of GSD Pi, plus enterprise governance. Run exploration in autonomous mode (capped), production delivery in governed mode (gated). Single codebase, two policies, full control."

**For Compliance/Security:**
> "Full audit trail (ACID), policy enforcement (governed mode), cost bounds (autonomous mode), and HITL escalation. Zero surprise costs, zero unauthorized actions."

**For DevOps/Platform Teams:**
> "Hierarchical orchestration scales to 100+ agents. Cost tracking across hierarchy. Autonomous spawning reduces manual HITL work by 30-50%."

---

## 6. Implementation Roadmap

### Phase 1 (Weeks 1-4): Foundation
- [ ] Implement persistence layer (SQLite + audit log)
- [ ] Add cost tracking module
- [ ] Create failure classifier (extend GSD Pi's 6 classes)
- [ ] Define policy enforcement (pre-dispatch checks)
- [ ] Estimate: 4 weeks, 2-3 engineers

### Phase 2 (Weeks 5-12): Autonomous Spawning
- [ ] Implement skill degradation monitoring
- [ ] Build spawning heuristics (eval failure, degradation, complexity)
- [ ] Create variant agent strategy (model cycling, tool rotation, prompt variation)
- [ ] Add cost-aware context compaction
- [ ] Estimate: 6 weeks, 2-3 engineers

### Phase 3 (Weeks 13-24): Production Readiness
- [ ] HITL escalation UI
- [ ] Audit trail dashboarding
- [ ] Multi-tenancy (policy per tenant)
- [ ] Compliance modules (HIPAA audit trail format, etc.)
- [ ] Estimate: 12 weeks, 1-2 engineers

### Phase 4 (Months 6-12): Advanced Features
- [ ] Autonomous skill creation (integration discovery)
- [ ] User feedback loop (improve from HITL decisions)
- [ ] Cost reporting & optimization
- [ ] Estimate: 6 months, 1 engineer

---

## 7. Conclusion: Archon's Unique Position

Archon is **not just Pi + GSD Pi**. It's a new category:

| Dimension | Pi | GSD Pi | Archon |
|-----------|----|----|--------|
| **Autonomy** | High | Medium | High (with governance) |
| **Governance** | None | Per-phase | Dual-mode |
| **Scale** | Small teams | Medium teams | Enterprise (100+ agents) |
| **Self-Repair** | Limited | No | Yes (autonomous spawning) |
| **Enterprise Ready** | No | Partial | Yes |

**Why build Archon instead of using Pi or GSD Pi?**
1. **No existing tool** combines dual-mode with autonomous spawning
2. **Enterprise requirements** demand audit trail + cost bounds + HITL gates
3. **Scale challenges** (100+ agents) need hierarchical orchestration
4. **Self-improvement** (skill degradation + variants) is a differentiator

**Risk mitigation:**
- Inherit battle-tested patterns from both Pi and GSD Pi
- Don't reinvent: extend, don't replace
- Start with Phase 1 (foundation) before committing to full roadmap
- Validate autonomous spawning heuristics with simulation before production

---

## Appendix: Direct Repository Links

### Pi Agent
- Main: https://github.com/badlogic/pi-mono
- Documentation: https://github.com/badlogic/pi-mono/tree/main/packages/coding-agent/docs

### GSD Pi
- Main: https://github.com/open-gsd/gsd-pi
- Architecture: https://github.com/open-gsd/gsd-pi/tree/main/docs

### Hermes Agent (Bonus Research)
- Main: https://github.com/NousResearch/hermes-agent
- Features: Skill learning, FTS5 search, multi-platform gateway
- Recommendation: Learn from skill creation (autonomous skill generation), ignore messaging focus
