# Archon — Enterprise Agent Harness

> A secure runtime where employees use approved AI agents with identity, policy, permissions, tool controls, memory boundaries, approval workflows, audit, and replay.
>
> The product is not the agent. The product is the **enterprise control plane around agents**.

[![License: Apache 2.0](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](LICENSE)

Archon gives employees governed task agents — coding, documentation, SDLC, incident analysis, testing, knowledge search, workflow automation — that stay inside company-approved boundaries with a full, cryptographically signed audit trail. See [docs/specs/00-README.md](docs/specs/00-README.md) for the full thesis, architecture, and roadmap.

## Quickstart

Requires Node.js 22+.

```bash
git clone https://github.com/archon-project/archon.git
cd archon
npm install
npm run build

# Validate a policy file
npx archon policy validate examples/policy.yaml

# Start a governed session that reads a file under policy control
npx archon session start \
  --workdir "$(pwd)" \
  --path README.md \
  --policy examples/policy.yaml \
  --audit-db ~/.archon/audit.db

# Inspect the signed, hash-chained audit trail for that session
npx archon audit events --session <session-id> --audit-db ~/.archon/audit.db

# Verify the chain: hash integrity, Ed25519 signatures, sequence gaps, signing keys
npx archon audit verify --session <session-id> --audit-db ~/.archon/audit.db

# Replay the session's prompts, decisions, tool calls, and approvals in order
npx archon audit replay --session <session-id> --audit-db ~/.archon/audit.db
```

Every audit event is SHA-256 hash-chained to the previous event and signed with Ed25519 (`archon audit verify` detects any tampering — edited fields, deleted events, or reordered events all break the chain). See [SECURITY.md](docs/specs/SECURITY.md) for the full threat model.

## Documentation

Start at [docs/specs/00-README.md](docs/specs/00-README.md) for the document map (PRD, architecture, specs, ADRs) and [docs/tasks/README.md](docs/tasks/README.md) for the week-by-week execution plan.

Writing an extension or embedding Archon under your own orchestrator? See [docs/extensions/README.md](docs/extensions/README.md) (API reference) and [docs/extensions/tutorial.md](docs/extensions/tutorial.md) (step-by-step, with a working example under [examples/extensions/example-extension](examples/extensions/example-extension)).

## Community

- **Discord:** https://discord.gg/archon-project (community chat, support, roadmap discussion)
- **GitHub Discussions:** https://github.com/archon-project/archon/discussions (Q&A, feature proposals, RFCs)
- **Security contact:** see [SECURITY.md](docs/specs/SECURITY.md) for the responsible-disclosure process and threat model.

## Contributing

Issues and pull requests are welcome. Read [AGENTS.md](AGENTS.md) for the repo's contribution/CI conventions (TDD, coverage gates, lint/typecheck) before opening a PR.

## License

Apache License 2.0 — see [LICENSE](LICENSE).
