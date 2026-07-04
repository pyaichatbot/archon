# Learning & Feedback Gaps Analysis

**Date:** 2026-07-04  
**Scope:** Assessment of self-learning and connector discovery capabilities vs. Hermes, Pi, GSD Pi

---

## Executive Summary

Your Archon specs are **strong on governance** (signing, approval gates, audit) but **underdeveloped on learning loops**.

This document identifies three critical gaps in the original week 21–22 eval harness:

1. **No skill quality metrics** — Nowhere to track what makes a skill reliable
2. **No feedback loops** — Agents execute skills, but outcomes aren't captured for improvement
3. **No connector discovery** — Agents can't request new integrations; they're limited to pre-approved tools

**Impact:** Without these, Archon's self-learning claim is incomplete. The enhanced spec (21-SPEC-EVAL-HARNESS-ENHANCED.md) closes all three.

---

## Gap 1: Skill Quality Metrics

### Original Spec (Weeks 21–22)

```
- [ ] `@archon/eval`: session evaluation framework
- [ ] Eval suite per agent type
- [ ] Deterministic replay for eval
- [ ] Eval result logged to audit store
- [ ] `archon eval run --suite` command
- [ ] Benchmark dashboard (HTML)
```

**What's missing:** No telemetry on individual skill executions.

### Problem

- You can run eval suites per agent type, but you can't answer: "Is the Python-review skill reliable?"
- No metrics on pass rate, latency, error patterns, or user ratings
- Can't detect skill degradation (e.g., success rate drops from 95% to 60%)
- Skills live in a vacuum; their quality is invisible

### Example Scenario

```
Week 21: Skill "coding/python-review" is auto-approved and shipped.
Week 22: Agents start using it.
Week 23: Unknown to you, success rate is 65% and users give 2/5 stars.
Week 24: Someone notices in a support ticket. Investigation takes days.

With skill metrics:
Week 22: Dashboard shows success rate trending down.
Week 23: Heuristic proposes optimization. Curator reviews + approves.
Week 24: Improved skill deployed. Success rate → 88%.
```

### Enhancement (from 21-SPEC-EVAL-HARNESS-ENHANCED.md)

**New:**
- `SkillExecution` table: logs status, duration, tokens, cost, user rating, verification pass/fail
- `SkillQualityMetrics` aggregates: success rate, latency (p50/p95/p99), error categories, trend
- Heuristic engine: auto-proposes improvements if success rate < 70% or timeouts > 20%
- Curator dashboard: ranked list of skills by quality, with trend indicators

**Cost:** ~200 lines of schema + 150 lines of aggregation queries + 100 lines of heuristic rules = 450 LOC total.

---

## Gap 2: Feedback Loops (Failure → Improvement)

### Original Spec

`Eval result logged to audit store` is mentioned but not detailed. No mechanism for:
- Collecting user feedback (ratings, comments)
- Automated analysis (error patterns, trend detection)
- Proposing concrete improvements
- Tracking curator approval of improvements

### Problem

- Skills are approved once and then static
- No way to learn "skill X always times out on large files" → optimize it
- Users rating skills 2/5 is invisible to the team
- Dead code: skills that fail half the time stay shipped

### Example Scenario

```
Hermes Agent:
- Skills stored in ~/.hermes/skills/
- No audit of success/failure
- No feedback collection
- If a skill is broken, only way to find out: human complaint

Archon (with enhancement):
- Execution: agent calls skill, logs outcome to audit store
- Feedback: user optionally rates (1–5 stars)
- Analysis: heuristic engine computes success_rate, detects trend
- Proposal: "skill success_rate=63% < 70%, propose improvement"
- Approval: curator reviews proposal, approves optimization
- Learning: skill version incremented, improvement deployed
```

### Enhancement

**New:**
- `SkillImprovement` workflow: proposed → approved → executed
- Feedback sources: verification hooks, user ratings, policy denials, error patterns
- Heuristic rules: propose action when metrics breach thresholds
- Audit trail: every improvement tracked with curator approval

**Cost:** ~350 lines of schema + rules + approval workflow.

---

## Gap 3: Agent-Proposed Integrations (Connector Discovery)

### Original Spec

No mention of integrations at all in weeks 21–22. Week 14 covers "Integration tools" but it's about pre-built GitHub/Jira/Slack—not agent-driven discovery.

### Problem

- Agents are limited to pre-approved connectors
- No way for an agent to say "I need to access Databricks SQL to answer this question"
- Connector gaps are discovered only when humans request them
- MCP servers are static; no discovery mechanism

### Example Scenario

```
Agent session analyzing Q3 revenue:
  Agent: "I need to query the data warehouse to get sales by region."
  Human: "You don't have Databricks access."
  Agent: Can't proceed. Wait for admin to review and approve.
  
(Days later, admin sees the blocker and adds Databricks integration.)

With agent-proposed integrations:
  Agent: "I need Databricks SQL connector for this analysis."
  session.proposeIntegration({
    connectorType: 'mcp_server',
    name: 'databricks',
    useCase: 'Execute analytics queries',
    context: { taskDescription: 'Q3 revenue analysis', sessionId: '...' }
  })
  
  Curator gets notified → reviews in dashboard → approves
  → Agent can use it in the next session
  
  Risk: All integrations require approval; security gate remains closed.
```

### Enhancement

**New:**
- `ProposedIntegration` schema: tracks agent requests for tools/MCP servers
- Agent API: `session.proposeIntegration()` to request new connectors
- Curator dashboard: pending integration requests, frequency heatmap, blocked list
- Approval workflow: integrations require curator review (like skill improvements)
- Policy: `require_approval_for_new_connector = true` (fail-safe default)

**Cost:** ~400 lines of schema + approval UI + agent API.

---

## Comparison: Archon vs. Hermes vs. Pi vs. GSD Pi

| Feature | Hermes | Pi | GSD Pi | Archon (Original) | Archon (Enhanced) |
|---------|--------|----|----|---|---|
| **Skills/Prompts** | ✅ Markdown files | ✅ Prompts | ✅ Prompts | ✅ Signed MD | ✅ Signed MD |
| **Skill Signing** | ❌ Filesystem trust | ❌ None | ❌ None | ✅ Ed25519 | ✅ Ed25519 |
| **Skill Approval** | ❌ None | ❌ None | ❌ None | ✅ Curator queue | ✅ Curator queue |
| **Skill Quality Metrics** | ❌ None | ❌ None | ❌ None | ❌ Missing | ✅ **New** |
| **Feedback Loops** | ❌ None | ❌ None | ❌ None | ❌ Missing | ✅ **New** |
| **Learn Skills** | ❌ Manual only | ✅ Continuous loops | ❌ Manual | ✅ Via generation | ✅ **Data-driven** |
| **Connector Discovery** | ❌ Pre-config only | ✅ MCP client | ✅ MCP client | ✅ MCP client | ✅ **MCP + proposals** |
| **Agent-Proposed Tools** | ❌ None | ❌ None | ❌ None | ❌ None | ✅ **New** |
| **Connector Approval** | ❌ N/A | ❌ None | ❌ None | ⚠️ Policy only | ✅ **Curator queue** |
| **Observability** | ❌ Logs | ❌ Logs | ❌ Logs | ✅ OTel + SIEM | ✅ OTel + SIEM |
| **Audit Trail** | ❌ None | ❌ Logs only | ❌ Logs only | ✅ Signed chain | ✅ Signed chain |

**Key wins:**
- **Hermes:** Simple, but no governance. Skills trust the filesystem.
- **Pi:** Continuous learning loops, but no signing/approval gates.
- **GSD Pi:** Like Pi, but lightweight.
- **Archon (original):** Governance first; learning underdeveloped.
- **Archon (enhanced):** Governance + learning feedback loops + connector discovery. **Best-in-class.**

---

## Implementation Roadmap

### Week 21 (Days 1–3): Skill Quality Metrics

- [ ] Add `SkillExecution` table to audit store
- [ ] Log telemetry on every tool call
- [ ] Compute `SkillQualityMetrics` aggregates (hourly)
- [ ] Heuristic rules: propose improvements when thresholds breached

### Week 21 (Days 4–5): Skill Learning Workflow

- [ ] `SkillImprovement` schema + approval workflow
- [ ] Curator dashboard: pending improvements, trend view
- [ ] CLI command: `archon skill metrics <skill_id>`

### Week 22 (Days 1–3): Integration Proposals

- [ ] `ProposedIntegration` schema
- [ ] Agent SDK: `session.proposeIntegration()` API
- [ ] Curator dashboard: integration requests, blocked list, frequency heatmap

### Week 22 (Days 4–5): Documentation & Polish

- [ ] How to improve a skill (guide + walkthrough)
- [ ] How to propose a new integration (guide)
- [ ] Update eval harness docs
- [ ] Update roadmap with new tasks
- [ ] Integration tests + end-to-end demo

---

## Risk & Mitigation

| Risk | Likelihood | Impact | Mitigation |
|------|------------|--------|-----------|
| Curator overloaded with improvement proposals | High | Medium | Heuristic thresholds tuned conservatively; batch proposals hourly |
| Skill metrics are too noisy (high variance) | Medium | Low | Use rolling windows (1w, 1m) + trend analysis (week-over-week) |
| Agents spam integration proposals | Medium | Low | Rate limit + blocklist + curator can reject and block connector |
| Security: agent requests dangerous connector | Low | High | All integrations require curator approval; policy enforces ring controls |

---

## Success Metrics (End of Week 22)

- [ ] ≥1 heuristic rule fires (e.g., skill success_rate drops below 70%) and proposes improvement
- [ ] Curator can see skill quality dashboard and approve/reject improvements
- [ ] Agent can call `session.proposeIntegration()` and request new connector
- [ ] Proposed integrations appear in curator dashboard with frequency ranking
- [ ] Documentation includes "learn a skill" + "discover an integration" workflows
- [ ] No regressions: existing skill approval + signing workflows unaffected

---

## References

- **Enhanced spec:** [21-SPEC-EVAL-HARNESS-ENHANCED.md](21-SPEC-EVAL-HARNESS-ENHANCED.md)
- **Tech stack:** [TECH-SPEC.md](TECH-SPEC.md)
- **Roadmap:** [ROADMAP.md](ROADMAP.md) (to be updated)
