# Week 7 — Context Builder + Lazy Skills (Phase 1)

**Depends on:** Week 6
**Primary packages:** `@archon/context`, `@archon/skills`
**Deliverable:** Repo-aware context (README/ARCHON.md, git state, active plan, working memory), enforced context budget, lazy skill stubs (1 line/skill), first skills.

## 1. Tasks & Acceptance Criteria

| ID | Task | Acceptance criteria |
|---|---|---|
| W7-1 | Context builder assembles: project summary, git state, active plan, working memory | Agent answers a repo-specific question using only granted read scopes (P0-8). |
| W7-2 | Context budget enforcement (default 60% of provider max) | Assembly never exceeds budget; over-budget sources are dropped by priority, logged in `context_built`. |
| W7-3 | Lazy skill loading: 1-line stub until semantic match, then full payload | Unused skills cost ~0 tokens; `skill_loaded` audited (Pi lazy-load pattern). |
| W7-4 | First skills: `coding/`, `documentation/`, `testing/` (signed later in W11) | Skills present, trigger patterns work, content-hash recorded. |
| W7-5 | External content tagged `source: EXTERNAL` in context | Policy can restrict tool calls triggered from external content (AR-01). |

## 2. Out of scope
- Semantic memory retrieval (Week 8); working memory only here.
- Skill signing/curation (Week 11).
- pgvector/code RAG server features (Phase 2).

## 3. Risk register
### 3.1 Known knowns
- Lazy loading keeps unused skills free (Pi); budget must be enforced, not advisory.
- External content is untrusted and must be labeled for policy to act (AR-01).

### 3.2 Known unknowns
- Token counting accuracy per provider/tokenizer (drives budget math).
- Skill match method (semantic similarity threshold vs pattern) and false-load rate.
- Priority order when trimming context under budget pressure.

### 3.3 Unknown knowns (surface now)
- We assume the model honors context we give it; it also latches onto injected instructions in EXTERNAL content — labeling is necessary but not sufficient (pair with approval gates).
- We assume README ≈ project truth; stale READMEs mislead — prefer explicit `ARCHON.md`.
- We assume budget is a token count; attachments/images/tool outputs also consume it — account for all sources.

### 3.4 Unknown unknowns (probes)
- **Probe:** inject a prompt-injection payload in a repo file the builder ingests; confirm EXTERNAL labeling + gates contain it.
- **Probe:** compare our token estimate vs provider-reported usage across models to quantify budget drift.
- **Probe:** feed a pathological repo (huge files, deep trees, binaries) to expose builder blowups.

## 4. Exit checklist
- [ ] Budget never exceeded (test across ≥2 providers).
- [ ] EXTERNAL content labeled and policy-restrictable.
- [ ] Unused skills ≈ zero token cost (measured).
