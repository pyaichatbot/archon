import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AuditAppendInput } from "@archon/core";
import { describe, expect, test } from "vitest";
import { createFileReadTool, ToolRegistry } from "../src/index.js";

const allowPolicyEngine = {
  evaluate: () => ({
    id: "pd_allow",
    decision: "allow" as const,
    matchedRuleId: "allow-test",
    reason: "test policy allows",
    severity: "info" as const,
    latencyMicros: 50
  })
};

describe("dual user/agent identity in audit records (W13-5)", () => {
  test("tool_call_completed records both the human actorId and the agent's distinct agentId", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-agent-identity-"));
    await writeFile(join(workdir, "file.txt"), "hi", "utf8");
    const emitted: AuditAppendInput[] = [];
    const registry = new ToolRegistry([createFileReadTool()], allowPolicyEngine);

    const result = await registry.execute(
      "file_read",
      { path: "file.txt" },
      {
        sessionId: "sess_agent",
        userId: "user-1",
        agentId: "agent-coding-v1",
        workdir,
        auditEmitter: {
          emit: (event) => {
            emitted.push(event);
            return Promise.resolve();
          }
        }
      }
    );

    expect(result.ok).toBe(true);
    const completed = emitted.find((event) => event.eventType === "tool_call_completed");
    expect(completed?.actorId).toBe("user-1");
    expect(completed?.payload.agentId).toBe("agent-coding-v1");
  });

  test("omits agentId entirely when the execution context does not carry one (back-compat)", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-agent-identity-"));
    await writeFile(join(workdir, "file.txt"), "hi", "utf8");
    const emitted: AuditAppendInput[] = [];
    const registry = new ToolRegistry([createFileReadTool()], allowPolicyEngine);

    await registry.execute(
      "file_read",
      { path: "file.txt" },
      {
        sessionId: "sess_no_agent",
        userId: "user-1",
        workdir,
        auditEmitter: {
          emit: (event) => {
            emitted.push(event);
            return Promise.resolve();
          }
        }
      }
    );

    const completed = emitted.find((event) => event.eventType === "tool_call_completed");
    expect(completed?.payload.agentId).toBeUndefined();
    expect(Object.keys(completed?.payload ?? {})).not.toContain("agentId");
  });
});
