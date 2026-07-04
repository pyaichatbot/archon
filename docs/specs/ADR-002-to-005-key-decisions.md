# ADR-002: TypeScript Over Python for the Runtime

**Status:** Accepted | **Date:** 2026-07-04

## Decision
Archon's runtime (`@archon/core`, `@archon/cli`, `@archon/server`) is TypeScript (Node.js). Python is used only for optional tooling (eval scripts, RAG preprocessing, data analysis).

## Rationale
- Pi and GSD Pi proved TypeScript is the right substrate for agent harnesses: Ink TUI, npm ecosystem, async-native, strong type inference.
- The only successful minimal agent harness architectures at scale (Pi: 58k stars, GSD Pi, OpenClaw: 145k stars) are TypeScript.
- OPA WASM runs in Node.js with <0.1ms p99 — the policy engine requirement is met.
- Python adds a second runtime dependency with no clear benefit for the core harness.

## Alternatives Rejected
- Python-only: Hermes Agent pattern; no TUI primitives; subprocess overhead for OPA.
- Go: Single binary is attractive but limits npm/TypeScript extension ecosystem.
- Rust (pi_agent_rust pattern): Correct for performance but dramatically narrows contributor pool.

---

# ADR-003: OPA (Open Policy Agent) as Default Policy Engine

**Status:** Accepted | **Date:** 2026-07-04

## Decision
OPA (via WASM) is the default advanced policy engine. YAML simple rules are the default for 80% of use cases. Cedar is offered as an optional alternative for relationship-based policies.

## Rationale
- OPA: CNCF **graduated** project (graduated 29 Jan 2021). In production at Netflix, Goldman Sachs, Google Cloud, T-Mobile. Sub-millisecond WASM evaluation. Supports Rego (expressive, audited) and data-driven policies.
- OPA WASM eliminates the need for a separate OPA server process — runs in-process, no network hop, deterministic latency.
- Cedar (AWS) is the right model for relationship-based ABAC, but ecosystem and tooling are smaller. Supported as an option.
- In August 2025, OPA's creators (Styra founders) joined Apple; the CNCF confirmed no governance or licensing changes and OPA remains a graduated project. Styra's commercial **DAS** offering is being sunset in favor of community maintenance — so Archon depends on the open-source OPA/Rego + WASM path, not on Styra's commercial product, which removes commercial-vendor risk.

## Risk
OPA as critical dependency: if OPA WASM has a security vulnerability, all Archon policy evaluations are affected. Mitigation: pin OPA WASM version; isolate evaluation in a worker thread; monitor CNCF security advisories.

---

# ADR-004: Ed25519 for Audit Trail and Skill Signing

**Status:** Accepted | **Date:** 2026-07-04

## Decision
Ed25519 (via `@noble/ed25519`) is the signing algorithm for the audit trail hash chain and for skill file provenance.

## Rationale
- Ed25519: 64-byte signatures (compact), fast (both sign and verify under 1ms), well-audited, widely supported.
- `@noble/ed25519`: Zero dependencies, pure TypeScript, audited by Cure53, used in production by major projects.
- Alternative (ML-DSA-65): Post-quantum secure but ~3,309-byte signatures (ML-DSA-44 is ~2,420 bytes) and slower. Relevant for 10+ year audit retention.
- Alternative (RSA-PSS): 512-byte signatures, slower, no advantage over Ed25519 for this use case.

## Upgrade Path
ML-DSA is **already a finalized NIST standard — FIPS 204, published 13 August 2024** (formerly CRYSTALS-Dilithium); it is not pending. Archon therefore ships ML-DSA-65 as an **available opt-in** signing mode for long-retention chains, selected per organization. The algorithm is recorded per event (`alg` field) and per signing key (`keyId`), so a single chain can transition Ed25519 → ML-DSA-65 at a key-rotation checkpoint (see SECURITY §4.4–4.5) without invalidating earlier events. Existing Ed25519 chains remain valid.

---

# ADR-005: LiteLLM as Model Gateway

**Status:** Accepted | **Date:** 2026-07-04

## Decision
LiteLLM is the model gateway abstraction layer. Archon's `@archon/gateway` package wraps LiteLLM. Direct provider SDKs are fallback adapters.

## Rationale
- LiteLLM supports 100+ providers under one API surface: Azure OpenAI, Anthropic, Gemini, Vertex, Bedrock, Mistral, Groq, local (Ollama, LM Studio).
- LiteLLM is production-proven and maintained actively.
- Alternatives (building own adapter, using OpenAI SDK only) create provider lock-in that enterprise customers cannot accept.
- LiteLLM failure mode: if LiteLLM has an outage, Archon falls back to direct provider SDK. This is the contingency, not the primary.

## Enterprise Consideration
Some enterprises cannot use LiteLLM's managed proxy and need a fully on-prem gateway. Archon supports this: `@archon/gateway` can point to any OpenAI-compatible endpoint (Azure OpenAI, Ollama, internal LiteLLM proxy, vLLM).
