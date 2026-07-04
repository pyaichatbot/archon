# Markdown Document Review — `/Users/spy/Documents/PY/AI/warden/`

## Cross-File Summary (read this first)

The single biggest problem across the corpus is **inconsistent naming**. The top-level market and product documents use the codename **Warden**; everything else uses **Archon** as if the decision were final. This bleeds into CLI commands, state directories, API versions, and ownership strings. Other systemic issues: PRD star targets contradict the roadmap, ADR cross-references in the PRD are wrong, multiple docs disagree on policy engine defaults, several README links point at files that don't exist, and the architecture summary table cites a different signing library than the ADR and tech spec. Detail per file follows.

---

## 00-README.md

**Purpose.** Top-level orientation: thesis, doc map, one-line positioning table vs. Hermes / Pi / GSD Pi, "why now" rationale.

**Quality.** Strong. Clear narrative, good differentiation table, concise. Functions as a marketing-grade cover sheet.

**Issues.**
- **Major — naming.** The document consistently uses "Warden" and even includes a "Naming note" calling it a placeholder. No other doc uses this name. The naming-decision content is in this file only.
- **Dead links in the Document Map.** All of the following paths are referenced but do not exist:
  - `03-ARCHITECTURE.md` (actual file: `ARCHITECTURE 2.md`, different filename)
  - `04-ADRS.md` (actual: two separate ADR files at root)
  - `05-SPEC-SESSION-RUNTIME.md`
  - `06-SPEC-POLICY-ENGINE.md`
  - `07-SPEC-TOOLS-APPROVALS.md`
  - `08-SPEC-AUDIT-REPLAY-EVALS.md`
  - `09-SPEC-MEMORY-SKILLS.md`
  - `10-SPEC-MODEL-GATEWAY.md`
  - `11-SECURITY-THREAT-MODEL.md` (actual: `SECURITY.md`)
  - `12-ROADMAP.md` (actual filename matches but doc map indexes it as if a separate spec exists)
  - `13-OSS-GROWTH-STRATEGY.md`
- The "Naming note" references `13-OSS-GROWTH-STRATEGY.md` — that file is missing.
- No `Last updated` / version header, unlike every other doc.
- Minor: positioning table mentions "Hermes" but doesn't link to RESEARCH section about Hermes — fine but inconsistent with how research is referenced elsewhere.

---

## 01-PRD.md

**Purpose.** Problem, goals, non-goals, personas, P0/P1/P2 requirements, success metrics, open questions, risks.

**Quality.** Strong structure; clear requirement IDs and acceptance criteria. Persona/user-story section is well-written.

**Issues.**
- **Major — naming.** Uses "Warden" in the title and `.warden/planning/` in P1-10. ARCHITECTURE 2 and TECH-SPEC use `.archon/...`. Inconsistent with ADR-002 which assumes `@archon/*` packages throughout.
- **Major — star targets contradict the roadmap.** Section 2 Goal 5: "10k stars in 6 months, 100k long-term." Section 7 (Lagging): "10k stars @ 6 months, 30k @ 12 months." ROADMAP: 100k at month 12. The PRD itself is internally inconsistent (30k vs. 100k @ 12 months) and contradicts ROADMAP.
- **Major — wrong ADR cross-references in Section 8 Open Questions.**
  - "Wrap existing agents (Pi/Claude Code via RPC)... see ADR-02" — ADR-002 is about TypeScript, not wrapping. The relevant discussion is in ADR-001 (Pi SDK rejection).
  - "Cedar vs OPA vs custom YAML... see ADR-05" — ADR-005 is about LiteLLM. ADR-003 is the policy-engine decision.
  - Worse: the stated decision ("custom YAML with Cedar-compatible model") **contradicts** ADR-003 ("OPA via WASM as the default advanced policy engine; YAML simple rules are the default for 80%; Cedar is an optional alternative").
- **Major — MVP timeline mismatch.** PRD Section 9 says "MVP (P0 set) in 12 weeks." ROADMAP Phase 0+1 = 10 weeks (v0.1.0 release).
- **Major — CLI naming mismatch.** P0-9 specifies commands `warden run`, `warden approve`, `warden audit`, `warden policy test`. TECH-SPEC Section 7 CLI Reference uses `archon ...` with a different command set (e.g. `archon session start`, `archon policy validate`).
- Goal #1 ("30 minutes from clone to first gated run") is not directly traceable to a roadmap deliverable that proves it.
- "License: decided Apache-2.0 with trademark policy" — the trademark policy itself is not documented anywhere.
- Section 8 marks several questions as "decided" without recording who/when the decision was finalized.

---

## 02-RESEARCH.md

**Purpose.** Dissection of Hermes / Pi / GSD Pi into adopt / adapt / reject tables, plus a synthesis showing how Warden/Archon recombines the patterns.

**Quality.** Good analytical structure; the per-project "Take / adapt / reject" tables are useful and well-reasoned. The synthesis table in Section 4 is the strongest part.

**Issues.**
- **Naming.** Section 4 title is "the Warden recombination"; later in Section 4 prose says "Warden makes mandatory and governed." Matches the README/PRD "Warden" naming. No "Archon" mention.
- **Missing metadata.** No "Last updated" date, no version line — every other doc has one.
- **Stats to verify.** "Hermes: 134k+ stars," "OpenClaw: 145k stars," "15-18 messaging platform gateways," "6-7 execution backends." These are plausible but not footnoted/sourced. Hermes section claims a "hermes-agent-self-evolution" project exists with DSPy + GEPA optimization — not externally verifiable from this doc.
- **Microsoft AGT.** Mentioned in ADR-001 (rejected for v1) but absent from RESEARCH's competitive-adjacents watchlist (Section 5). Inconsistent coverage.
- Section 1 (Hermes) talks about general concerns but does not name the specific "Hermes skill poisoning vulnerability" the ROADMAP references as a marketing pillar.
- **SDLC phase count.** Section 3 describes GSD's "six-step phase lifecycle" with `new-project` and `complete-milestone` as bookends. ARCHITECTURE 2 Section 5 SDLC workflow shows 7 states (IDLE, DISCUSS, PLAN, EXECUTE, VERIFY, AUDIT, MERGE), TECH-SPEC 2.6 enum shows 8 (adds `complete`). Three different counts/phrasings.
- **State-directory name.** Section 3 says GSD uses `.planning/`. PRD says `.warden/planning/`. ARCHITECTURE says `.archon/`. Three names for the same concept.

---

## ADR-001-agent-session-runtime-as-foundation.md

**Purpose.** Justify making the Agent Session Runtime (ASR) the foundational primitive; reject "wrap Pi / wrap Hermes / extend AGT."

**Quality.** Clean ADR format. Decision, rationale, alternatives considered, positive/negative consequences. Concise and on-point.

**Issues.**
- **Naming.** Uses "Archon" throughout; the file name does not encode this (only ADR-001 vs. the title).
- **Status date inconsistency.** All ADRs dated 2026-07-04 (same day as everything else in the repo) — fine for a snapshot but unusual to have multiple ADRs all on the same date; review cadence is unclear.
- **Owner field inconsistency.** "Deciders: Archon Core Team" but doc owner line at bottom says "Archon Core Team." Acceptable, but no separate "Driver / Consulted / Informed" DRI list.
- ARCHITECTURE 2 doesn't acknowledge AGT at all; if AGT is even a P2 consideration, that's a small gap.
- Mentions "Policy formats in v2" for AGT — no corresponding item in the roadmap or PRD.

---

## ADR-002-to-005-key-decisions.md

**Purpose.** Four ADRs in one file: TypeScript, OPA, Ed25519, LiteLLM.

**Quality.** Compact. Each ADR is short but complete (Decision, Rationale, Alternatives Rejected; ADR-003 adds a Risk section, ADR-004 adds an Upgrade Path).

**Issues.**
- **Naming.** All four use "Archon" consistently with each other and with the rest of the architecture/spec docs.
- **ADR-003 vs PRD contradiction.** ADR-003 says "OPA (via WASM) is the default advanced policy engine. YAML simple rules are the default for 80% of use cases. Cedar is offered as an optional alternative." PRD Section 8 reports a different decision ("custom YAML with Cedar-compatible model") and misattributes the reference as ADR-05 (which is LiteLLM).
- **Ed25519 library.** ADR-004 specifies `@noble/ed25519`. TECH-SPEC 1.3 also uses `@noble/ed25519`. ARCHITECTURE 2 Section 8 summary table cites "Ed25519 (libsodium/TweetNaCl)" — **different library**. Pick one.
- ADR-003 mitigation ("isolate evaluation in a worker thread") is not reflected in ARCHITECTURE or TECH-SPEC.
- ADR-003 references "August 2025, OPA's creators joined Apple" and a CNCF statement — should footnote the source.
- ADR-005: "Direct provider SDKs as fallback" — TECH-SPEC 1.5 says the same; consistent.

---

## ARCHITECTURE 2.md

**Purpose.** Full system architecture: principles, layer diagram, core components, tool-call critical path, SDLC state machine, deployment topologies, package layout, key decisions.

**Quality.** Very strong as a primary reference. Clear layering, well-illustrated diagrams, complete interface sketches. The tool-call critical-path diagram is the most useful artifact in the corpus.

**Issues.**
- **Major — filename.** The file is named `ARCHITECTURE 2.md`. The "2" is unexplained and suggests a stale draft or accidental suffix. README doc-map points at `03-ARCHITECTURE.md`. Neither matches.
- **Naming inconsistency.** Uses "Archon" everywhere; `.archon/` directory; `@archon/*` packages. PRD/RESEARCH use "Warden" and `.warden/`.
- **Ed25519 library mismatch.** Section 8 decision table: "Ed25519 (libsodium/TweetNaCl)." ADR-004 and TECH-SPEC use `@noble/ed25519`. Inconsistent.
- **OPA wording.** Section 8 decision table: "Policy engine: OPA (Rust core)." ADR-003 says "OPA via WASM." "Rust core" is a property of the OPA project itself, not the deployment; the wording is misleading.
- **Cedar status unclear.** Section 8 only mentions YAML + OPA. TECH-SPEC 1.2 lists Cedar as a third engine ("@cedar-policy/cedar-wasm"), ADR-003 calls Cedar an "optional alternative." Three different treatments of Cedar's role.
- **Session lifecycle states.** Section 3.1 diagram includes `IDENTITY_CHECK`, `POLICY_LOADED`, `CONTEXT_BUILT` as lifecycle states, but TECH-SPEC 2.1 `SessionStatus` only has `created | active | paused | terminated | archived`. Not contradictory if these are intermediate construction phases vs. runtime statuses, but the relationship isn't documented.
- **Package-vs-tool placement.** Section 7 lists tools as a top-level `tools/` directory (`tools/read/`, `tools/write/`, `tools/bash/`, etc.) parallel to `packages/@archon/*`. TECH-SPEC and ROADMAP treat tools as part of `@archon/tool-router`. Inconsistent module organization.
- **Document owner.** "Archon Core Team" — same as ADR-001, TECH-SPEC, ROADMAP. OK. But the document calls itself "RFC → Approved" yet the doc is the same date as a v1 PRD — unversioned.
- The "Key Architecture Decisions" table in Section 8 overlaps significantly with the ADRs and is the place where the most inconsistencies (Ed25519 lib, OPA wording) hide. Either keep it and align it with ADRs, or replace it with a link.

---

## ROADMAP.md

**Purpose.** Four phases (Foundation → MVP → Enterprise → Platform), week-by-week deliverables, 100k-stars growth strategy, commercial model, risks.

**Quality.** Strong. Granular week-by-week checklists, sensible phasing, growth milestones linked to deliverables, and a commercial model that explicitly preserves the OSS core.

**Issues.**
- **Major — star target inconsistency.** Roadmap says 100k at Month 12. PRD Section 7 (Lagging) says 30k at 12 months and PRD Section 2 (Goal 5) says "10k in 6 months, 100k long-term." Three different numbers for the same milestone. Pick one.
- **MVP release timing.** Roadmap says v0.1.0 at Week 10. PRD says "MVP in 12 weeks."
- **Unverified external claim.** "The Hermes skill poisoning vulnerability is documented and real" is repeated as a launch-post hook. Neither 02-RESEARCH.md nor SECURITY.md actually documents such a named vulnerability with a citation; SECURITY.md mentions skill memory poisoning as a *class* (ASI04). This marketing claim will need a primary source.
- **Pricing.** The commercial model is plausible but not stress-tested (e.g. usage-based for Cloud Team; how many seats/sessions per $499 is not specified).
- **"External security audit (Cure53 or equivalent)" at v1.0** — no budget figure, no signed engagement. The roadmap mixes aspirational and committed work without distinguishing them.
- "v0.1.0 launch + Product Hunt" — weeks are aligned, but Product Hunt timing requires a single-day launch and the roadmap doesn't account for pre-launch comms work.
- **Phase 2 Week 17** says "EU AI Act readiness guide" and SOC 2 evidence export — both assume audit-readiness before v1.0, but no scheduled pentest of Warden itself until Phase 3 Week 26 (v1.0). This compresses risk.

---

## SECURITY.md

**Purpose.** Threat model, OWASP Agentic AI Top 10 coverage, EU AI Act mapping, audit-trail integrity, signing key management, responsible disclosure.

**Quality.** Strong. Honest about partial mitigations (ASI01, ASI09), clear per-risk structure, good code examples for policy rules and skill loading.

**Issues.**
- **Naming.** Uses "Archon"; consistent with the architecture-tier docs.
- **Major — dead contact / domain.** Section 5: `security@archon.ai` and `https://archon.ai/.well-known/security.txt`. The domain `archon.ai` does not exist and is not registered as a domain under Warden's roadmap. Same domain referenced in TECH-SPEC Section 5 (`apiVersion: archon.ai/v1`) and Helm chart defaults. Either the domain needs to be acquired or these strings are aspirational and should be marked TBD.
- **OWASP citation.** Claims the "OWASP Agentic AI Top 10 was published December 2025." OWASP's Agentic Security Initiative exists; the specific "Top 10" list and publication date are not footnoted. If this is the project's external justification, the citation must be authoritative.
- **Internal date inconsistency.** Section 2 (ASI04) cites "Hermes review, April 2026" but 02-RESEARCH.md does not name an April 2026 review and is undated.
- **EU AI Act framing.** Section 3 title is "EU AI Act Compliance (August 2026)" — the EU AI Act entered into force 1 August 2024 with most obligations applying from 2 August 2026. "Compliance (August 2026)" reads as if the doc is planning for the act itself rather than the compliance obligations; minor but worth tightening.
- **HSM claim.** Section 4.3 says "HSM-backed org signing key (Azure Key Vault / AWS KMS)" for Enterprise mode, but the ROADMAP/ARCHITECTURE never commit to integrating with KMS/Key Vault for key wrapping. Aspirational.
- **Audit hash chain.** Section 4.1 hashes `prev_hash || content || timestamp`; ARCHITECTURE 2 Section 3.7 hashes `Event N-1` and includes `prev_hash` as a field. Conceptually consistent, but the chain-field naming differs. Pick one notation.
- **Skill loading code example** is solid but uses `getPublicKey(manifest.signer_id)` without specifying key lookup/trust-root mechanism. Production-grade PKI design is missing.

---

## TECH-SPEC.md

**Purpose.** Concrete tech stack, TypeScript interfaces for Session / Policy / Tool / Audit / Memory / SDLC, REST API surface, PostgreSQL/SQLite schemas, policy YAML schema, skill file format, CLI reference, extension API.

**Quality.** Most implementation-ready document in the corpus. Good version pinning for the runtime, strong TypeScript interfaces, helpful sample skill/policy files.

**Issues.**
- **Naming.** Uses "Archon" throughout (e.g. `archon.session.start`, `@archon/sdk`); `apiVersion: archon.ai/v1`. Inconsistent with PRD/README "Warden."
- **Major — internal inconsistency on policy version.** Section 2.2: `PolicyBundle.version: string` ("SHA-256 of bundle content"). Section 5 example YAML: `metadata.version: "1.0.0"` (semver). These are different things; the example doesn't show the SHA-256 anywhere. Either change the TypeScript type or change the example.
- **Major — schema issue in audit_events table.** Section 4.1 declares `id TEXT NOT NULL` without PRIMARY KEY. Other tables in the same schema declare PRIMARY KEY explicitly. Add a PK and an index on `session_id` for query performance.
- **Audit append-only enforcement.** Uses `CREATE RULE no_update_audit AS ON UPDATE ... DO INSTEAD NOTHING`. PostgreSQL rules are advisory — table owners bypass them. The proper enforcement is REVOKE UPDATE, DELETE on the table from the application role, plus a `BEFORE UPDATE/DELETE` trigger raising an exception. The schema gives a false sense of immutability.
- **Episodic memory interface missing.** Section 2.5 defines `WorkingMemory` and `SemanticMemory`, but no `EpisodicMemory` interface. ARCHITECTURE 2 Section 3.8 names all three tiers. Either drop episodic from the architecture doc or add it here.
- **Context Builder absent.** PRD P0-8 and ARCHITECTURE 2 Section 3.3 describe a context builder in detail; TECH-SPEC has no interfaces for it. Coverage gap.
- **Audit event-type casing.** ARCHITECTURE 2 Section 3.7 lists event types in SCREAMING_SNAKE_CASE (`SESSION_START`); TECH-SPEC 2.4 enum uses snake_case (`'session_start'`). Pick one convention and apply uniformly.
- **CLI Reference uses `archon` prefix** while PRD P0-9 specifies `warden` CLI commands. Already noted under PRD; reinforced here.
- **Version pinning gaps.** Section 1.1: "esbuild latest" (no pin). Section 1.5: "LiteLLM 1.x" only. Several other rows list version ranges only.
- **Audit event payload.** No documented size limit; large `diff_content` payloads in the approvals table could blow up the row size and break partitioning strategy.
- **Approval example missing.** SPEC defines the API surface but doesn't show the wire format for `GET /approvals/:id` or `POST /approvals/:id/approve` — non-trivial for implementers.
- **Extension API** Section 8 is illustrative but doesn't address signature/verification of extensions, despite SECURITY.md ASI05 requiring it. The extension trust model is incomplete.
- **SQLite schema is described in one paragraph.** No DDL shown despite being a P0 deployment mode per PRD Goal 1.

---

## Cross-File Consistency Issues (consolidated)

The following are the highest-impact cross-document problems to resolve before publishing.

1. **Project name.** "Warden" (README, PRD, RESEARCH) vs. "Archon" (ADRs, ARCHITECTURE, ROADMAP, SECURITY, TECH-SPEC). Affects product name, CLI prefix, state directory (`.warden/` vs `.archon/`), API version (`archon.ai/v1`), package scope (`@archon/*`), and security contact domain. Pick one and propagate.
2. **PRD vs. ADR-003 on policy engine.** PRD Section 8 says "custom YAML with Cedar-compatible model." ADR-003 says OPA via WASM is the default advanced engine. Pick one and reconcile.
3. **PRD Open Questions cross-references.** "see ADR-05" should be "see ADR-003"; "see ADR-02" (about wrapping) should not reference ADR-002 (about TypeScript).
4. **Star targets.** PRD Section 2, PRD Section 7, and ROADMAP give three different numbers for the same 12-month milestone (30k vs 100k long-term vs 100k @ 12 months). Reconcile.
5. **MVP timeline.** PRD says 12 weeks; ROADMAP says 10 weeks (v0.1.0). Reconcile.
6. **CLI commands.** PRD P0-9 uses `warden ...`; TECH-SPEC Section 7 uses `archon ...`. Reconcile.
7. **Ed25519 library.** ARCHITECTURE 2 Section 8 says libsodium/TweetNaCl; ADR-004 and TECH-SPEC say `@noble/ed25519`. Reconcile.
8. **State directory.** `.warden/planning/` (PRD), `.planning/` (RESEARCH on GSD), `.archon/plan/` (ARCHITECTURE), `.archon/verify/` and `.archon/plan/` (ROADMAP). Three names for the same concept.
9. **Hermes "skill poisoning vulnerability."** Cited as a documented reality in ROADMAP but not specifically named in RESEARCH or SECURITY. Add a primary source or remove the claim.
10. **Domain `archon.ai`.** Referenced in SECURITY contact, TECH-SPEC apiVersion, and Helm defaults; not registered and not in the roadmap as a work item. Resolve before any public artifact references it.
11. **README document map dead links.** 11 of 13 listed documents don't exist at the referenced paths.
12. **Architecture summary table in ARCHITECTURE 2 Section 8.** Conflicts with the ADRs it summarizes (Ed25519 library, OPA wording). Either keep it and align with ADRs or remove it and link.
13. **Cedar's role.** Three different statements across ADR-003, ARCHITECTURE 2, and TECH-SPEC 1.2. Choose one (recommended: "optional alternative," per ADR-003).
14. **Audit append-only enforcement.** TECH-SPEC uses Postgres `RULE` which is bypassable; SECURITY.md presents it as tamper-evident. Add REVOKE/trigger and update SECURITY accordingly.
15. **`ARCHITECTURE 2.md` filename.** The "2" is unexplained; rename or remove.
