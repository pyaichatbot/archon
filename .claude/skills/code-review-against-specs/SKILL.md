---
name: code-review-against-specs
description: Use when reviewing implementation against docs/tasks and docs/specs, when the user asks for code-review against specs, or before declaring task parity. Prioritizes missing acceptance criteria, behavioral regressions, security gaps, and missing tests.
---

# Code Review Against Specs

Review in this order:

1. Read the relevant `docs/tasks/*.md` file and linked `docs/specs/*.md` files.
2. Map each task ID and exit-checklist item to code and test coverage.
3. Inspect changed files with a review stance: correctness, security, fail-closed behavior, auditability, and test gaps first.
4. Run `npm run ci:local` when the implementation appears complete.

Report findings first, ordered by severity, with file and line references. If there are no findings, state that and list any residual risk or untested surface.
