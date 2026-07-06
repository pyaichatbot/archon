# Changelog

All notable changes to Archon are documented here. Dates are the day the change was merged, not necessarily the day it was announced.

## v0.2.0 — 2026-07-06 — Enterprise readiness (Phase 2 close) + platform (Phase 3 start)

### Compliance and security (Week 18)

- **OWASP/AR-\* evidence crosswalk** (`docs/compliance/owasp-ar-crosswalk.md`): every `AR-01`…`AR-10` claim now links to a specific test, and a CI-enforced drift check (`packages/compliance/tests/ar-crosswalk-drift.test.ts`) fails the build if the doc and the test suite disagree. This audit found and corrected three claims in `docs/specs/SECURITY.md` that had drifted ahead of the implementation (AR-07, AR-08, AR-10) — see the crosswalk doc and `docs/security/internal-audit-w18.md` for detail.
- **EU AI Act readiness guide** (`docs/compliance/eu-ai-act-readiness-guide.md`): Article 9–16 mapping with as-of dates, Digital Omnibus provisional-timeline caveats, and an explicit, honest review-status tracker (not yet reviewed by a legal/compliance stakeholder as of this release).
- **`healthcare.yaml` and `government.yaml` policy templates** (`packages/policy/templates/`): HIPAA-aligned and high-security starting-point templates, each validated and scenario-tested. Both are engineering-authored and explicitly labeled as **not yet reviewed by a domain compliance reviewer** — see the readiness guide §6–7.
- **Internal security audit** (`docs/security/internal-audit-w18.md`): zero known dependency vulnerabilities (`npm audit`); zero critical/high findings; confirmed controls (hash-derived SQL identifiers, secret values never logged) and one accepted residual risk (pattern-based, not full-shell-parser, network/background guards in the `bash` tool — unchanged, documented mitigation is containerization).
- `archon --version` / `-v` / `version`: the CLI now reports its own package version instead of leaving users to guess.

### SDK and extensions (Weeks 19–20)

- **`@archon/sdk`**: an embeddable host (`ArchonHost`) for driving Archon sessions under a host application's own orchestration, with governance (policy, approval, audit) enforced beneath the SDK boundary — not beside it, so a host cannot bypass it.
- **Extension API**: `registerTool`, `on(event)`, and `registerCommand`, matching `docs/specs/TECH-SPEC.md` §8. Extensions add capabilities; they cannot disable policy or audit.
- **Ed25519-signed, allowlisted extension registry**: unsigned or tampered extension manifests refuse to load; an org allowlist gates which publisher/name pairs may load at all; each extension declares a maximum execution ring, enforced at registration.
- **First-party extensions** wrapping GitHub, Jira, Slack, GitLab, MS Teams, Mattermost, RocketChat, Discord, PagerDuty, Datadog, and Confluence (11 total) — see `docs/extensions/README.md`.
- **Extension developer docs and tutorial** (`docs/extensions/README.md`, `docs/extensions/tutorial.md`) plus a runnable example extension (`examples/extensions/example-extension/`).

### Compatibility

No breaking changes to existing public package APIs. `loadPolicyTemplates()` gained two additional keys (`healthcare`, `government`) on its existing return object — existing callers destructuring `default`/`finserv` are unaffected.

## v0.1.1 and earlier — Weeks 1–17

Core scaffold, YAML/OPA policy engine, approval gate, signed/replayable audit trail, resilient model gateway, native tool sandbox (bash/file/git), full enterprise toolset (SDLC workflow, context builder, memory + skill provenance, server mode with SSO/RBAC, native integrations, web approval UI, Kubernetes/Helm + DR, compliance module). See `docs/tasks/week-01-core-scaffold.md` through `docs/tasks/week-17-compliance-module.md` for the week-by-week task-to-implementation record.
