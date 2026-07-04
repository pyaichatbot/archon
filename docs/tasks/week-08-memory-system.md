# Week 8 — Memory System (Phase 1)

**Depends on:** Week 7
**Primary packages:** `@archon/memory`
**Deliverable:** Working / semantic (sqlite-vec) / episodic (FTS5) memory, per-project namespace isolation, memory-write policy enforcement, retention windows.

## 1. Tasks & Acceptance Criteria

| ID | Task | Acceptance criteria |
|---|---|---|
| W8-1 | `WorkingMemory` (in-session, ≤20% context budget, cleared on end) | Token estimate exposed; cleared on session end. |
| W8-2 | `SemanticMemory` with **sqlite-vec** (local); dim bound to embedding model | top-K retrieval works; mixed-dimension inserts rejected (correction C6). |
| W8-3 | `EpisodicMemory` with SQLite FTS5 | Search by session/date/task/actor returns correct rows. |
| W8-4 | Namespace isolation per project; cross-project access denied unless policy allows | Session in project A cannot read project B memory (AR-04). |
| W8-5 | Memory-write policy enforcement + retention window | Writes gated by policy; entries expire per retention config (E7). |

## 2. Out of scope
- Governed memory-as-PR curation workflow (P1-5, later); writes are policy-gated but human-curation queue is Phase 2.
- pgvector server mode (Phase 2).
- Crypto-shredding erasure path (Week 17).

## 3. Risk register
### 3.1 Known knowns
- Memory is an attack vector, not just storage (AR-04); namespacing + write policy are the controls.
- sqlite-vec replaces deprecated sqlite-vss (C4).

### 3.2 Known unknowns
- Embedding model default vs per-org; migration cost when it changes.
- What content is safe to persist vs must be redacted before embedding (PII/secrets).
- Retrieval quality/thresholds that avoid poisoning relevance with stale entries.

### 3.3 Unknown knowns (surface now)
- We assume embeddings are safe to store; embeddings can leak source content — treat the vector store as sensitive and encrypt at rest.
- We assume namespaces isolate tenants; a shared embedding model + shared index can still leak via similarity — verify isolation at the query layer, not just the schema.
- We assume retention deletes data; deletes must also purge the vector index and FTS, not just the row.

### 3.4 Unknown unknowns (probes)
- **Probe:** memory-poisoning red team — write a malicious "lesson" and see if it influences a later session; confirm write-policy + provenance block it.
- **Probe:** cross-namespace retrieval attempt to prove isolation holds under similarity search.
- **Probe:** embedding-inversion spike — attempt to reconstruct source text from stored vectors to size the at-rest-encryption requirement.

## 4. Exit checklist
- [ ] Cross-project memory isolation proven (test + red team).
- [ ] Mixed-dimension inserts rejected.
- [ ] Deletes purge row + vector + FTS.
