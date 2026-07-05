import type { AuditEvent } from "@archon/core";

const KNOWN_PREFIXES = ["github_", "jira_", "ms_teams_", "gitlab_", "slack_"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function stringField(payload: Record<string, unknown>, key: string): string | undefined {
  const value = payload[key];
  return typeof value === "string" ? value : undefined;
}

/**
 * Default tool-name -> integration mapping (W14-6/W14-7). Recognizes the
 * native integration tool naming convention established in
 * integrations-{github,jira,slack,msteams,gitlab,chat}.ts (`<integration>_<action>`,
 * or `chat_<platform>_<action>` for the generic connector), plus MCP's
 * `<server>/<tool>` qualified name convention, grouping every tool imported
 * from one server under a single `mcp:<server>` bucket. Native, non-integration
 * tools (bash, file_read, git_status, ...) map to `undefined` and are excluded.
 */
export function defaultIntegrationForTool(toolName: string): string | undefined {
  const slashIndex = toolName.indexOf("/");
  if (slashIndex !== -1) {
    return `mcp:${toolName.slice(0, slashIndex)}`;
  }
  if (toolName.startsWith("chat_")) {
    const rest = toolName.slice("chat_".length);
    const platformEnd = rest.indexOf("_");
    return platformEnd === -1 ? `chat_${rest}` : `chat_${rest.slice(0, platformEnd)}`;
  }
  const prefix = KNOWN_PREFIXES.find((candidate) => toolName.startsWith(candidate));
  return prefix?.slice(0, -1);
}

export interface IntegrationMetrics {
  integration: string;
  actionCount: number;
  successCount: number;
  deniedCount: number;
  successRate: number;
  denialRate: number;
  approvalLatencyP95Ms: number;
  dlpHits: number;
  topActions: { action: string; count: number }[];
}

export interface ComputeIntegrationMetricsOptions {
  integrationForTool(toolName: string): string | undefined;
}

interface Accumulator {
  actionCount: number;
  successCount: number;
  deniedCount: number;
  dlpHits: number;
  approvalLatencies: number[];
  actionCounts: Map<string, number>;
}

function newAccumulator(): Accumulator {
  return { actionCount: 0, successCount: 0, deniedCount: 0, dlpHits: 0, approvalLatencies: [], actionCounts: new Map() };
}

function percentile(sortedAscending: number[], fraction: number): number {
  if (sortedAscending.length === 0) {
    return 0;
  }
  const index = Math.min(sortedAscending.length - 1, Math.ceil(fraction * sortedAscending.length) - 1);
  return sortedAscending[Math.max(0, index)] ?? 0;
}

/**
 * Aggregates the existing append-only audit trail into per-integration
 * health metrics (W14-7): success/denial rate, p95 approval latency, DLP
 * hit count, and a top-actions ranking. Deliberately built as a pure
 * function over already-fetched `AuditEvent[]` (rather than a new telemetry
 * schema) so it works with the audit trail native/MCP tools already emit
 * through `ToolRegistry.execute()` — no new persistence is required to make
 * per-tool health queryable today. A dedicated `SkillExecution` telemetry
 * schema and curator-facing dashboard UI remain Week 21-22 eval-harness
 * scope (07-SPEC-INTEGRATIONS-ENTERPRISE.md §3), and are not implemented here.
 */
export function computeIntegrationMetrics(events: readonly AuditEvent[], options: ComputeIntegrationMetricsOptions): IntegrationMetrics[] {
  const byIntegration = new Map<string, Accumulator>();

  for (const event of events) {
    if (!isRecord(event.payload)) {
      continue;
    }
    const toolName = stringField(event.payload, "tool");
    if (!toolName) {
      continue;
    }
    const integration = options.integrationForTool(toolName);
    if (!integration) {
      continue;
    }
    const accumulator = byIntegration.get(integration) ?? newAccumulator();
    byIntegration.set(integration, accumulator);

    switch (event.eventType) {
      case "tool_call_completed": {
        accumulator.actionCount += 1;
        accumulator.successCount += 1;
        accumulator.actionCounts.set(toolName, (accumulator.actionCounts.get(toolName) ?? 0) + 1);
        break;
      }
      case "tool_call_denied": {
        accumulator.actionCount += 1;
        accumulator.deniedCount += 1;
        if (stringField(event.payload, "code") === "DLP_BLOCKED") {
          accumulator.dlpHits += 1;
        }
        break;
      }
      case "approval_granted":
      case "approval_rejected":
      case "approval_timeout": {
        const latency = event.payload.latencyMillis;
        if (typeof latency === "number") {
          accumulator.approvalLatencies.push(latency);
        }
        break;
      }
      default:
        break;
    }
  }

  const results: IntegrationMetrics[] = [];
  for (const [integration, accumulator] of byIntegration.entries()) {
    const sortedLatencies = [...accumulator.approvalLatencies].sort((a, b) => a - b);
    const topActions = [...accumulator.actionCounts.entries()]
      .map(([action, count]) => ({ action, count }))
      .sort((a, b) => b.count - a.count);
    results.push({
      integration,
      actionCount: accumulator.actionCount,
      successCount: accumulator.successCount,
      deniedCount: accumulator.deniedCount,
      successRate: accumulator.actionCount === 0 ? 0 : accumulator.successCount / accumulator.actionCount,
      denialRate: accumulator.actionCount === 0 ? 0 : accumulator.deniedCount / accumulator.actionCount,
      approvalLatencyP95Ms: percentile(sortedLatencies, 0.95),
      dlpHits: accumulator.dlpHits,
      topActions
    });
  }
  return results;
}
