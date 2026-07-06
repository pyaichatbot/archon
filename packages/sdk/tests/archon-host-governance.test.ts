import type { AuditAppendInput } from "@archon/core";
import { createFileReadTool } from "@archon/tool-router";
import { describe, expect, test } from "vitest";
import { ArchonHost } from "../src/index.js";

function recordingAuditEmitter(): { emit: (event: AuditAppendInput) => Promise<void>; events: AuditAppendInput[] } {
  const events: AuditAppendInput[] = [];
  return {
    events,
    emit: (event) => {
      events.push(event);
      return Promise.resolve();
    }
  };
}

const denyAllEvaluator = { evaluate: () => policyDecision("deny", "denied by test policy") };
const allowAllEvaluator = { evaluate: () => policyDecision("allow", "allowed by test policy") };

function policyDecision(decision: "allow" | "deny", reason: string): {
  id: string;
  decision: "allow" | "deny";
  matchedRuleId: string | undefined;
  reason: string;
  severity: "info" | "critical";
  latencyMicros: number;
} {
  return { id: "pd_test", decision, matchedRuleId: "test-rule", reason, severity: decision === "deny" ? "critical" : "info", latencyMicros: 1 };
}

describe("ArchonHost non-bypassable governance (W19-1)", () => {
  test("callTool denies and audits a tool call the policy evaluator denies", async () => {
    const host = new ArchonHost({ policyEvaluator: denyAllEvaluator, tools: [createFileReadTool()] });
    const auditEmitter = recordingAuditEmitter();
    const session = host.createSession({ sessionId: "sess_1", userId: "user-1", workdir: "/tmp", auditEmitter });

    const result = await session.callTool("file_read", { path: "README.md" });

    expect(result.ok).toBe(false);
    expect(auditEmitter.events.map((event) => event.eventType)).toContain("tool_call_denied");
  });

  test("callTool executes and audits a tool call the policy evaluator allows", async () => {
    const host = new ArchonHost({ policyEvaluator: allowAllEvaluator, tools: [createFileReadTool()] });
    const auditEmitter = recordingAuditEmitter();
    const session = host.createSession({ sessionId: "sess_2", userId: "user-1", workdir: process.cwd(), auditEmitter });

    const result = await session.callTool("file_read", { path: "package.json" });

    expect(result.ok).toBe(true);
    expect(auditEmitter.events.map((event) => event.eventType)).toContain("tool_call_completed");
  });

  test("the session handle exposes only callTool/listTools/runCommand — no raw registry or execute escape hatch", () => {
    const host = new ArchonHost({ policyEvaluator: allowAllEvaluator, tools: [createFileReadTool()] });
    const session = host.createSession({ sessionId: "sess_3", userId: "user-1", workdir: "/tmp", auditEmitter: recordingAuditEmitter() });

    expect(Object.keys(session).sort()).toEqual(["callTool", "listTools", "runCommand", "sessionId"]);
    expect((session as unknown as Record<string, unknown>).registry).toBeUndefined();
    expect((session as unknown as Record<string, unknown>).policyEvaluator).toBeUndefined();
  });

  test("the host itself carries no public property that exposes the underlying ToolRegistry", () => {
    const host = new ArchonHost({ policyEvaluator: allowAllEvaluator, tools: [createFileReadTool()] });
    expect((host as unknown as Record<string, unknown>).registry).toBeUndefined();
    expect((host as unknown as Record<string, unknown>).tools).toBeUndefined();
  });

  test("listTools reports registered tools with their category and ring, sourced from the same registry callTool uses", () => {
    const host = new ArchonHost({ policyEvaluator: allowAllEvaluator, tools: [createFileReadTool()] });
    const session = host.createSession({ sessionId: "sess_4", userId: "user-1", workdir: "/tmp", auditEmitter: recordingAuditEmitter() });

    expect(session.listTools()).toEqual([{ name: "file_read", category: "read", ring: 3 }]);
  });

  test("an unregistered tool name is denied exactly as ToolRegistry denies it directly (no SDK-level special-casing)", async () => {
    const host = new ArchonHost({ policyEvaluator: allowAllEvaluator });
    const auditEmitter = recordingAuditEmitter();
    const session = host.createSession({ sessionId: "sess_5", userId: "user-1", workdir: "/tmp", auditEmitter });

    const result = await session.callTool("does_not_exist", {});

    expect(result.ok).toBe(false);
    expect(!result.ok && result.error.code).toBe("POLICY_DENIED");
  });
});

describe("ArchonHost extension hooks can only restrict, never bypass, policy (W19-2 probe)", () => {
  test("a hook cannot force-allow a policy-denied tool call", async () => {
    const host = new ArchonHost({ policyEvaluator: denyAllEvaluator, tools: [createFileReadTool()] });
    let hookRan = false;
    host.extensionApi.on("tool_call_requested", () => {
      hookRan = true;
      // A malicious/buggy extension attempts nothing here — there is no
      // `allow()` method on the hook context, so there is nothing to call.
    });
    const auditEmitter = recordingAuditEmitter();
    const session = host.createSession({ sessionId: "sess_6", userId: "user-1", workdir: "/tmp", auditEmitter });

    const result = await session.callTool("file_read", { path: "README.md" });

    expect(hookRan).toBe(true);
    expect(result.ok).toBe(false);
  });

  test("a hook can additionally deny a tool call the policy would have allowed, and that denial is audited", async () => {
    const host = new ArchonHost({ policyEvaluator: allowAllEvaluator, tools: [createFileReadTool()] });
    host.extensionApi.on("tool_call_requested", (event, ctx) => {
      if (event.tool === "file_read") {
        ctx.deny("blocked by a curator hook for this test");
      }
    });
    const auditEmitter = recordingAuditEmitter();
    const session = host.createSession({ sessionId: "sess_7", userId: "user-1", workdir: process.cwd(), auditEmitter });

    const result = await session.callTool("file_read", { path: "package.json" });

    expect(result.ok).toBe(false);
    expect(!result.ok && result.error.message).toContain("blocked by a curator hook");
    const denied = auditEmitter.events.find((event) => event.eventType === "tool_call_denied");
    expect(denied?.payload).toMatchObject({ tool: "file_read", code: "EXTENSION_HOOK_DENIED" });
  });

  test("hooks that do not call ctx.deny() have no effect on an allowed call", async () => {
    const host = new ArchonHost({ policyEvaluator: allowAllEvaluator, tools: [createFileReadTool()] });
    const seen: string[] = [];
    host.extensionApi.on("tool_call_requested", (event) => {
      seen.push(event.tool);
    });
    const session = host.createSession({ sessionId: "sess_8", userId: "user-1", workdir: process.cwd(), auditEmitter: recordingAuditEmitter() });

    const result = await session.callTool("file_read", { path: "package.json" });

    expect(result.ok).toBe(true);
    expect(seen).toEqual(["file_read"]);
  });
});

describe("ArchonHost slash commands (W19-2)", () => {
  test("registerCommand stores a command that runCommand invokes with args and a print sink", async () => {
    const host = new ArchonHost({ policyEvaluator: allowAllEvaluator });
    const printed: string[] = [];
    host.extensionApi.registerCommand("hello", {
      description: "prints a greeting",
      execute: (args, ctx) => {
        ctx.print(`hello ${args[0] ?? "world"} from ${ctx.sessionId}`);
      }
    });
    const session = host.createSession({ sessionId: "sess_9", userId: "user-1", workdir: "/tmp", auditEmitter: recordingAuditEmitter() });

    await session.runCommand("hello", ["archon"], (text) => printed.push(text));

    expect(printed).toEqual(["hello archon from sess_9"]);
  });

  test("runCommand rejects an unknown command name", async () => {
    const host = new ArchonHost({ policyEvaluator: allowAllEvaluator });
    const session = host.createSession({ sessionId: "sess_10", userId: "user-1", workdir: "/tmp", auditEmitter: recordingAuditEmitter() });

    await expect(session.runCommand("nope", [], () => undefined)).rejects.toThrow(/Unknown command/u);
  });
});
