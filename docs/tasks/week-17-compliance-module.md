# Week 17 — Compliance Module + SIEM + Data-Lifecycle/Erasure (Phase 2)

**Depends on:** Weeks 4, 12, 16
**Primary packages:** `@archon/audit`, `@archon/telemetry`, `@archon/server`
**Deliverable:** EU AI Act Article mapping + OWASP Agentic evidence generation, `archon compliance report` (PDF+HTML), SIEM export, crypto-shredding erasure path, full key-rotation w/ transparency log.

## 1. Tasks & Acceptance Criteria

| ID | Task | Acceptance criteria |
|---|---|---|
| W17-1 | `archon compliance report --from --to` → PDF + HTML | Report maps controls to EU AI Act Articles + Archon `AR-*`/OWASP crosswalk; reproducible. |
| W17-2 | SIEM export (Splunk/Sentinel/Elastic) preserving hash-chain metadata | Exported events independently verifiable in the SIEM (E5). |
| W17-3 | Crypto-shredding erasure: per-subject keys; erasure destroys key, chain stays valid | GDPR/CCPA erasure request satisfied without breaking audit verification (E7, SECURITY §3.2). |
| W17-4 | Full key-rotation: signed `KEY_ROTATION` checkpoints + transparency log + revocation windows | Rotate keys with zero chain invalidation; verifier trusts the transparency log (E6). |
| W17-5 | Policy version history audit | Show which policy was in force on any date (compliance requirement). |

## 2. Out of scope
- Certified/attested compliance (needs external audit — Phase 3).
- SOC 2 Type II evidence over time (starts accruing, completes post-v1).
- Automated regulator questionnaire answering.

## 3. Risk register
### 3.1 Known knowns
- EU AI Act high-risk deadline deferred to 2 Dec 2027 (Digital Omnibus); GPAI since Aug 2025 (verified, C2).
- Immutable audit vs erasure is reconciled by crypto-shredding (E7).
- Report content is only as good as the mappings — the crosswalk is Archon's, not OWASP's canonical (C1).

### 3.2 Known unknowns
- Exact wording of the OWASP Top 10 for Agentic Applications 2026 items (confirm vs official PDF before attestation).
- Whether auditors accept crypto-shredding as "erasure" in each jurisdiction.
- SIEM schema/CIM mapping differences across Splunk/Sentinel/Elastic.

### 3.3 Unknown knowns (surface now)
- We assume a compliance report proves compliance; it provides *evidence* — over-claiming is a legal risk. Label reports as evidence, not attestation.
- We assume erasure = key destruction; if any plaintext copy exists in backups/SIEM, the subject isn't erased — erasure must fan out to all copies.
- We assume dates are stable; the Omnibus is not yet formally adopted — reports must state the "as-of" date and provisional status.

### 3.4 Unknown unknowns (probes)
- **Probe:** have a compliance/legal reviewer red-team a generated report for over-claiming.
- **Probe:** issue an erasure request and hunt for surviving plaintext across DB, backups, SIEM, and replay HTML.
- **Probe:** verify a SIEM-exported chain independently of Archon to prove the export is self-standing.

## 4. Exit checklist
- [ ] Erasure destroys all copies; chain still verifies (test).
- [ ] SIEM export independently verifiable.
- [ ] Key rotation leaves historical chains valid.
- [ ] Reports labeled evidence + as-of date + provisional-law caveat.
