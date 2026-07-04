import type { AuditAppendInput } from "@archon/core";
import { describe, expect, test } from "vitest";
import { createFileReadTool, RateLimiter, ToolRegistry, type Tool } from "../src/index.js";

const allowPolicyEngine = {
  evaluate: () => ({
    id: "pd_allow",
    decision: "allow" as const,
    matchedRuleId: "allow-test",
    reason: "test policy allows",
    severity: "info" as const,
    latencyMicros: 1
  })
};

function makeContext(sessionId: string, emitted: AuditAppendInput[]) {
  return {
    sessionId,
    userId: "user-1",
    workdir: "/tmp",
    auditEmitter: {
      emit: (event: AuditAppendInput) => {
        emitted.push(event);
        return Promise.resolve();
      }
    }
  };
}

const noopTool: Tool = {
  name: "noop",
  description: "test tool",
  category: "read",
  defaultRing: 3,
  execute: () => Promise.resolve({ content: "ok" })
};

describe("RateLimiter", () => {
  test("denies once a tool exceeds calls-per-minute within a session", async () => {
    const now = 0;
    const limiter = new RateLimiter({ tools: { noop: 2 }, now: () => new Date(now) });
    const emitted: AuditAppendInput[] = [];
    const registry = new ToolRegistry([noopTool], allowPolicyEngine, undefined, limiter);
    const context = makeContext("sess_a", emitted);

    const first = await registry.execute("noop", {}, context);
    const second = await registry.execute("noop", {}, context);
    const third = await registry.execute("noop", {}, context);

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(third.ok).toBe(false);
    if (third.ok) {
      throw new Error("expected rate limit denial");
    }
    expect(third.error.message).toMatch(/rate limit/i);
    expect(emitted.filter((event) => event.eventType === "tool_call_denied")).toHaveLength(1);
    expect(emitted.at(-1)?.payload).toMatchObject({ tool: "noop" });
  });

  test("tracks limits independently per session", async () => {
    const now = 0;
    const limiter = new RateLimiter({ tools: { noop: 1 }, now: () => new Date(now) });
    const registry = new ToolRegistry([noopTool], allowPolicyEngine, undefined, limiter);

    const sessionA = await registry.execute("noop", {}, makeContext("sess_a", []));
    const sessionB = await registry.execute("noop", {}, makeContext("sess_b", []));

    expect(sessionA.ok).toBe(true);
    expect(sessionB.ok).toBe(true);
  });

  test("falls back to a category limit when no tool-specific limit is configured", async () => {
    const now = 0;
    const limiter = new RateLimiter({ categories: { read: 1 }, now: () => new Date(now) });
    const registry = new ToolRegistry([noopTool, createFileReadTool()], allowPolicyEngine, undefined, limiter);
    const context = makeContext("sess_a", []);

    const first = await registry.execute("noop", {}, context);
    const second = await registry.execute("noop", {}, context);

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(false);
  });

  test("the sliding window allows new calls once older ones age out", async () => {
    let now = 0;
    const limiter = new RateLimiter({ tools: { noop: 1 }, now: () => new Date(now) });
    const registry = new ToolRegistry([noopTool], allowPolicyEngine, undefined, limiter);
    const context = makeContext("sess_a", []);

    const first = await registry.execute("noop", {}, context);
    now += 60_001;
    const second = await registry.execute("noop", {}, context);

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
  });

  test("unconfigured tools and categories are not rate limited", async () => {
    const limiter = new RateLimiter({});
    const registry = new ToolRegistry([noopTool], allowPolicyEngine, undefined, limiter);
    const context = makeContext("sess_a", []);

    for (let i = 0; i < 5; i += 1) {
      const result = await registry.execute("noop", {}, context);
      expect(result.ok).toBe(true);
    }
  });
});
