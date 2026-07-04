---
name: dev-ci-gate
description: Run this repo's local development CI gate after implementation, before handoff, or whenever the user asks for dev-ci-gate, local CI, coverage enforcement, or final verification. The gate runs lint, TypeScript build/typecheck, and Vitest coverage with a 92% minimum threshold.
---

# Dev CI Gate

Run from the repository root:

```bash
npm run ci:local
```

Use this as the final verification command after code changes. If it fails, report the first failing stage (`lint`, `typecheck`, or `coverage`) and fix the underlying issue before rerunning the gate.

Do not lower coverage thresholds to pass the gate. Add focused tests or reduce untested dead code.
