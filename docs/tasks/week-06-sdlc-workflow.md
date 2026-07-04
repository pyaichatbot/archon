# Week 6 — SDLC Workflow (Phase 1)

**Depends on:** Week 5
**Primary packages:** `@archon/workflow`, `@archon/core`
**Deliverable:** `/plan`, `/execute`, `/verify` commands; plan written to `.archon/plan/<id>.md` and committed to git; phase transitions audited; `.archon/` layout established (GSD pattern, governed).

## 1. Tasks & Acceptance Criteria

| ID | Task | Acceptance criteria |
|---|---|---|
| W6-1 | `/plan <task>` → discuss→plan; writes `.archon/plan/<id>.md`; auto-commit | Plan artifact exists and is committed before any execution (P0-10). |
| W6-2 | `/execute` enters EXECUTE phase; tool calls remain policy+approval gated | No write happens without passing the Phase-0 gates inside a phase. |
| W6-3 | `/verify` runs configurable checks (test/lint/typecheck) → evidence artifact | Run without passing verification marked `unverified` in audit; evidence in `.archon/verify/<id>.md` (P0-10). |
| W6-4 | Phase transitions emit `phase_transition` audit events | Full DISCUSS→PLAN→EXECUTE→VERIFY trail reconstructable. |
| W6-5 | `.archon/` directory schema (plan/verify/state) documented + created | Survives context reset; is the durable state boundary (Architecture P5). |

## 2. Out of scope (this week)
- Git-worktree slice isolation and auto-mode advance (later); manual phase advance only.
- Auto-advance across phases without a gate (explicitly rejected — GSD "reject" column).
- Web UI for phases.

## 3. Risk register
### 3.1 Known knowns
- Phases with fresh-context executors + persistent file state fix context rot (GSD insight).
- Verification is a first-class phase producing evidence, not vibes.
- `.archon/` in git is 60% of the audit story already.

### 3.2 Known unknowns
- Where phase state lives when not in a git repo (non-SDLC/freeform sessions).
- Merge semantics when `.archon/` conflicts across parallel sessions on the same repo.
- Whether plan approval is a policy gate now or Phase-2 (RBAC) concern.

### 3.3 Unknown knowns (surface now)
- We assume every workspace is a git repo — it isn't always; degrade gracefully (file state without commits).
- We assume plans are small; large plans blow the context budget — cap and summarize.
- We assume auto-commit is wanted; some orgs forbid agent commits — make commit-on-plan configurable.

### 3.4 Unknown unknowns (probes)
- **Probe:** run the workflow on a monorepo and a non-git dir to expose repo-shape assumptions.
- **Probe:** intentionally reset context mid-EXECUTE and confirm the agent recovers purely from `.archon/` state.
- **Probe:** two sessions editing `.archon/` concurrently — surface race/merge failures.

## 4. Exit checklist
- [ ] Plan committed before execution; verification evidence persisted.
- [ ] Phase trail fully in audit.
- [ ] Graceful behavior in a non-git workspace.
