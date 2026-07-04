import { describe, expect, test } from "vitest";
import {
  InMemoryAgentSessionRuntime,
  InvalidSessionTransitionError,
  type SessionStatus,
  SessionNotFoundError
} from "../src/index.js";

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
  tools: { allowed: ["file_read"] },
  approvals: { mode: "manual" as const }
};

describe("InMemoryAgentSessionRuntime", () => {
  async function sessionIn(status: SessionStatus): Promise<{ runtime: InMemoryAgentSessionRuntime; id: string }> {
    const runtime = new InMemoryAgentSessionRuntime();
    const session = await runtime.start(config);
    if (status === "active") {
      await runtime.activate(session.id);
    }
    if (status === "paused") {
      await runtime.activate(session.id);
      await runtime.pause(session.id);
    }
    if (status === "terminated") {
      await runtime.activate(session.id);
      await runtime.terminate(session.id, "test");
    }
    if (status === "archived") {
      await runtime.activate(session.id);
      await runtime.terminate(session.id, "test");
      await runtime.archive(session.id);
    }
    return { runtime, id: session.id };
  }

  test("drives legal lifecycle transitions", async () => {
    const runtime = new InMemoryAgentSessionRuntime();
    const created = await runtime.start(config);

    expect(created.status).toBe("created");

    const active = await runtime.activate(created.id);
    expect(active.status).toBe("active");

    await runtime.pause(created.id);
    expect((await runtime.getSession(created.id)).status).toBe("paused");

    const resumed = await runtime.resume(created.id);
    expect(resumed.status).toBe("active");

    await runtime.terminate(created.id, "done");
    expect((await runtime.getSession(created.id)).status).toBe("terminated");

    const archived = await runtime.archive(created.id);
    expect(archived.status).toBe("archived");
  });

  test("throws typed errors for illegal transitions", async () => {
    const runtime = new InMemoryAgentSessionRuntime();
    const session = await runtime.start(config);

    await expect(runtime.resume(session.id)).rejects.toBeInstanceOf(InvalidSessionTransitionError);
    await expect(runtime.archive(session.id)).rejects.toMatchObject({
      from: "created",
      to: "archived"
    });
  });

  test.each([
    ["created", "pause"],
    ["created", "resume"],
    ["created", "terminate"],
    ["created", "archive"],
    ["active", "activate"],
    ["active", "resume"],
    ["active", "archive"],
    ["paused", "activate"],
    ["paused", "pause"],
    ["paused", "archive"],
    ["terminated", "activate"],
    ["terminated", "pause"],
    ["terminated", "resume"],
    ["terminated", "terminate"],
    ["archived", "activate"],
    ["archived", "pause"],
    ["archived", "resume"],
    ["archived", "terminate"],
    ["archived", "archive"]
  ] as const)("rejects illegal %s -> %s transition", async (status, operation) => {
    const { runtime, id } = await sessionIn(status);

    const action = {
      activate: () => runtime.activate(id),
      pause: async () => {
        await runtime.pause(id);
      },
      resume: () => runtime.resume(id),
      terminate: async () => {
        await runtime.terminate(id, "illegal");
      },
      archive: () => runtime.archive(id)
    }[operation];

    await expect(action()).rejects.toBeInstanceOf(InvalidSessionTransitionError);
  });

  test("returns immutable session snapshots", async () => {
    const runtime = new InMemoryAgentSessionRuntime();
    const session = await runtime.start(config);

    session.metadata.allowedTools = ["file_write"];

    await expect(runtime.getSession(session.id)).resolves.toMatchObject({
      metadata: { allowedTools: ["file_read"] }
    });
  });

  test("throws typed errors for unknown sessions", async () => {
    const runtime = new InMemoryAgentSessionRuntime();

    await expect(runtime.getSession("sess_missing")).rejects.toBeInstanceOf(SessionNotFoundError);
  });
});
