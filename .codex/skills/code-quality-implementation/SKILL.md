---
name: code-quality-implementation
description: Use for implementing repo changes with enterprise readiness, task traceability, TypeScript quality, policy/audit/security-sensitive changes, or when the user asks for code-quality-implementation. Requires scoped implementation, tests, lint, typecheck, and final local CI gate.
---

# Code Quality Implementation

Before editing, read the relevant task file in `docs/tasks/` and any linked spec in `docs/specs/`.

Implementation rules:

- Keep changes scoped to the task acceptance criteria.
- Preserve public API compatibility unless the task requires a change.
- Add or update tests for each behavior change.
- Keep audit/security decisions explicit and fail closed.
- Use existing package patterns before adding abstractions.

Before handoff, run:

```bash
npm run ci:local
```

Summarize task-to-implementation coverage in the final response.
