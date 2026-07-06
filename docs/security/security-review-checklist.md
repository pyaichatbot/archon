# Security-Team Review Checklist — v0.2.0

Use this checklist the way a customer security team would when deciding whether to approve Archon for a pilot or production deployment. Each item names the evidence to inspect rather than asking you to trust a claim.

| # | Check | Evidence | Status |
|---|---|---|---|
| 1 | Default-deny: an unconfigured or misconfigured policy denies rather than allows | `packages/tool-router/tests/tool-registry.test.ts` — "defaults to deny when no policy evaluator is configured"; `packages/policy/src/index.ts` (`evaluatePolicy` default-deny fallthrough) | Pass |
| 2 | Ring-2 (write/integration) actions cannot skip approval via a permissive policy bundle | `packages/tool-router/tests/tool-registry.test.ts` — "ring-2 file_write and file_edit still require approval when policy allows"; `packages/tool-router/tests/integration-approval-gate.test.ts` | Pass |
| 3 | Approved diffs are re-verified against the live file before write (no stale-approval execution) | `packages/tool-router/tests/tool-registry.test.ts` — "fails closed when the approval result diff hash does not match the shown diff"; "file_edit re-gates when the file drifts after approval" | Pass |
| 4 | Sandbox: no outbound network from the `bash` tool by default; no background processes; workspace-scoped | `packages/tool-router/tests/bash-tool.test.ts` — "denies network commands", "denies background processes", "denies absolute-path targets outside the workspace" | Pass (see residual-risk note, item 12) |
| 5 | Audit trail is hash-chained and Ed25519-signed; tampering is detectable | `packages/audit/tests/audit-signing.test.ts`; `packages/audit/tests/audit-replay.test.ts` | Pass |
| 6 | Key rotation does not invalidate historical audit chains | `packages/compliance/src/index.ts` (`rotateSigningKeyWithCheckpoint`, `verifyKeyRotationCheckpoint`); `packages/compliance/tests/compliance.test.ts` | Pass |
| 7 | GDPR/CCPA erasure is possible without breaking chain integrity | `packages/compliance/src/index.ts` (`CryptoShreddingContentStore.eraseSubject`); `packages/compliance/tests/compliance.test.ts` | Pass |
| 8 | Secrets are never logged, returned to the model, or written to the audit trail | `docs/security/internal-audit-w18.md` Finding 4; `packages/secrets/src/index.ts` (`InjectedSecret` type deliberately excludes the raw value) | Pass |
| 9 | Integration credentials are session-scoped, time-boxed, and revoked/swept, not personal long-lived tokens | `packages/secrets/src/scopedCredentialBroker.ts`; kill-session revocation + TTL sweep tests | Pass |
| 10 | Skills (agent memory artifacts) require a valid signature from a trusted, non-revoked signer before loading | `packages/skills/tests/skill-provenance.test.ts` — "rejects unsigned, tampered, unapproved, revoked, and stale-revocation skills with audit events" | Pass |
| 11 | Extensions require a valid signature and org-allowlist entry before loading; cannot disable policy/audit; are capped to a declared maximum ring | `packages/sdk/tests/extension-registry-signing.test.ts`; `packages/sdk/tests/archon-host-governance.test.ts` | Pass |
| 12 | Every mitigation-status claim in security documentation resolves to a real, currently-passing test | `docs/compliance/owasp-ar-crosswalk.md` + `packages/compliance/tests/ar-crosswalk-drift.test.ts` (CI-enforced) | Pass, with three claims corrected from `FULL` to `PARTIAL`/`N/A` this cycle — see `docs/security/internal-audit-w18.md` |
| 13 | `npm audit` reports no known vulnerabilities in the full dependency tree | `docs/security/internal-audit-w18.md` §1 | Pass (0 vulnerabilities as of 2026-07-06; re-run before your own approval, this is a point-in-time result) |
| 14 | Compliance report generation is labeled evidence, not attestation, and carries an as-of date | `packages/compliance/src/index.ts` (`generateComplianceReport` HTML output) | Pass |
| 15 | Industry-specific policy templates (healthcare, government/high-security) have been reviewed by a domain expert before use in a regulated environment | `docs/compliance/eu-ai-act-readiness-guide.md` §6–7 | **Open** — not yet reviewed; do not represent as certified until this closes |
| 16 | Independent (non-self) security audit | — | **Not yet done** — planned for Phase 3 (week 25–26), out of scope for this release |

### How to use this table

Items 1–14 are backed by an automated test that runs on every commit; re-running `npm test` (or `npm run ci:local` for the full lint/typecheck/coverage gate) reproduces the evidence rather than asking you to trust this document. Items 15–16 are process gaps, not code gaps — they are the reason this release is described as **enterprise-ready**, not **certified compliant**. A security team that requires item 15 or 16 closed before approval should treat this as a blocker for their specific use case, not as something Archon has silently glossed over.
