# Archon — Review, Corrections & Enhancements Log

**Reviewer pass:** 2026-07-04
**Scope:** Full artifact set (README, PRD, Research, Architecture, Tech Spec, Security, Roadmap, ADRs).
**Verdict:** The artifacts were already strong and internally consistent. Corrections below are the ones that were *strictly necessary* (factual accuracy, security correctness, deprecated technology, crypto status). Enhancements lift the specs from an MVP framing to a production-grade description of the system.

All present-day facts were re-verified against primary sources on 2026-07-04 (see Sources).

---

## A. Strictly-necessary corrections

| # | File(s) | Was | Now | Why it mattered |
|---|---|---|---|---|
| C1 | SECURITY | "OWASP Agentic AI Top 10 (2026)" with `ASI01…ASI10` identifiers | Archon's own `AR-01…AR-10` taxonomy, each cross-walked by name to the real **OWASP Top 10 for Agentic Applications 2026** (published 9 Dec 2025), plus the OWASP *Agentic AI — Threats and Mitigations* guide and *LLM Top 10 2025* | The `ASI` codes were not the published OWASP identifiers. Presenting invented codes as canonical OWASP in a compliance-facing doc is an audit risk. |
| C2 | SECURITY | "EU AI Act Compliance Obligations (Applying from August 2026)" | Corrected timeline: prohibitions since **2 Feb 2025**, GPAI since **2 Aug 2025**, high-risk (Annex III) originally 2 Aug 2026 but **deferred to 2 Dec 2027** by the Digital Omnibus (provisional, pending formal adoption); Annex I to 2 Aug 2028 | The headline date was wrong post-Omnibus. Compliance planning depends on the correct date. |
| C3 | ADR-004, SECURITY | "When NIST finalizes ML-DSA…"; "ML-DSA-65 … 2,420-byte signatures" | ML-DSA is **already final — FIPS 204, 13 Aug 2024**; ships as an available opt-in. ML-DSA-65 signatures are **~3,309 bytes** (2,420 is ML-DSA-44) | The standard is not pending, and the signature size cited was the wrong parameter set. |
| C4 | TECH-SPEC, ARCHITECTURE | `sqlite-vss` for local vector search | **`sqlite-vec`** (its maintained successor; sqlite-vss is deprecated / no longer developed) | Building on a deprecated, unmaintained extension is a production non-starter. |
| C5 | TECH-SPEC, SECURITY | Audit `hash = SHA-256(prevHash + payload + timestamp)` | Hash covers the **canonical serialization of all integrity-relevant fields** (session_id, seq, event_type, actor_id, payload, timestamp) via JCS (RFC 8785); added `seq` for gap detection | Hashing payload alone let an attacker alter `event_type`/`actor_id` without breaking the chain — a real tamper-evidence gap. |
| C6 | TECH-SPEC | `embedding VECTOR(1536)` hard-coded while embedding model is "configurable per org" | Dimension is **bound to the configured embedding model** at deploy (1536 / 3072 / 1024…); mixed dims per namespace rejected; re-embed migration on model change | A 1536-only schema silently breaks with any non-1536 embedding model. |
| C7 | TECH-SPEC | `model: "claude-sonnet-4-6"`, single `provider` enum conflating gateway and vendor | Illustrative current IDs, explicit `gateway` vs `provider` split, note that the org allowlist is authoritative | Removed a stale/fictional model ID and a conceptual conflation. |
| C8 | ADR-003 | (context only) | Added that Styra's commercial **DAS** is being sunset; Archon depends on OSS OPA/Rego+WASM, not the commercial product | Clarifies that the Aug-2025 Apple move does not create commercial-vendor risk for Archon. |

## B. Production-grade enhancements (MVP → full product)

These pull more of the Hermes/Pi/GSD standout capabilities into the spec **in governed form**, and close the production gaps an enterprise review would flag.

| # | Area | Added | Source pattern |
|---|---|---|---|
| E1 | Session runtime | Streaming `SessionEvent` loop, **steering** (mid-turn guidance), **follow-up queue**, cooperative **cancellation** with saga compensation | Pi steering/follow-up queues |
| E2 | Model gateway | `ModelGateway`/`GatewayPolicy`: ordered **fallback chains**, retry+jitter, per-provider **circuit breaker**, **prompt caching**, enforced token/USD **budgets**, provider **data controls** (zero-retention/no-training/DPA); wire-protocol normalization | Hermes fallback chains; Pi `pi-ai` protocol normalization |
| E3 | Secrets | **Secret broker** (`secret://` handles, values injected at exec time, never in transcript/audit), session-scoped short-lived integration credentials, egress DLP | Hermes "secrets never in chat" |
| E4 | MCP | Governed **MCP client**: imported tools pass registry + policy + ring like native tools; untrusted servers rejected | Pi/Hermes MCP client with tool filtering |
| E5 | Observability | OpenTelemetry traces on the critical path, standard metrics, **SIEM export** preserving hash-chain metadata; trace IDs in audit events | Enterprise requirement |
| E6 | Audit integrity | `seq` gap detection, per-event `key_id`/`alg`, **key rotation** with signed checkpoints + transparency log + revocation windows, Ed25519→ML-DSA-65 transition path | Enterprise/PQC requirement |
| E7 | Data lifecycle | **GDPR/CCPA erasure vs immutable audit** resolved via data minimization, **crypto-shredding**, pseudonymization, retention windows | Regulatory requirement |
| E8 | Resilience/DR | HA (stateless replicas), audit PITR, RPO/RTO targets, fail-closed on dependency loss, tested restores | Enterprise requirement |
| E9 | Governed scheduler | Policy-bound scheduled runs (no autonomous cron) | Hermes crons, governed |
| E10 | Compliance | **DORA** mapping added alongside EU AI Act | FS-regulated buyers |
| E11 | PRD/Roadmap | New P1-11…P1-15 (secrets, observability, gateway resilience, data lifecycle, key rotation); roadmap reframed so phase-0 is a production vertical, cross-cutting workstreams threaded through | Consistency |

## C. Deliberately unchanged (correct as written)

- **TypeScript monorepo** (ADR-002), **OPA-via-WASM default + YAML simple rules** (ADR-003), **Ed25519 default signing** (ADR-004), **LiteLLM gateway with direct-SDK fallback** (ADR-005) — all sound; no change.
- **Execution rings**, **default-deny policy**, **approval-gate diff-first UX**, **skill signing/curation**, **repo-as-boundary / `.archon/` state** — retained as-is.
- Non-goals (no messaging gateways, no self-modifying agent, no model hosting) — retained; they are the positioning.

## D. Follow-ups the team still owns (tracked as known unknowns in `tasks/`)

- Confirm the exact OWASP Top 10 for Agentic Applications 2026 item wording against the official PDF before any attestation.
- Watch the Digital Omnibus for formal adoption / date change before publishing compliance dates externally.
- Fill the `TBD` security contact / PGP / domain placeholders in SECURITY §7 before public launch.
- Decide company vs personal GitHub namespace and trademark policy (PRD §8, open).

---

## Sources

- [OWASP Top 10 for Agentic Applications 2026](https://genai.owasp.org/resource/owasp-top-10-for-agentic-applications-for-2026/)
- [OWASP GenAI Security Project — release announcement](https://genai.owasp.org/2025/12/09/owasp-genai-security-project-releases-top-10-risks-and-mitigations-for-agentic-ai-security/)
- [EU AI Act implementation timeline](https://artificialintelligenceact.eu/implementation-timeline/)
- [EU AI Act — Digital Omnibus deferral (Gibson Dunn)](https://www.gibsondunn.com/eu-ai-act-omnibus-agreement-postponed-high-risk-deadlines-and-other-key-changes/)
- [NIST — first finalized post-quantum standards (FIPS 203/204/205)](https://www.nist.gov/news-events/news/2024/08/nist-releases-first-3-finalized-post-quantum-encryption-standards)
- [FIPS 204 (ML-DSA) publication](https://nvlpubs.nist.gov/nistpubs/fips/nist.fips.204.pdf)
- [sqlite-vec (successor to sqlite-vss)](https://github.com/asg017/sqlite-vec)
- [Open Policy Agent — CNCF project page](https://www.cncf.io/projects/open-policy-agent-opa/)
- [Apple hires Styra/OPA maintainers; OPA remains open](https://cloudnativenow.com/features/apple-buys-styra-brains-opa-remains-open/)
