# Week 14 — Integration Tools + Governed MCP + Scoped Credentials (Phase 2)

**Depends on:** Weeks 5, 13
**Primary packages:** `@archon/tool-router`, `@archon/mcp`, `@archon/secrets`
**Deliverable:** GitHub/Jira/Slack tools (ring 2, approval-gated); governed MCP client (imported tools pass registry+policy+ring); session-scoped short-lived integration credentials.

## 1. Tasks & Acceptance Criteria

**Original scope (W14-1 to W14-5):**

| ID | Task | Acceptance criteria |
|---|---|---|
| W14-1a | GitHub integration (ring 2): PR/issue creation | Actions pass approval gate (P0-4). Scoped OAuth token used. |
| W14-1b | Jira integration (ring 2): ticket creation, transitions | Actions pass approval gate. Scoped API token used. |
| W14-1c | Slack integration (ring 2): messages, files, reactions | Actions pass approval gate + egress DLP. Scoped OAuth token. |
| W14-2 | Governed MCP client: stdio/http servers; import tools; assign ring by policy | MCP tools denied identically to native tools (P1-7). Untrusted servers rejected. |
| W14-4 | Scoped-credential minting: session-scoped, time-boxed tokens; revoked at session end | Integration uses minted token, not personal PAT (AR-03, E3). TTL enforced. |
| W14-5 | Egress DLP on integration/network content + secret-scan on diffs | Secrets in outbound content → deny/require_approval (E3, P1-8). Regex + classifier. |

**Enhanced scope (W14-1d to W14-7, NEW):**

| ID | Task | Acceptance criteria |
|---|---|---|
| **W14-1d** | **MS Teams integration (ring 2): chat, adaptive cards, approvals** | **Messages + approval cards pass gate. Office 365 scopes (Team.ReadWrite.All).** |
| **W14-1e** | **GitLab integration (ring 2): MR/issue creation; self-hosted endpoint** | **Supports CE/EE instances. Custom endpoint URL configurable. Same approval gate as GitHub.** |
| **W14-1f** | **Chat connector (ring 2): Mattermost, RocketChat, Discord support** | **Generic chat platform connector. Supports ≥2 implementations. Custom webhook/API endpoints.** |
| **W14-6** | **Eval harness integration: tool call telemetry** | **Native tools + MCP tools logged to SkillExecution (duration, tokens, approval latency).** |
| **W14-7** | **Integration metrics dashboard: per-tool health** | **Success rate, approval latency p95, DLP hits, top actions ranked by frequency.** |

## 2. Out of scope
- Full extension marketplace (Phase 3).
- Non-core integrations (PagerDuty/Datadog/Confluence) beyond stubs (Phase 3).
- Bidirectional MCP server *hosting* (Archon as MCP server is Phase 3).
- Custom integration builder UI (Phase 3).
- Telegram integration (excluded by policy; no enterprise compliance support).

## 3. Risk register
### 3.1 Known knowns
- Every MCP tool must be governed identically to native tools — no side door (PRD P1-7).
- Integration tokens must be scoped/short-lived, not personal PATs (AR-03).

### 3.2 Known unknowns
- MCP server trust bootstrap (who signs/allowlists, and how it's distributed).
- Token-minting support varies by provider (GitHub Apps vs PAT vs OAuth) — coverage gaps.
- DLP classifier precision/recall on real diffs (false positives block legit PRs).

### 3.3 Unknown knowns (surface now)
- We assume MCP servers are benign tool providers; a malicious MCP server is a supply-chain + injection vector (its tool *descriptions* can carry prompt injection) — treat imported descriptions as EXTERNAL content.
- We assume scoped tokens are revoked at session end; a crashed session may leak a live token — add TTL + reconciliation sweep, don't rely on graceful shutdown.
- We assume DLP catches secrets; novel secret formats slip regex — layer entropy/classifier detection.

### 3.4 Unknown unknowns (probes)
- **Probe:** connect a deliberately-malicious MCP server (poisoned tool descriptions, over-broad tools) and verify governance contains it.
- **Probe:** kill a session ungracefully and confirm minted tokens still expire/revoke.
- **Probe:** DLP red team — attempt to exfiltrate a secret through a Slack message and a PR body.

## 4. Exit checklist

**Original (W14-1 to W14-5):**
- [ ] GitHub, Jira, Slack integrations functional and approval-gated.
- [ ] MCP tools obey registry+policy+ring (test with a hostile server).
- [ ] Integrations use minted, expiring tokens; leaked-token window bounded.
- [ ] DLP blocks secret egress in messages and diffs.

**Enhanced (W14-1d to W14-7):**
- [ ] MS Teams integration working (Office 365 OAuth, adaptive cards).
- [ ] GitLab integration supports self-hosted instances (CE/EE + custom endpoint).
- [ ] Chat connector supports ≥2 platforms (Mattermost + RocketChat, or Discord + custom).
- [ ] Tool call telemetry logged to SkillExecution; integration action details captured.
- [ ] Integration metrics dashboard queryable (success rate, approval latency, DLP hits per tool).
- [ ] Documentation: [07-SPEC-INTEGRATIONS-ENTERPRISE.md](../specs/07-SPEC-INTEGRATIONS-ENTERPRISE.md) referenced.
