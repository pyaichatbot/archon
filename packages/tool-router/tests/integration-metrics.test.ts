import type { AuditEvent } from "@archon/core";
import { describe, expect, test } from "vitest";
import { computeIntegrationMetrics, defaultIntegrationForTool } from "../src/integration-metrics.js";

function event(partial: Partial<AuditEvent> & Pick<AuditEvent, "eventType" | "payload">): AuditEvent {
  return {
    id: "evt",
    sessionId: "sess_1",
    seq: 0,
    actorId: "user-1",
    prevHash: "",
    hash: "",
    keyId: "",
    alg: "ed25519",
    signature: "",
    timestamp: new Date(),
    ...partial
  };
}

describe("defaultIntegrationForTool (W14-6/W14-7)", () => {
  test("maps known integration tool name prefixes to their integration", () => {
    expect(defaultIntegrationForTool("github_create_pr")).toBe("github");
    expect(defaultIntegrationForTool("jira_transition_ticket")).toBe("jira");
    expect(defaultIntegrationForTool("slack_send_message")).toBe("slack");
    expect(defaultIntegrationForTool("ms_teams_send_message")).toBe("ms_teams");
    expect(defaultIntegrationForTool("gitlab_create_mr")).toBe("gitlab");
    expect(defaultIntegrationForTool("chat_mattermost_send_message")).toBe("chat_mattermost");
  });

  test("maps qualified MCP tool names (server/tool) to an mcp:<server> integration", () => {
    expect(defaultIntegrationForTool("databricks/query")).toBe("mcp:databricks");
  });

  test("returns undefined for tools that are not integrations", () => {
    expect(defaultIntegrationForTool("bash")).toBeUndefined();
    expect(defaultIntegrationForTool("file_read")).toBeUndefined();
  });
});

describe("computeIntegrationMetrics (W14-7: per-tool health)", () => {
  test("computes action count, success rate, and denial rate per integration", () => {
    const events: AuditEvent[] = [
      event({ eventType: "tool_call_completed", payload: { tool: "github_create_pr", ok: true } }),
      event({ eventType: "tool_call_completed", payload: { tool: "github_create_pr", ok: true } }),
      event({ eventType: "tool_call_denied", payload: { tool: "github_create_pr", code: "POLICY_DENIED" } }),
      event({ eventType: "tool_call_completed", payload: { tool: "slack_send_message", ok: true } })
    ];

    const metrics = computeIntegrationMetrics(events, { integrationForTool: defaultIntegrationForTool });
    const github = metrics.find((m) => m.integration === "github");
    if (!github) {
      throw new Error("expected github metrics");
    }

    expect(github.actionCount).toBe(3);
    expect(github.successCount).toBe(2);
    expect(github.deniedCount).toBe(1);
    expect(github.successRate).toBeCloseTo(2 / 3);
    expect(github.denialRate).toBeCloseTo(1 / 3);
  });

  test("counts DLP hits separately from generic policy denials", () => {
    const events: AuditEvent[] = [
      event({ eventType: "tool_call_denied", payload: { tool: "slack_send_message", code: "DLP_BLOCKED" } }),
      event({ eventType: "tool_call_denied", payload: { tool: "slack_send_message", code: "POLICY_DENIED" } }),
      event({ eventType: "tool_call_completed", payload: { tool: "slack_send_message", ok: true } })
    ];

    const [metrics] = computeIntegrationMetrics(events, { integrationForTool: defaultIntegrationForTool });
    expect(metrics?.dlpHits).toBe(1);
    expect(metrics?.deniedCount).toBe(2);
  });

  test("computes p95 approval latency from approval decision events", () => {
    const latencies = [10, 20, 30, 40, 100];
    const events: AuditEvent[] = latencies.map((latencyMillis) =>
      event({ eventType: "approval_granted", payload: { tool: "github_create_pr", latencyMillis } })
    );

    const [metrics] = computeIntegrationMetrics(events, { integrationForTool: defaultIntegrationForTool });
    expect(metrics?.approvalLatencyP95Ms).toBe(100);
  });

  test("ranks topActions by frequency, descending", () => {
    const events: AuditEvent[] = [
      event({ eventType: "tool_call_completed", payload: { tool: "slack_send_message", ok: true } }),
      event({ eventType: "tool_call_completed", payload: { tool: "slack_send_message", ok: true } }),
      event({ eventType: "tool_call_completed", payload: { tool: "slack_add_reaction", ok: true } })
    ];

    const [metrics] = computeIntegrationMetrics(events, { integrationForTool: defaultIntegrationForTool });
    expect(metrics?.topActions[0]).toEqual({ action: "slack_send_message", count: 2 });
    expect(metrics?.topActions[1]).toEqual({ action: "slack_add_reaction", count: 1 });
  });

  test("excludes non-integration tools (e.g. bash, file_read) from the results", () => {
    const events: AuditEvent[] = [
      event({ eventType: "tool_call_completed", payload: { tool: "bash", ok: true } }),
      event({ eventType: "tool_call_completed", payload: { tool: "github_create_pr", ok: true } })
    ];

    const metrics = computeIntegrationMetrics(events, { integrationForTool: defaultIntegrationForTool });
    expect(metrics.map((m) => m.integration)).toEqual(["github"]);
  });
});
