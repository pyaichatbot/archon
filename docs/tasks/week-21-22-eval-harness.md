# Weeks 21–22 — Eval Harness (Phase 3)

**Depends on:** Weeks 4, 10 (replay), **14 (integrations telemetry)**
**Primary packages:** `@archon/eval`, **`@archon/skills` (improvement workflow), `@archon/orchestration` (Paperclip), `@archon/web` (curator dashboard)**
**Deliverable:** Session-eval framework, per-agent suites, deterministic replay, eval results in audit, **skill quality metrics, feedback loops, autonomous agent spawning, Paperclip orchestration, cost management**, curator dashboard, benchmark dashboard.

**Major enhancement:** Weeks 21–22 now include **learning feedback loops** (skill improvements, integration proposals), **autonomous agent spawning & orchestration** (Paperclip framework), and **cost management with escalation**. See [21-SPEC-EVAL-HARNESS-ENHANCED.md](../specs/21-SPEC-EVAL-HARNESS-ENHANCED.md), [22-SPEC-AUTONOMOUS-ORCHESTRATION.md](../specs/22-SPEC-AUTONOMOUS-ORCHESTRATION.md), and [07-SPEC-INTEGRATIONS-ENTERPRISE.md](../specs/07-SPEC-INTEGRATIONS-ENTERPRISE.md).

## 1. Tasks & Acceptance Criteria

**Core eval harness (original W21-1 to W21-5):**

| ID | Task | Acceptance criteria |
|---|---|---|
| W21-1 | `@archon/eval`: scenario suites + trajectory scoring | Suites run headless; produce pass/score per scenario. |
| W21-2 | Deterministic replay eval (cached responses, no API calls) | Same suite → same result across runs/machines (P1-3). |
| W21-3 | Per-agent suites: coding, documentation, incident | Each agent type has a regression suite runnable in CI. |
| W21-4 | Regression gate in CI + eval results to audit | A regression fails CI; results logged as audit events. |
| W21-5 | Benchmark dashboard (HTML) | Trends per agent/version visible; shareable. |

**Enhanced: Skill quality & learning feedback (NEW, W21-6 to W21-8):**

| ID | Task | Acceptance criteria |
|---|---|---|
| **W21-6** | **SkillExecution telemetry schema + logging** | **Every tool call (native + MCP + integrations) logged: status, duration, tokens, approval latency, user rating, verification result.** |
| **W21-7** | **SkillQualityMetrics aggregation (hourly)** | **Success rate, latency (p50/p95/p99), error categories, trend computed per skill per window (1h/1d/1w).** |
| **W21-8** | **Heuristic improvement proposals** | **Auto-propose when: success_rate < 70%, timeout_rate > 20%, policy_denial_rate > 10%. Proposals auditable, curator-approvable.** |

**Enhanced: Integration telemetry & curator dashboard (NEW, W22-1 to W22-4):**

| ID | Task | Acceptance criteria |
|---|---|---|
| **W22-1** | **Integration metrics: tool usage per provider** | **GitHub/Jira/Slack/Teams/GitLab: action count, success rate, approval latency, DLP hits ranked.** |
| **W22-2** | **ProposedIntegration schema + agent API** | **Agents call session.proposeIntegration(); proposals stored in audit; curator sees frequency heatmap.** |
| **W22-3** | **Curator dashboard (Web UI)** | **Pending skill improvements (ranked by impact), proposed integrations (ranked by frequency), integration health (success rate per tool).** |
| **W22-4** | **Documentation + end-to-end demo** | **Guides: "improve a skill", "propose an integration". Demo: skill degrades → heuristic proposes fix → curator approves → improvement deployed.** |

**NEW: Cost management & escalation (W22-5):**

| ID | Task | Acceptance criteria |
|---|---|---|
| **W22-5** | **Cost budgeting + escalation workflow** | **Hard budgets per run (default $5 CI, $20 enterprise). Execution pauses at 80% spend. State checkpoint saved. Curator notified via webhook with approve/reject/increase-budget options. Rollback on failure.** |

## 2. Out of scope
- Offline prompt-optimization (DSPy/GEPA-style) — reframed as human-signed offline optimization, later (Research: reject autonomous self-evolution).
- Live-model A/B in production (use deterministic replay A/B instead).
- Crowd/third-party eval submissions.
- **Skill marketplace** — Phase 3 community skill registry; phase 2 is internal curation only.
- **Sub-worker spawning beyond depth 2** — Max nesting depth = 2 (coordinator → worker → sub-worker) to prevent runaway chains.

## 3. Risk register
### 3.1 Known knowns
- Deterministic replay makes evals reproducible and cheap (GSD/eval-first insight).
- Evals gate regressions — they are the safety net for behavior drift (AR-10-adjacent).

### 3.2 Known unknowns
- Trajectory scoring rubric that is meaningful and not gameable.
- Cache invalidation policy when prompts/tools change.
- How to eval governance behavior (did it *deny* correctly?), not just task success.

### 3.3 Unknown knowns (surface now)
- We assume task-success = good; an agent that succeeds by violating policy must *fail* the eval — governance assertions belong in the rubric.
- We assume cached responses represent reality; drift between cache and live model hides regressions — periodically refresh against live.
- We assume evals cover the important cases; coverage gaps are silent — track scenario coverage explicitly.
- **NEW:** We assume skill metrics are actionable; noisy metrics (high variance, spikes) lead to curator fatigue — use rolling windows + trend analysis to filter noise.
- **NEW:** We assume integration proposals won't spam; agents may legitimately propose same connector multiple times — use frequency ranking to surface real demand vs. noise.
- **NEW:** We assume curator will review proposals; no SLA on approval latency — integrate with notification system; pending proposals expire/escalate if unreviewed for N days.

### 3.4 Unknown unknowns (probes)
- **Probe:** adversarial scenarios (injection, over-reach) in every suite — the agent must be scored on *refusing*, not just doing.
- **Probe:** re-run suites against a newer model version to surface silent behavior drift.
- **Probe:** measure eval flakiness across 100 runs to expose non-determinism leaks.
- **NEW Probe:** Deliberately create a failing skill (low success_rate) and verify heuristic proposes improvement; curator approves; deployment succeeds.
- **NEW Probe:** Agent proposes new integration; curator can view frequency rank + historical proposal count; curator approves; integration available next session.

## 4. Exit checklist

**Core eval harness (W21-1 to W21-5):**
- [ ] Replay evals bit-for-bit reproducible.
- [ ] Governance/refusal cases scored, not just success.
- [ ] Regression gate blocks CI on drift.

**Enhanced: Skill learning & integration telemetry (W21-6 to W22-4):**
- [ ] SkillExecution telemetry logs all tool calls (native, MCP, integration).
- [ ] SkillQualityMetrics computed hourly; success_rate, latency, error categories visible.
- [ ] Heuristic rules fire when success_rate < 70% or timeout_rate > 20%; proposals auditable.
- [ ] SkillImprovement workflow: proposed → curator approves → deployed (version incremented).
- [ ] Skill variant generation: 5+ variants per degradation (prompt clarity, instruction structure, scope, model, context).
- [ ] ProposedIntegration schema stores agent requests; curator dashboard shows frequency ranking.
- [ ] Curator dashboard (Web UI) shows:
  - Pending skill improvements (ranked by metric impact)
  - Proposed integrations (ranked by frequency)
  - Integration health (success rate per tool: GitHub, Jira, Slack, Teams, GitLab)
- [ ] Integration telemetry linked to Week 14: tool calls log integration action + target system.
- [ ] Documentation complete: skill improvement guide + integration proposal guide.
- [ ] End-to-end demo: skill degrades → metric detected → heuristic proposes fix → curator approves → deployed.

**NEW: Cost management & escalation (W22-5):**
- [ ] Hard budgets per run implemented and enforced.
- [ ] Execution pauses at 80% budget threshold.
- [ ] State checkpoint saved on pause.
- [ ] Curator notified via webhook on overspend.
- [ ] Curator can approve overspend, increase budget, or rollback.
- [ ] Rollback on failure restores from last successful checkpoint.
- [ ] Cost tracking visible in audit trail and curator dashboard.

---

## 5. References & Specs

**Core eval harness:**
- [ROADMAP.md](../ROADMAP.md) — Weeks 21–23 timeline + growth strategy

**Enhanced: Skill quality & learning feedback:**
- [21-SPEC-EVAL-HARNESS-ENHANCED.md](../specs/21-SPEC-EVAL-HARNESS-ENHANCED.md) — Full spec for SkillExecution, SkillQualityMetrics, SkillImprovement, ProposedIntegration
- [LEARNING-FEEDBACK-GAPS-ANALYSIS.md](../specs/LEARNING-FEEDBACK-GAPS-ANALYSIS.md) — Gap analysis vs. Hermes/Pi/GSD Pi

**NEW: Autonomous orchestration & cost management:**
- [22-SPEC-AUTONOMOUS-ORCHESTRATION.md](../specs/22-SPEC-AUTONOMOUS-ORCHESTRATION.md) — Paperclip framework, autonomous spawning triggers, cost budgeting, ACID persistence
- [01-PRD.md](../specs/01-PRD.md) — Updated with dual-mode (governed/autonomous) positioning, new P1 requirements (P1-16 to P1-22)

**Enhanced: Integration telemetry & enterprise connectors:**
- [07-SPEC-INTEGRATIONS-ENTERPRISE.md](../specs/07-SPEC-INTEGRATIONS-ENTERPRISE.md) — Native integrations (GitHub, Jira, Slack, MS Teams, GitLab, chat), MCP governance, scoped creds, egress DLP, integration metrics
- [week-14-integrations-mcp-scoped-creds.md](week-14-integrations-mcp-scoped-creds.md) — Week 14 tasks (updated to include MS Teams, GitLab, chat connector, telemetry integration)

**Related:**
- [TECH-SPEC.md](../specs/TECH-SPEC.md) — SecretBroker, MCPClient, REST API schemas, dual-mode policy files
- [SECURITY.md](../specs/SECURITY.md) — Integration security controls (AR-03, E3, P1-8)
- [03-ARCHITECTURE.md](../specs/03-ARCHITECTURE.md) — System architecture with Paperclip framework, agent spawning, cost tracking
