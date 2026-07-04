# Week 1 — Core Scaffold (Phase 0)

**Depends on:** nothing (project genesis)
**Primary packages:** `@archon/core`, `@archon/gateway`, `@archon/tool-router`, `@archon/audit`, `@archon/cli`
**Deliverable:** `archon session start` runs one governed read: user message → gateway (Anthropic) → `file_read` (ring 3) → append-only audit entry → printed output. CI green.

## 1. Tasks & Acceptance Criteria

| ID | Task | Acceptance criteria |
|---|---|---|
| W1-1 | Monorepo init (npm workspaces, TS 5.5+, esbuild, Vitest, strict ESLint) | `npm i && npm run build && npm test` pass on clean clone (Linux + macOS); no `any` in lint; package tests live under `packages/<pkg>/tests/` and `src/` contains production code only. |
| W1-2 | `@archon/core`: `AgentSessionRuntime` interface + session lifecycle state machine (`created→active→…→archived`) | Unit test drives every legal transition; illegal transitions throw typed errors. |
| W1-3 | `@archon/gateway`: LiteLLM adapter with Anthropic provider; streaming `complete()` | Given a prompt, returns streamed chunks + `TokenUsage`; provider set by config only. |
| W1-4 | `@archon/tool-router`: `ToolRegistry` + `file_read` (ring 3); unregistered tool → structured denial | Requesting an unknown tool yields a logged `PolicyDenied`-shaped error; no execution path bypasses the registry (P0-2). |
| W1-5 | `@archon/audit`: `AuditStore` interface + SQLite append impl with `seq` + `prevHash` (signing stubbed until W4) | Every event persists with monotonic `seq`; append is the only write path. |
| W1-6 | `@archon/cli`: `archon session start` end-to-end happy path | Terminal command reads a file and prints output; a `session_start`/`tool_call_completed`/`session_end` trio lands in audit. |
| W1-7 | CI: GitHub Actions (typecheck + vitest + build) on PR | Red build blocks merge; runs < 5 min. |

## 2. Out of scope (this week)
- Policy engine (Week 2), approvals (Week 3), signing/hash-chain (Week 4).
- Any write/exec/network/integration tool. Only `file_read`.
- Server mode, TUI polish, memory, skills.

## 3. Risk register
### 3.1 Known knowns
- TS monorepo is the decided substrate (ADR-002); LiteLLM is the gateway (ADR-005).
- Node 22 LTS + esbuild + Vitest is a proven stack for this shape (Pi/GSD Pi).
- The critical-path ordering (registry → policy → audit → execute) is fixed by ADR-001; W1 lays the seams even though policy/signing arrive later.

### 3.2 Known unknowns
- LiteLLM streaming chunk shape vs our `LLMChunk` normalization — resolve by writing the adapter against the live API this week, not from docs.
- SQLite driver choice (better-sqlite3 vs node:sqlite) and its ESM/native-build story on CI runners.
- Exact `AgentSessionRuntime` seams needed so policy (W2) and audit-signing (W4) slot in without refactor.

### 3.3 Unknown knowns (surface these assumptions now)
- We are assuming "append-only" can be enforced later; **decide now** that the store exposes no update/delete method at the type level, or W4 signing has nothing to protect.
- We assume one workspace path per session; multi-root repos are a real case the interface should not preclude.
- We assume the LLM will emit well-formed tool-call JSON; malformed/partial tool calls must be a first-class handled case, not a throw.

### 3.4 Unknown unknowns (probes)
- **Probe:** run the scaffold against 3 unrelated real repos day one — surfaces path/encoding/size assumptions the toy example hides.
- **Probe:** fuzz the tool-call deserializer with malformed JSON to expose crash-on-parse paths early.
- **Probe:** cold-clone on a fresh machine (or clean container) to expose hidden global/toolchain dependencies.

## 4. Exit checklist
- [ ] Clean-clone quickstart works on Linux + macOS.
- [ ] No code path from message → execution skips the registry (reviewed, not just tested).
- [ ] Audit rows have monotonic `seq`; no update/delete API exists.
- [ ] CI required on `main`.
