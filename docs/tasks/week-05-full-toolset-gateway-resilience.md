# Week 5 — Full Tool Set + Gateway Resilience + Secret Broker foundation (Phase 1)

**Depends on:** Phase 0
**Primary packages:** `@archon/tool-router`, `@archon/gateway`, `@archon/secrets`
**Deliverable:** `bash` (ring 1, workspace-only, no network), `repo_search` (ripgrep, ring 3), git tools (ring 2); category allow/blocklist enforced; rate limits; gateway fallback/retry/circuit-breaker; secret-broker MVP (handles, never in transcript).

## 1. Tasks & Acceptance Criteria

| ID | Task | Acceptance criteria |
|---|---|---|
| W5-1 | `bash` tool (ring 1): cwd-prefixed to `/workspace`, network blocked, no background procs, time/CPU/mem limits | `curl`, `rm -rf /`, background `&`, out-of-workspace cwd all denied (AR-06); limits enforced. |
| W5-2 | `repo_search` (ripgrep-backed, ring 3) + `git_status/diff/commit` (ring 2) | Search returns ranked hits; `git_commit` gates via approval. |
| W5-3 | Tool category allow/blocklist enforced from policy | `admin` category disabled by default; category changes require policy change, not a flag (P0-5). |
| W5-4 | Rate limiting per tool/category per session | Exceeding `tool_calls_per_minute` → deny + logged; prevents runaway loops (AR-10). |
| W5-5 | Gateway resilience: ordered fallback chains, retry+jittered backoff, per-provider circuit breaker | Kill primary provider mid-run → automatic failover; open circuit returns safe error, not a crash (E2). |
| W5-6 | Secret broker MVP: `secret://` handles resolved into tool env at exec time | LLM/transcript/audit never contain secret values (only handles) (E3, AR-03). |

## 2. Out of scope (this week)
- OPA (Week 9), memory (Week 8), context builder (Week 7).
- Scoped integration-credential minting (Week 14) — broker MVP handles static secrets only.
- Container/microVM sandbox drivers (documented pattern; hardening later).

## 3. Risk register
### 3.1 Known knowns
- `bash` is the single most dangerous tool; default ring 1 + no network + no background is the Pi/Archon stance (AR-06).
- Provider outages happen; fallback chains + circuit breakers are table stakes (E2).
- Secrets in transcripts is a top enterprise objection; broker pattern is mandatory (E3).

### 3.2 Known unknowns
- How to enforce CPU/mem/time limits portably (ulimit vs cgroups vs container) in local mode without requiring root.
- ripgrep availability/bundling across platforms (ship binary vs require install).
- Circuit-breaker thresholds/cooldowns that balance resilience vs masking real outages.

### 3.3 Unknown knowns (surface now)
- We assume "no network in bash" is enforceable in-process — it often is **not** without a sandbox; document that true isolation needs the container/microVM driver, and default-deny at policy is the interim control.
- We assume the workspace prefix check is sufficient; symlinks out of `/workspace` defeat it — resolve realpath.
- We assume fallback across providers is transparent, but providers differ in tokenizer/pricing/features — fallback can change behavior; log provider used per call.

### 3.4 Unknown unknowns (probes)
- **Probe:** sandbox-escape red team on `bash` (env leakage, symlink escape, fork bombs, `/proc` tricks).
- **Probe:** chaos test the gateway (inject latency, 429s, 5xx, partial streams) to expose retry storms and thundering herds.
- **Probe:** grep the full audit + transcript of a secret-using run for the secret value — must find zero hits.

## 4. Exit checklist
- [ ] `bash` denied for network/background/out-of-workspace (tests + red team).
- [ ] Provider failover demonstrated live.
- [ ] Zero secret-value leakage across audit/transcript (automated scan).
- [ ] Rate limits stop a runaway loop.
