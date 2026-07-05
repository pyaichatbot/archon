import { describe, expect, test } from "vitest";
import { InMemoryAgentSessionRuntime } from "../src/index.js";

const config = {
  agentId: "coding-v1",
  userId: "user-1",
  workdir: "/tmp/workspace",
  model: {
    gateway: "litellm" as const,
    provider: "anthropic" as const,
    model: "claude-test",
    maxTokens: 1024,
    temperature: 0,
    contextBudgetFraction: 0.6
  },
  tools: { allowed: ["file_write"] },
  approvals: { mode: "manual" as const }
};

describe("kill switch", () => {
  test("terminates an active session immediately and records compensation results", async () => {
    const runtime = new InMemoryAgentSessionRuntime();
    const session = await runtime.start(config);
    await runtime.activate(session.id);

    const killed = await runtime.kill(session.id, {
      actorId: "curator-1",
      reason: "runaway loop",
      compensate: () => Promise.resolve([{ action: "rollback-write", status: "completed", detail: "restored checkpoint" }])
    });

    expect(killed.status).toBe("terminated");
    expect(killed.metadata).toMatchObject({
      terminationReason: "kill_switch",
      killedBy: "curator-1",
      killReason: "runaway loop",
      compensation: [{ action: "rollback-write", status: "completed" }]
    });
  });

  test("marks the session terminated even when compensation fails", async () => {
    const runtime = new InMemoryAgentSessionRuntime();
    const session = await runtime.start(config);
    await runtime.activate(session.id);

    await expect(
      runtime.kill(session.id, {
        actorId: "curator-1",
        reason: "stop now",
        compensate: () => Promise.reject(new Error("rollback failed"))
      })
    ).resolves.toMatchObject({
      status: "terminated",
      metadata: {
        terminationReason: "kill_switch",
        compensation: [{ action: "compensation", status: "failed", detail: "rollback failed" }]
      }
    });
  });
});
