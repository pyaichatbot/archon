import { describe, expect, it } from "vitest";
import { InMemoryApprovalRequestStore, QueuedApprovalGate, createApprovalNotificationPayload, createWebhookNotificationSink } from "../src/index.js";

describe("approval notification hooks (W15-3)", () => {
  it("builds signed Slack/Teams-safe deep-link payloads without leaking webhook secrets", () => {
    const payload = createApprovalNotificationPayload(
      {
        actionId: "act_notify",
        sessionId: "sess_notify",
        toolName: "file_write",
        description: "Write file",
        diff: "diff",
        diffHash: "a".repeat(64),
        policyDecisionId: "pd_notify",
        requestedAt: new Date("2026-07-05T00:00:00.000Z")
      },
      {
        baseUrl: "https://archon.example.com",
        signingSecret: "webhook-secret",
        channel: "slack"
      }
    );

    expect(payload.reviewUrl).toBe("https://archon.example.com/approvals/act_notify");
    expect(payload.text).toContain("file_write");
    expect(payload.text).toContain("aaaaaaaa");
    expect(payload.text).not.toContain("webhook-secret");
    expect(payload.signature).toMatch(/^[a-f0-9]{64}$/u);
    expect(payload.channel).toBe("slack");
  });

  it("invokes notification hooks when an approval request is queued", () => {
    const delivered: string[] = [];
    const gate = new QueuedApprovalGate(30_000, new InMemoryApprovalRequestStore(), [(approval) => delivered.push(approval.actionId)]);

    void gate.request({
      actionId: "act_hook",
      sessionId: "sess_hook",
      toolName: "file_write",
      description: "Write file",
      diff: "diff",
      policyDecisionId: "pd_hook"
    });

    expect(delivered).toEqual(["act_hook"]);
  });

  it("posts signed webhook notifications through the configured sink", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl: typeof fetch = async (url, init) => {
      await Promise.resolve();
      const renderedUrl = typeof url === "string" ? url : url instanceof URL ? url.toString() : url.url;
      calls.push({ url: renderedUrl, init: init ?? {} });
      return new Response(null, { status: 202 });
    };
    const sink = createWebhookNotificationSink({
      baseUrl: "https://archon.example.com",
      signingSecret: "webhook-secret",
      channel: "teams",
      webhookUrl: "https://hooks.example.com/teams",
      fetchImpl
    });

    await sink({
      actionId: "act_webhook",
      sessionId: "sess_webhook",
      toolName: "file_write",
      description: "Write file",
      diff: "diff",
      diffHash: "b".repeat(64),
      policyDecisionId: "pd_webhook",
      requestedAt: new Date("2026-07-05T00:00:00.000Z")
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://hooks.example.com/teams");
    expect(calls[0]?.init.headers).toMatchObject({ "content-type": "application/json" });
    const body = calls[0]?.init.body;
    expect(typeof body === "string" ? body : "").toContain("act_webhook");
  });
});
