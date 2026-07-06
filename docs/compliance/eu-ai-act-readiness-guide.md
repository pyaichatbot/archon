# EU AI Act Readiness Guide

**Status:** Evidence and mapping to support a customer's own compliance program. **This is not legal advice, and it is not itself a compliance attestation.**
**As-of date:** 2026-07-06. **Review status:** `PENDING STAKEHOLDER REVIEW` — this guide has not yet been reviewed by a legal/compliance stakeholder external to engineering. Treat every date and legal characterization below as provisional until that review closes (tracked as the exit criterion for W18-2).

## 1. Why this document exists, and what it is not

Archon is a governance runtime for AI agents — it is not itself a high-risk AI system under the EU AI Act. Customers who deploy agents on Archon may be in scope for Act obligations, and Archon's audit/policy infrastructure produces evidence that helps them satisfy those obligations. This guide maps each Article Archon touches to the concrete Archon feature and the automated test that proves the feature works, so a customer's compliance team can decide for themselves whether the evidence meets their bar — Archon does not decide that for them.

## 2. Timeline caveats (verify against the Official Journal before relying on any date)

- Prohibited-practice bans: in force since **2 Feb 2025**.
- General-purpose AI (GPAI) model obligations: in force since **2 Aug 2025**.
- High-risk (Annex III) system obligations: originally **2 Aug 2026**; the **Digital Omnibus** package (provisional political agreement, May 2026, **pending formal adoption and publication** as of this document's as-of date) would defer these to **2 Dec 2027**.
- AI embedded in regulated products (Annex I): the same Digital Omnibus proposal would defer these to **2 Aug 2028**.

None of these deferred dates are final. Re-verify against the Official Journal of the European Union before using any date in a customer-facing commitment.

## 3. Article-level mapping

| Article | Requirement (paraphrased) | Archon feature | Evidence |
|---|---|---|---|
| Art. 9 | Risk management system | Policy engine + threat model + OWASP crosswalk | `docs/compliance/owasp-ar-crosswalk.md`; `packages/policy/tests/opa-policy-engine.test.ts` |
| Art. 10 | Data governance | Memory namespacing; per-subject crypto-shredding | `packages/compliance/tests/compliance.test.ts`; `packages/memory/tests/*` (namespace isolation) |
| Art. 11 | Technical documentation | PRD, architecture, security, and this readiness guide | `docs/specs/01-PRD.md`, `docs/specs/03-ARCHITECTURE.md`, `docs/specs/SECURITY.md` |
| Art. 12 | Transparency logging (record-keeping) | Ed25519-signed, hash-chained audit trail | `packages/audit/tests/audit-signing.test.ts`; `packages/audit/tests/audit-replay.test.ts` |
| Art. 13 | Transparency to users | Session replay + diff-first approval UI | `packages/audit/tests/*replay*`; `packages/tool-router/tests/tool-registry.test.ts` (`"gates file_write per action, shows exact diff..."`) |
| Art. 14 | Human oversight | Approval gates, `require_human_loop` policy effect, kill switch | `packages/policy/tests/*`; `packages/core/tests/kill-switch.test.ts` |
| Art. 15 | Accuracy, robustness | Verification checks (workflow), resilient gateway (retries/circuit breaker) | `packages/workflow/tests/*`; `packages/gateway/tests/resilient-gateway.test.ts` |
| Art. 16 | Obligations for providers | Compliance report generation (`archon compliance report`) | `packages/compliance/src/index.ts` (`generateComplianceReport`); `packages/compliance/tests/compliance.test.ts` |

## 4. DORA (financial services) cross-reference

Financial-services customers additionally look at the Digital Operational Resilience Act (in force since 17 Jan 2025). Archon's contribution is unchanged from `docs/specs/SECURITY.md` §3.1: versioned policy bundles for ICT change management, the signed audit trail for incident reconstruction, the eval harness/deterministic replay for resilience testing evidence, and the provider-neutral model gateway for third-party ICT concentration risk. The `finserv.yaml` policy template (`packages/policy/templates/finserv.yaml`) encodes the corresponding default posture (human review on writes, approval on network/integration egress).

## 5. Erasure vs. immutable audit

Unchanged in substance from `docs/specs/SECURITY.md` §3.2: Archon's audit chain is append-only by design, which is in tension with GDPR/CCPA erasure. The resolution is crypto-shredding — sensitive content lives in a separate, per-subject-encrypted content store; an erasure request destroys the subject's key, and the hash chain (which covers hashes/metadata, not raw content) remains verifiable. See `packages/compliance/src/index.ts` (`CryptoShreddingContentStore`) and its test coverage in `packages/compliance/tests/compliance.test.ts` for the mechanism, and `docs/runbooks/week-16-dr.md` for the operational runbook.

## 6. What a customer should independently verify before attesting

This guide is Archon's honest description of what it built and tested. It is **not** a substitute for the customer's own legal review, because:

1. Whether Archon's evidence *satisfies* a given Article for a *specific deployment* depends on how the customer configures policy, what agents they run, and what data those agents touch — none of which Archon controls.
2. The Digital Omnibus timeline is provisional (§2). A customer relying on the deferred dates should confirm formal adoption first.
3. `healthcare.yaml` and `government.yaml` (`packages/policy/templates/`) are engineering-authored starting points for HIPAA-aligned and high-security postures, respectively. **Neither has been reviewed by a domain compliance/legal reviewer as of this document's as-of date** (tracked in `docs/security/internal-audit-w18.md` §3 as an open item, consistent with the week-18 risk register's "known unknown": *"HIPAA/gov template correctness without a domain reviewer"*). Do not represent either template as HIPAA- or FedRAMP-certified; represent them as a reviewed engineering starting point once the review closes, and as an unreviewed starting point until then.

## 7. Review status and sign-off

| Reviewer role | Status | Date |
|---|---|---|
| Legal/compliance stakeholder (external to engineering) | **Not yet reviewed** | — |
| Domain reviewer — `healthcare.yaml` | **Not yet reviewed** | — |
| Domain reviewer — `government.yaml` | **Not yet reviewed** | — |

The `v0.2.0` exit checklist item "EU AI Act readiness guide reviewed by legal/compliance stakeholder" (week-18 task W18-2) is honestly **not satisfied** by engineering alone — this table exists so that gap is visible rather than silently claimed away. Update this table in place once each review closes; do not delete the "not yet reviewed" history.
