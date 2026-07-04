# AGENTS.md

Token-efficient operating rules for agents working in this repo.

## Load Only What You Need

- Read the relevant `docs/tasks/*.md` first for roadmap work.
- Read linked `docs/specs/*.md` only when needed for acceptance criteria.
- Prefer `rg`/`rg --files` for discovery.
- Avoid broad file dumps, generated `dist/`, `coverage/`, and `node_modules/`.
- Keep changes scoped. Do not refactor unrelated code.

## Required Local Skills

Use repo-local skills from `.codex/skills` when their trigger applies:

- `tdd`: Use before implementing any feature, bugfix, policy/audit change, CLI behavior, or testable behavior. Follow red-green-refactor and observe the failing test first.
- `code-quality-implementation`: Use for implementation work requiring enterprise readiness, task traceability, security/audit sensitivity, or TypeScript quality.
- `code-review-against-specs`: Use before declaring task parity or when reviewing against `docs/tasks`/`docs/specs`.
- `dev-ci-gate`: Use at the end of implementation and before handoff.

Do not inline the full skill text into responses. Read the matching `SKILL.md`, follow it, and summarize outcomes only.

## Commands

- Final gate: `npm run ci:local`
- Tests: `npm test`
- Coverage: `npm run test:coverage`
- Typecheck: `npm run typecheck`
- Lint: `npm run lint`

The local CI gate enforces lint, typecheck, and coverage at 92% minimum for statements, lines, and functions. Do not lower thresholds to pass.

## Implementation Standards

- Default-deny and fail-closed for policy/security paths.
- Every behavior change gets focused tests.
- Audit-relevant decisions must be explicit and persisted.
- Keep public APIs stable unless a task requires a change.
- Preserve user changes; never revert unrelated work.

## Handoff

Before handoff for implementation work:

- Run a subagent to review the implementation and bug-hunt against the relevant `docs/tasks` and `docs/specs`.
- Treat the subagent feedback as code-review input. For valid findings, perform targeted fixes using TDD: write or update a focused failing test first, implement the smallest fix, then rerun the focused and relevant broader tests.
- Repeat review/fix cycles until the task-to-implementation mapping is 100% complete and no valid blocking findings remain.

Report:

- Files changed at a high level.
- Tests/gates run and results.
- Task-to-implementation mapping when working from `docs/tasks`.
- Any residual risk or intentionally deferred work.
