# Week 4 — Audit Signing, Hash Chain, Replay + Launch (Phase 0→1 handoff)

**Depends on:** Weeks 1–3
**Primary packages:** `@archon/audit`, `@archon/cli`
**Deliverable:** Ed25519-signed, SHA-256 hash-chained audit with `seq`, `key_id`, `alg`; `archon audit verify` detects tampering; terminal replay; **README + repo public**.

## 1. Tasks & Acceptance Criteria

| ID | Task | Acceptance criteria |
|---|---|---|
| W4-1 | Ed25519 signing (`@noble/ed25519`) over canonical event (JCS/RFC 8785) covering all fields | Editing any field (payload, event_type, actor, timestamp) invalidates verification (P0-6, AR-04/AR-12 audit). |
| W4-2 | SHA-256 hash chain: `hash = SHA-256(prevHash || JCS(fields))`; genesis = 64 zeros | Any deleted/reordered event breaks the chain; `seq` gaps detected independently of timestamps. |
| W4-3 | Per-event `key_id` + `alg` (rotation-ready groundwork) | Verifier resolves key by `key_id`; single chain can carry >1 key. |
| W4-4 | `archon audit verify --session <id>` | Reports events verified, signatures valid, no gaps, signing key; tamper → clear failure + offending event. |
| W4-5 | Session replay (terminal format) | Replays prompts/decisions/tool calls/approvals in order from the audit chain. |
| W4-6 | README v1, quickstart, LICENSE (Apache-2.0), Discord + Discussions | Cold reader reaches a governed run in ≤30 min (PRD goal). |

## 2. Out of scope (this week)
- HTML/JSON replay formats (Week 10).
- Full key-rotation checkpoints + transparency log (Phase 2 hardening; groundwork only now).
- HSM/KMS signing (server/enterprise modes later).

## 3. Risk register
### 3.1 Known knowns
- Ed25519 default; ML-DSA-65 (FIPS 204, final Aug 2024) is the documented opt-in (ADR-004).
- Hash must cover all integrity-relevant fields, not payload alone (correction C5).
- Canonical serialization must be deterministic cross-platform → JCS/RFC 8785.

### 3.2 Known unknowns
- Timestamp source/precision and monotonicity guarantees (clock skew vs `seq`).
- Local-mode key storage (ephemeral per-session) vs the eventual KMS story — keep the seam.
- Replay fidelity: can we reconstruct exactly, or only approximately, non-deterministic LLM output? (Store hashes + raw where policy allows.)

### 3.3 Unknown knowns (surface now)
- We assume JSON serialization is stable — it is **not** without canonicalization; float/ordering/unicode differences silently break verification. JCS is mandatory, not optional.
- We assume the signing key is safe in memory locally; document that local mode is not the enterprise trust model.
- We assume verifiers trust the store for public keys — they must trust a separate key directory/transparency source (built out in Phase 2).

### 3.4 Unknown unknowns (probes)
- **Probe:** cross-platform verification — sign on macOS, verify on Linux/Windows/WASM to expose serialization drift.
- **Probe:** adversarial tamper suite (bit-flip, field-swap, event-drop, event-reorder, re-sign-with-wrong-key) — all must be caught.
- **Probe:** launch-day load — public repo + HN post can surface install failures on OS/arch combos the team never tested.

## 4. Exit checklist
- [ ] Tamper suite fully caught by `audit verify`.
- [ ] Cross-platform sign/verify parity proven.
- [ ] Quickstart validated by someone outside the team.
- [ ] Repo public; LICENSE + SECURITY contact present (or tracked).
