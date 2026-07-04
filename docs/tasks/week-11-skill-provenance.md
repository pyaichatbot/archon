# Week 11 — Skill Provenance System (Phase 2)

**Depends on:** Weeks 4, 7
**Primary packages:** `@archon/skills`
**Deliverable:** Ed25519 skill signing, verification at load, revocation list, curator queue (auto-approve + human review), `archon skill approve/revoke`.

## 1. Tasks & Acceptance Criteria

| ID | Task | Acceptance criteria |
|---|---|---|
| W11-1 | `archon skill sign` (Ed25519 over content+manifest hash) | Signed skill carries valid signature + signer id. |
| W11-2 | Verify at session load: unsigned/tampered/unapproved/revoked rejected | Dropped unsigned file → `skill_rejected` audited; never loads (AR-04). |
| W11-3 | Revocation list (local + remote) consulted before load | Revoked skill refuses to load org-wide. |
| W11-4 | Curator queue: auto-approve low-risk patterns; human review for capability-expanding | `admin/*`, `exec/*` require human approval; `coding/*` auto per policy (P1-6). |
| W11-5 | `archon skill approve/revoke` (curator role) | Only curator role can approve; action audited. |

## 2. Out of scope
- Public skill marketplace/registry sharing (Phase 3).
- agentskills.io import UX (import-with-review is a follow-up).
- Autonomous skill creation/self-patching (explicitly rejected — Hermes "reject" column).

## 3. Risk register
### 3.1 Known knowns
- Skills are persistent trusted artifacts; signing + revocation + curation is the poisoning defense (AR-04, "stronger than existing OSS").
- No silent self-modification (PRD non-goal 3).

### 3.2 Known unknowns
- Key management for signers (per-user keys vs org key) before HSM (Phase 2 later).
- Revocation propagation latency for offline/local clients.
- "Capability-expanding" classification heuristic accuracy (what auto-approves vs escalates).

### 3.3 Unknown knowns (surface now)
- We assume signature = trust; a validly-signed *malicious* skill from a compromised signer still loads — pair signing with review and least-privilege ring assignment.
- We assume revocation is fetched; offline clients need a max-staleness policy or they trust revoked skills.
- We assume Markdown skills are inert; embedded instructions are executable-by-prompt — treat skill content as code for review purposes.

### 3.4 Unknown unknowns (probes)
- **Probe:** signer-compromise tabletop — what's the blast radius and revocation time if a signing key leaks?
- **Probe:** drop a validly-signed-but-malicious skill and confirm curation/ring limits contain it.
- **Probe:** offline client with a stale revocation list — measure the exposure window.

## 4. Exit checklist
- [ ] Unsigned/tampered/revoked skills never load (test suite).
- [ ] Curator role gates capability-expanding skills.
- [ ] Revocation staleness bounded and documented.
