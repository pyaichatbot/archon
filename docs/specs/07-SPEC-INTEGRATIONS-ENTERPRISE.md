# Spec: Enterprise Native Integrations

**Status:** Enhancement to Week 14 + Week 21–22 eval harness  
**Last Updated:** 2026-07-04  
**Scope:** Native integrations (GitHub, Jira, Slack, MS Teams, GitLab, chat), governed MCP, eval harness telemetry integration

---

## Overview

This spec details Archon's native integration ecosystem for enterprises, including:

1. **Native integrations** (ring 2) — GitHub, Jira, Slack, MS Teams, GitLab, chat connectors
2. **Governed MCP client** — Imported MCP tools pass policy + ring + allowlist (identical to native tools)
3. **Scoped credentials** — Session-scoped, time-boxed tokens (no personal PATs in transcript)
4. **Eval harness integration** — Tool calls logged to skill execution telemetry; integration usage tracked
5. **Connector proposals** — Agents can request new integrations via approval queue

---

## 1. Native Integrations (Week 14, Phase 2)

### 1.1 Core Three: GitHub, Jira, Slack

**GitHub integration (ring 2):**
```typescript
interface GitHubTool extends Tool {
  name: 'github'
  actions: {
    'create_pr': { title, body, baseBranch, headBranch }
    'create_issue': { title, body, labels, assignee }
    'list_prs': { state?, labels?, assignee? }
    'list_issues': { state?, labels?, assignee? }
    'add_comment': { prNumber | issueNumber, body }
    'merge_pr': { prNumber, mergeMethod }
    'update_issue': { issueNumber, state, assignee, labels }
  }
  ring: 2                                    // Requires approval gate
  scopes: ['repo:read', 'repo:write']        // Minted per session
}
```

**Jira integration (ring 2):**
```typescript
interface JiraTool extends Tool {
  name: 'jira'
  actions: {
    'create_ticket': { project, issueType, summary, description, priority }
    'update_ticket': { key, status, assignee, labels }
    'link_ticket': { key, linkType, targetKey }
    'add_comment': { key, comment }
    'list_tickets': { jql }
    'transition_ticket': { key, transition }
  }
  ring: 2
  scopes: ['read:jira-work', 'write:jira-work']
}
```

**Slack integration (ring 2):**
```typescript
interface SlackTool extends Tool {
  name: 'slack'
  actions: {
    'send_message': { channel, text, thread_ts? }
    'create_thread': { channel, text }
    'list_messages': { channel, limit, oldest? }
    'add_reaction': { channel, timestamp, emoji }
    'upload_file': { channel, file, title? }
  }
  ring: 2
  scopes: ['chat:write', 'files:write']
}
```

### 1.2 Enterprise Chat Integrations (Week 14, NEW)

**MS Teams integration (ring 2):**
```typescript
interface MsTeamsTool extends Tool {
  name: 'ms_teams'
  actions: {
    'send_message': { teamId, channelId, text }
    'create_adaptive_card': { teamId, channelId, card }
    'send_approval_card': { teamId, channelId, title, approvalContext }
    'list_messages': { teamId, channelId, limit }
    'add_reaction': { teamId, channelId, messageId, emoji }
    'upload_file': { teamId, channelId, file }
  }
  ring: 2
  scopes: ['Team.ReadWrite.All', 'Chat.Send', 'ChannelMessage.Send']
  description: 'MS Teams for enterprise chat; replaces Slack in orgs using Office 365'
}
```

**GitLab integration (ring 2, in-house instances):**
```typescript
interface GitLabTool extends Tool {
  name: 'gitlab'
  endpoint?: string                           // Self-hosted instance URL
  actions: {
    'create_mr': { project, title, description, sourceBranch, targetBranch }
    'create_issue': { project, title, description, labels, assignee }
    'list_mrs': { project, state?, assignee? }
    'list_issues': { project, state?, labels? }
    'add_comment': { project, mrNumber | issueNumber, body }
    'merge_mr': { project, mrNumber }
    'update_issue': { project, issueNumber, state, assignee }
  }
  ring: 2
  scopes: ['api', 'read_repository', 'write_repository']
  description: 'GitLab for in-house source control; supports self-hosted CE/EE'
}
```

**Generic Chat Connector (ring 2, extensible):**
```typescript
interface ChatConnectorTool extends Tool {
  name: 'chat'
  chatType: 'mattermost' | 'rocketchat' | 'discord' | 'telegram' | 'custom'
  endpoint: string                            // For self-hosted, webhook URL, or API endpoint
  actions: {
    'send_message': { channel | userId, text, formatted? }
    'create_thread': { channel, text }
    'add_reaction': { channel, messageId, emoji }
    'list_messages': { channel, limit }
    'upload_file': { channel, file }
  }
  ring: 2
  scopes: ['message:send', 'channel:read', 'file:upload']
  description: 'Generic chat platform connector; e.g., Mattermost for self-hosted teams'
  note: 'Telegram excluded by policy in enterprise due to lack of compliance controls'
}
```

### 1.3 Integration Approval Gate (Ring 2)

Every action triggered by an integration tool requires approval (same as file writes):

```
Agent call: github.create_pr({ ... })
  ↓
ApprovalGate triggered
  ↓
Diff shown: "Create PR in my-org/my-repo"
  ↓
User approves in CLI/Web UI
  ↓
github.create_pr executed
  ↓
AuditEvent logged with approval signature
```

### 1.4 Scoped Credentials (AR-03)

Every integration uses session-scoped, time-boxed credentials—not the user's personal tokens:

```typescript
interface ScopedCredential {
  provider: string                            // 'github', 'jira', 'slack', etc.
  sessionId: string
  token: string                               // Minted OAuth token or API key
  expiresAt: Date                             // TTL: typically 1 hour
  scopes: string[]                            // e.g., ['repo:write', 'issues:write']
  mintedAt: Date
}

// Lifecycle:
// 1. Session starts → secret broker mints credentials for enabled integrations
// 2. Tool call → credential injected into tool process environment (never in transcript)
// 3. Session ends → credentials explicitly revoked + TTL ensures cleanup
// 4. Crashed session → TTL + reconciliation sweep ensures token expiration
```

### 1.5 Egress DLP (E3, P1-8)

Integration actions (PR comments, Slack messages, Jira descriptions) are scanned for secrets:

```typescript
interface EgressDLP {
  scan(content: string, context: ToolCallContext): Promise<DLPResult>
  // Returns: { passed, findings: [{ type, severity, position, recommendation }] }
  
  // Scanning rules:
  // - Regex: AWS keys, API tokens, credentials (configurable pattern library)
  // - Classifier: entropy detection on high-entropy strings
  // - Custom: org-specific PII (SSN, credit card formats, customer IDs)
}

// Example:
content = "Generated API key: sk-proj-abc123...xyz789"
result = {
  passed: false,
  findings: [{
    type: 'api_key',
    severity: 'deny',
    position: [20, 45],
    recommendation: 'Use secret broker; replace with secret://github/token handle'
  }]
}
// Tool action denied; user notified
```

---

## 2. Governed MCP Client (Week 14)

MCP servers are connected, but tools imported from MCP pass the **same governance as native tools**.

### 2.1 MCP Server Trust Model

```typescript
interface MCPServerConfig {
  name: string                                // 'databricks', 'slack-rpc', etc.
  transport: 'stdio' | 'http'
  command?: string                            // For stdio: "python /path/to/server.py"
  url?: string                                // For http: "https://..."
  trust: 'org_signed' | 'allowlisted'
  toolAllowlist?: string[]                    // Optional per-server tool filter
}

// Trust model:
// - 'org_signed': MCP server binary signed by org (Ed25519). Verified before connect.
// - 'allowlisted': Server URL/command in policy allowlist. No signature verification.
// - Untrusted (default): Connection refused. Error logged to audit.
```

### 2.2 Imported Tools → Native Tools

```typescript
interface MCPClient {
  connect(server: MCPServerConfig): Promise<MCPConnection>
  
  // Import tools from server; wrap as native Tools with ring assignment
  importTools(conn: MCPConnection, policy: PolicyBundle): Promise<Tool[]>
}

// Example: MCP server exposes `databricks/query` tool
// Input:
{
  name: 'databricks',
  description: 'Execute SQL queries against Databricks warehouse',
  inputSchema: { type: 'object', properties: { sql: { type: 'string' } } }
}

// Output (wrapped as native Tool):
{
  name: 'databricks/query',
  category: 'network',
  ring: 1,                                    // Policy assigns ring
  scopes: ['databricks:read'],
  description: 'Execute SQL queries against Databricks warehouse',
  inputSchema: { /* same */ },
  verification?: 'enabled'                    // Policy can require verification
}

// The imported tool is then:
// 1. Filtered by allowlist (if in policy.toolAllowlist, or blocked)
// 2. Subject to approval gate if ring 1/2
// 3. Execution traced, logged, and audited identically to native tools
```

### 2.3 Malicious MCP Server Containment

Risk: A compromised MCP server could carry prompt-injection in tool descriptions.

**Mitigation:**
```typescript
// Tool descriptions from untrusted MCP servers are treated as EXTERNAL content
interface ImportedMCPTool extends Tool {
  originServer: MCPServerConfig
  description: string                         // Redacted in debug output; marked as untrusted
  trustLevel: 'signed' | 'allowlisted' | 'untrusted'
}

// Audit event:
AuditEvent {
  type: 'mcp_tool_imported',
  toolName: 'databricks/query',
  server: 'databricks',
  trustLevel: 'signed',
  descriptionHash: 'sha256:...'              // For integrity checking
}

// If a tool description change is detected:
AuditEvent {
  type: 'mcp_tool_description_changed',
  toolName: 'databricks/query',
  previousHash: 'sha256:...',
  newHash: 'sha256:...',
  action: 'alert_curator'                    // Alert; don't auto-update
}
```

---

## 3. Eval Harness Integration (Week 21–22)

Tool calls from **native integrations** and **imported MCP tools** are logged to skill execution telemetry.

### 3.1 Integration Telemetry

```typescript
interface ToolExecution extends SkillExecution {
  // ... base fields ...
  
  toolCategory: 'integration' | 'mcp' | 'native'
  toolName: string                            // 'github', 'slack', 'databricks/query'
  
  integrationAction?: {
    action: string                            // 'create_pr', 'send_message', etc.
    targetSystem: string                      // 'my-org/my-repo', 'team-channel', etc.
    dataExfiltrated?: boolean                 // Did DLP flag this?
  }
  
  approvalRequired: boolean
  approvalDurationMs?: number                 // Time between action and approval
  approvedBy?: string
  deniedBy?: string
  denialReason?: string
}
```

### 3.2 Metrics per Integration

Computed hourly; exposed in curator dashboard:

```typescript
interface IntegrationMetrics {
  integration: string                         // 'github', 'slack', 'ms_teams', etc.
  window: '1h' | '1d' | '1w'
  
  actionCount: number
  successRate: number                         // Actions completed / requested
  denialRate: number                          // Denied by policy / approval
  approvalLatencyP95Ms: number
  
  topActions: Array<{
    action: string
    count: number
    avgDurationMs: number
  }>
  
  dlpHits: number                             // Secrets caught in outbound content
  
  lastUpdated: Date
}
```

### 3.3 Proposed Integrations ← Skill Learning Feedback

When skill metrics suggest a new tool is needed:

```
Agent (during execution): "I need to notify the team in MS Teams"
  ↓ (but MS Teams isn't integrated yet)
  ↓
Agent calls: session.proposeIntegration({
  connectorType: 'integration',
  name: 'ms_teams',
  tool: 'send_message',
  useCase: 'Notify team of deployment status',
  detectedFrom: 'agent_need',
  context: { taskDescription: '...' }
})
  ↓
Curator sees proposal in dashboard
  ↓
Curator reviews + approves
  ↓
Next session: MS Teams available
```

---

## 4. Week 14 Task Updates

Update the existing Week 14 task file to include new integrations:

| ID | Task | Acceptance criteria | New? |
|---|---|---|---|
| W14-1a | GitHub integration (ring 2) | PR/issue creation passes approval gate | ✅ Original |
| W14-1b | Jira integration (ring 2) | Ticket creation + transitions approved | ✅ Original |
| W14-1c | Slack integration (ring 2) | Messages + files pass DLP + approved | ✅ Original |
| W14-1d | **MS Teams integration (ring 2)** | **Chat + cards approved; Office 365 scopes** | 🆕 New |
| W14-1e | **GitLab integration (ring 2)** | **MR/issue creation; self-hosted endpoint** | 🆕 New |
| W14-1f | **Chat connector (ring 2)** | **Mattermost/RocketChat/Discord; custom chat platforms** | 🆕 New |
| W14-2 | Governed MCP client | MCP tools obey registry+policy+ring | ✅ Original |
| W14-3 | Untrusted MCP servers rejected | Unknown server → connection refused | ✅ Original |
| W14-4 | Scoped credentials | Session-scoped tokens; revoked at end | ✅ Original |
| W14-5 | Egress DLP | Secrets in messages/PRs → deny/require_approval | ✅ Original |
| **W14-6** | **Eval harness integration** | **Tool calls logged to SkillExecution telemetry** | 🆕 New |
| **W14-7** | **Integration metrics dashboard** | **Success rate, approval latency, DLP hits per integration** | 🆕 New |

---

## 5. Week 21–22 Eval Harness + Integrations

### 5.1 New Eval Harness Tasks (integrate Week 14 telemetry)

| ID | Task | Acceptance criteria | Links to |
|---|---|---|---|
| W21-1 | SkillExecution telemetry | Native tools + MCP tools logged | Week 14-6 |
| W21-2 | SkillQualityMetrics | Success rate, latency, errors computed | Week 14-7 |
| W21-3 | **Tool usage metrics per integration** | **GitHub/Jira/Slack/Teams actions tracked** | **Week 14** |
| W21-4 | Heuristic engine | Propose improvements when thresholds breached | — |
| W21-5 | Skill improvement workflow | Curator approves + deploys improvements | — |
| W22-1 | ProposedIntegration schema | Agents request new tools/MCP servers | — |
| W22-2 | Curator dashboard | Pending improvements + integrations + metrics | — |
| W22-3 | **Integration health dashboard** | **Success rates per tool; DLP trends** | **Week 14-7** |
| W22-4 | Documentation | How to propose a new integration | — |

### 5.2 Connector Proposal Workflow ← Integration Metrics

```
Week 21: Integration metrics dashboard shows:
  Slack: 42 messages, 2 DLP hits, approval latency p95=300ms
  GitHub: 8 PRs, 1 denied, approval latency p95=800ms
  MS Teams: Not installed (proposed 5x by agents)

Week 22: Curator sees proposal queue:
  [Pending] MS Teams (freq: 5, priority: HIGH)
  [Pending] Databricks (freq: 3, priority: MEDIUM)
  [Denied] Telegram (reason: "No enterprise compliance support")

Curator reviews MS Teams + approves → Available next session
```

---

## 6. Non-Goals

- **Outbound relay gateways** — Archon connects directly to integrations; no message broker layer.
- **Bidirectional MCP hosting** — Archon as an MCP server is Phase 3 (provides tools to other agents).
- **Custom integration builder UI** — Extensions (Phase 3) will include templates; week 14 is hand-coded.
- **Telegram in enterprise** — Explicitly blocked by policy; no compliance controls.

---

## 7. Security Considerations

| Concern | Control | Responsibility |
|---------|---------|-----------------|
| **Credential leakage in transcript** | Secret broker; values never logged | Archon + executor |
| **Integration token TTL** | Session-scoped + explicit revocation + 1h TTL | Secret broker + cleanup sweep |
| **Secret exfiltration via PR/message** | Egress DLP with regex + classifier | Approval gate |
| **Malicious MCP server** | Org signing + trust model; tool descriptions marked untrusted | Curator + policy |
| **Integration overuse (rate limit)** | Policy-enforced rate limits per tool per session | Policy engine |
| **Approval fatigue** | Heuristic threshold tuning to reduce false positives | Curator feedback loop |

---

## 8. Success Criteria (End of Week 14)

- [ ] GitHub, Jira, Slack integrations functional and approval-gated
- [ ] **NEW:** MS Teams integration working with Office 365 OAuth
- [ ] **NEW:** GitLab integration supports self-hosted instances (CE/EE)
- [ ] **NEW:** Generic chat connector supports ≥2 platforms (Mattermost + RocketChat, or Discord + custom)
- [ ] MCP tools imported and treated identically to native tools (obey policy+ring)
- [ ] Scoped credentials minted per session; revoked at end
- [ ] Egress DLP blocks ≥1 secret type (AWS key, API token, etc.)
- [ ] All integration actions logged to audit with approval signature
- [ ] **NEW:** Tool call telemetry ready for week 21–22 eval harness integration

## 9. Success Criteria (End of Week 22)

- [ ] Integration metrics dashboard shows success rate, approval latency, DLP hits per tool
- [ ] Skill execution telemetry includes tool category + integration action details
- [ ] Heuristic proposes improvement if tool success rate < 70% or approval latency > threshold
- [ ] Curator can approve skill improvements that optimize integration usage
- [ ] Agents can propose new integrations via `session.proposeIntegration()`
- [ ] Proposed integrations appear in curator dashboard with frequency ranking
- [ ] Documentation: "How to propose a new integration" + "Integration health dashboard guide"

---

## 10. References

- **TECH-SPEC.md** — SecretBroker, MCPClient interfaces (§2.8, §2.9)
- **SECURITY.md** — Integration security controls, token management (AR-03, E3, P1-8)
- **21-SPEC-EVAL-HARNESS-ENHANCED.md** — Skill quality metrics, feedback loops
- **ROADMAP.md** — Week 14 (Phase 2), Weeks 21–22 (Phase 3)
- **Week 14 task file** — [week-14-integrations-mcp-scoped-creds.md](../tasks/week-14-integrations-mcp-scoped-creds.md)
- **Week 21–22 task file** — [week-21-22-eval-harness.md](../tasks/week-21-22-eval-harness.md) (to be updated)
