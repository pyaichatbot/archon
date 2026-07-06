# Archon — Enterprise Agent Harness

> A secure runtime where employees use approved AI agents with identity, policy, permissions, tool controls, memory boundaries, approval workflows, audit, and replay.
>
> The product is not the agent. The product is the **enterprise control plane around agents**.

[![CI](https://github.com/pyaichatbot/archon/actions/workflows/ci.yml/badge.svg)](https://github.com/pyaichatbot/archon/actions/workflows/ci.yml)
[![License: Apache 2.0](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-blue.svg)](https://www.typescriptlang.org/)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.0.0-339933.svg)](package.json)
[![Coverage Gate](https://img.shields.io/badge/coverage%20gate-92%25%20min-brightgreen.svg)](scripts/local_ci_gate.sh)
[![Docker](https://img.shields.io/badge/container-Docker-2496ED.svg)](Dockerfile)
[![Helm](https://img.shields.io/badge/deploy-Helm-0F1689.svg)](helm/archon-runtime/Chart.yaml)

Archon gives employees governed task agents — coding, documentation, SDLC, incident analysis, testing, knowledge search, workflow automation — that stay inside company-approved boundaries with a full, cryptographically signed audit trail. See [docs/specs/00-README.md](docs/specs/00-README.md) for the full thesis, architecture, and roadmap.

## Repository Metadata

| Field | Value |
| --- | --- |
| **Primary language** | TypeScript |
| **Runtime** | Node.js 22+ |
| **Package manager** | npm workspaces |
| **Workspace packages** | 19 packages under `packages/*` |
| **License** | Apache-2.0 |
| **CI** | GitHub Actions on Ubuntu and macOS |
| **Quality gate** | ESLint, TypeScript build, Vitest, 92% minimum statements/lines/functions coverage |
| **Deployment assets** | Dockerfile and Helm chart under `helm/archon-runtime` |
| **Security model** | Policy gates, RBAC/SSO, scoped credentials, signed hash-chained audit, replay, DLP, approvals |
| **Current roadmap coverage** | Weeks 01-20 implemented; week 21+ roadmap remains in `docs/tasks` |

### Languages And File Types

| Language / file type | Tracked files | Primary use |
| --- | ---: | --- |
| TypeScript (`.ts`) | 140 | Runtime packages, CLI, server, policy, audit, tests |
| Markdown (`.md`) | 73 | Specs, task plans, runbooks, security and compliance docs |
| JSON (`.json`) | 43 | Package manifests, TypeScript configs, fixtures |
| YAML (`.yaml`, `.yml`) | 12 | Helm chart, policy examples, CI |
| Shell (`.sh`) | 2 | Local CI and automation scripts |
| JavaScript / MJS (`.js`, `.mjs`) | 2 | ESLint config and test fixture server |

### Technology Stack

- **Core:** TypeScript, Node.js 22, npm workspaces, strict TypeScript builds.
- **Testing and quality:** Vitest, V8 coverage, ESLint, local CI gate via `npm run ci:local`.
- **Server/runtime:** Fastify server mode, CLI runtime, LiteLLM/OpenAI-compatible gateway adapter, resilient model gateway.
- **Governance:** YAML policy engine, approval queues, RBAC, SSO-derived identity, scoped credential broker, egress DLP.
- **Audit and compliance:** SQLite and Postgres audit stores, Ed25519 event signatures, SHA-256 hash chain, replay, SIEM export verification, compliance reports.
- **Deployment:** Docker image, Kubernetes manifests through Helm, Redis policy cache support, Postgres-backed production audit storage.

### Workspace Packages

| Package | Responsibility |
| --- | --- |
| `@archon/approval` | Approval prompts, decisions, escalation flow, persisted approval state |
| `@archon/audit` | Signed hash-chained audit storage, verification, replay rendering |
| `@archon/cli` | Operator CLI, session commands, server startup, compliance reporting, interactive chat |
| `@archon/compliance` | Compliance report generation, SIEM export verification, erasure/key-rotation primitives |
| `@archon/context` | Context assembly and boundary-aware task inputs |
| `@archon/core` | Agent session runtime contracts and shared event types |
| `@archon/gateway` | Model gateway abstraction and resilient provider streaming |
| `@archon/identity` | Identity, token, SSO/RBAC support |
| `@archon/mcp` | MCP transport, trust, import, and hosted adapter integration |
| `@archon/memory` | Bounded memory storage and retrieval |
| `@archon/policy` | YAML policy evaluation, async policy hooks, Redis-backed cache |
| `@archon/sdk` | Extension SDK and marketplace-facing registry contracts |
| `@archon/secrets` | Scoped credential brokerage and secret handling |
| `@archon/server` | Fastify HTTP API, approval UI APIs, replay endpoints, health checks |
| `@archon/skills` | Skill signing, approval, revocation, provenance governance |
| `@archon/telemetry` | Runtime telemetry primitives |
| `@archon/tool-router` | Tool registry, DLP, integrations, routing and policy enforcement |
| `@archon/web` | Server-rendered web approval inbox/detail surfaces |
| `@archon/workflow` | SDLC workflow planning, execution, verification evidence |

## Quickstart

Requires Node.js 22+.

```bash
git clone https://github.com/pyaichatbot/archon.git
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
- **GitHub Discussions:** https://github.com/pyaichatbot/archon/discussions (Q&A, feature proposals, RFCs)
- **Security contact:** see [SECURITY.md](docs/specs/SECURITY.md) for the responsible-disclosure process and threat model.

## Contributing

Issues and pull requests are welcome. Read [AGENTS.md](AGENTS.md) for the repo's contribution/CI conventions (TDD, coverage gates, lint/typecheck) before opening a PR.

## License

Apache License 2.0 — see [LICENSE](LICENSE).
