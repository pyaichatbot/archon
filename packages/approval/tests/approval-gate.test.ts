import { describe, expect, test, vi } from "vitest";
import { ApprovalGate, hashDiff, type ApprovalPrompt } from "../src/index.js";

describe("ApprovalGate", () => {
  test("records approver identity, timestamp, diff hash, and latency when approved", async () => {
    const gate = new ApprovalGate({
      approverId: "alice@example.test",
      decide: () => Promise.resolve("approve"),
      now: () => new Date("2026-07-04T10:00:00.000Z")
    });

    const diff = "--- a/README.md\n+++ b/README.md\n@@ -1 +1 @@\n-old\n+new\n";
    const result = await gate.request({
      sessionId: "sess_1",
      actionId: "act_1",
      toolName: "file_write",
      description: "Write README.md",
      diff,
      policyDecisionId: "pd_1"
    });

    expect(result).toMatchObject({
      status: "approved",
      approverId: "alice@example.test",
      decidedAt: new Date("2026-07-04T10:00:00.000Z"),
      diffHash: hashDiff(diff),
      policyDecisionId: "pd_1"
    });
    expect(result.latencyMillis).toBeGreaterThanOrEqual(0);
  });

  test("defaults timeout to 30 minutes and resolves timeout to deny", async () => {
    vi.useFakeTimers();
    try {
      const prompts: ApprovalPrompt[] = [];
      const gate = new ApprovalGate({
        approverId: "alice@example.test",
        decide: (prompt) =>
          new Promise((resolve) => {
            prompts.push(prompt);
            setTimeout(() => {
              resolve("approve");
            }, prompt.timeoutMillis + 1);
          })
      });

      const pending = gate.request({
        sessionId: "sess_1",
        actionId: "act_timeout",
        toolName: "file_write",
        description: "Write file",
        diff: "diff",
        policyDecisionId: "pd_1"
      });
      await vi.advanceTimersByTimeAsync(30 * 60 * 1000);

      await expect(pending).resolves.toMatchObject({ status: "timeout", approverId: "alice@example.test" });
      expect(prompts[0]?.timeoutMillis).toBe(30 * 60 * 1000);
    } finally {
      vi.useRealTimers();
    }
  });

  test("fails closed when the approval decision provider rejects", async () => {
    const gate = new ApprovalGate({
      approverId: "alice@example.test",
      decide: () => Promise.reject(new Error("terminal closed")),
      now: () => new Date("2026-07-04T10:00:00.000Z")
    });

    await expect(
      gate.request({
        sessionId: "sess_1",
        actionId: "act_error",
        toolName: "file_write",
        description: "Write file",
        diff: "diff",
        policyDecisionId: "pd_1"
      })
    ).resolves.toMatchObject({
      status: "rejected",
      approverId: "alice@example.test",
      diffHash: hashDiff("diff")
    });
  });
});
