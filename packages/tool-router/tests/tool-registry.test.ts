import { mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { hashDiff, type ApprovalGatePort, type ApprovalPrompt, type ApprovalResult } from "@archon/approval";
import type { AuditAppendInput } from "@archon/core";
import {
  createFileEditTool,
  createFileReadTool,
  createFileWriteTool,
  PolicyDeniedError,
  ToolRegistry,
  type Tool
} from "../src/index.js";

const emittedEvents: AuditAppendInput[] = [];

const context = {
  sessionId: "sess_1",
  userId: "user-1",
  workdir: "/tmp",
  auditEmitter: {
    emit: (event: AuditAppendInput) => {
      emittedEvents.push(event);
      return Promise.resolve();
    }
  }
};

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

const approvalPolicyEngine = {
  evaluate: () => ({
    id: "pd_approval",
    decision: "require_approval" as const,
    matchedRuleId: "gate-writes",
    reason: "writes require approval",
    severity: "medium" as const,
    latencyMicros: 50
  })
};

describe("ToolRegistry", () => {
  test("denies unknown tools with a PolicyDenied-shaped error", async () => {
    const registry = new ToolRegistry([], allowPolicyEngine);

    const result = await registry.execute("unknown_tool", {}, context);

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error("unknown tool unexpectedly executed");
    }
    expect(result.error).toBeInstanceOf(PolicyDeniedError);
    expect(result.error).toMatchObject({
      code: "POLICY_DENIED",
      toolName: "unknown_tool",
      ring: 3
    });
    expect(emittedEvents.at(-1)).toMatchObject({
      eventType: "tool_call_denied",
      payload: { tool: "unknown_tool", code: "POLICY_DENIED" }
    });
  });

  test("routes file_read through the registry and reads only within workdir", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-tool-"));
    await writeFile(join(workdir, "README.md"), "hello archon", "utf8");
    const registry = new ToolRegistry([createFileReadTool()], allowPolicyEngine);

    const result = await registry.execute(
      "file_read",
      { path: "README.md" },
      { ...context, workdir }
    );

    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw result.error;
    }
    expect(result.value.content).toBe("hello archon");
    expect(result.value.metadata).toMatchObject({ path: join(workdir, "README.md") });
  });

  test("emits tool_call_completed with the tool's reported duration (W14-6 telemetry)", async () => {
    emittedEvents.length = 0;
    const workdir = await mkdtemp(join(tmpdir(), "archon-tool-"));
    await writeFile(join(workdir, "README.md"), "hello archon", "utf8");
    const registry = new ToolRegistry([createFileReadTool()], allowPolicyEngine);

    await registry.execute("file_read", { path: "README.md" }, { ...context, workdir });

    const completed = emittedEvents.find((event) => event.eventType === "tool_call_completed");
    expect(completed?.payload).toMatchObject({ tool: "file_read" });
    expect(typeof (completed?.payload as { duration?: unknown } | undefined)?.duration).toBe("number");
  });

  test("blocks file_read path traversal", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-tool-"));
    const outside = join(tmpdir(), "archon-outside.txt");
    await writeFile(outside, "secret", "utf8");
    const registry = new ToolRegistry([createFileReadTool()], allowPolicyEngine);

    const result = await registry.execute("file_read", { path: "../archon-outside.txt" }, { ...context, workdir });

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error("path traversal unexpectedly succeeded");
    }
    expect(result.error).toMatchObject({ code: "PATH_OUTSIDE_WORKDIR" });
    await expect(readFile(outside, "utf8")).resolves.toBe("secret");
  });

  test("rejects invalid file_read params without reading", async () => {
    const registry = new ToolRegistry([createFileReadTool()], allowPolicyEngine);

    const result = await registry.execute("file_read", { path: 42 }, context);

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error("invalid params unexpectedly succeeded");
    }
    expect(result.error).toMatchObject({ code: "INVALID_PARAMS" });
  });

  test("evaluates policy before dispatch and does not execute denied tools", async () => {
    emittedEvents.length = 0;
    let executed = false;
    const writeTool: Tool = {
      name: "file_write",
      description: "test write",
      category: "write",
      defaultRing: 2,
      execute: () => {
        executed = true;
        return Promise.resolve({ content: "wrote" });
      }
    };
    const registry = new ToolRegistry([writeTool], {
      evaluate: (request) => {
        expect(executed).toBe(false);
        expect(request).toMatchObject({
          toolName: "file_write",
          category: "write",
          ring: 2,
          params: { path: "out.txt" },
          workdir: "/tmp"
        });
        return {
          id: "pd_deny",
          decision: "deny" as const,
          matchedRuleId: "deny-writes",
          reason: "writes disabled",
          severity: "high" as const,
          latencyMicros: 25
        };
      }
    });

    const result = await registry.execute("file_write", { path: "out.txt" }, context);

    expect(result.ok).toBe(false);
    expect(executed).toBe(false);
    expect(emittedEvents.map((event) => event.eventType)).toEqual(["policy_decision", "tool_call_denied"]);
    expect(emittedEvents[0]?.payload).toMatchObject({
      decision: { id: "pd_deny", decision: "deny", matchedRuleId: "deny-writes" }
    });
    expect(emittedEvents[1]?.payload).toMatchObject({
      tool: "file_write",
      policyDecision: { id: "pd_deny", decision: "deny", matchedRuleId: "deny-writes" }
    });
  });

  test("attaches the policy decision to completed tool-call audit entries", async () => {
    emittedEvents.length = 0;
    const registry = new ToolRegistry([createFileReadTool()], allowPolicyEngine);
    const workdir = await mkdtemp(join(tmpdir(), "archon-tool-"));
    await writeFile(join(workdir, "README.md"), "audited", "utf8");

    const result = await registry.execute("file_read", { path: "README.md" }, { ...context, workdir });

    expect(result.ok).toBe(true);
    expect(emittedEvents.map((event) => event.eventType)).toEqual(["policy_decision", "tool_call_completed"]);
    expect(emittedEvents[1]?.payload).toMatchObject({
      tool: "file_read",
      policyDecision: { id: "pd_allow", decision: "allow", matchedRuleId: "allow-test" }
    });
  });

  test("records measured policy latency on audit decisions", async () => {
    emittedEvents.length = 0;
    const registry = new ToolRegistry([createFileReadTool()], {
      evaluate: () => ({
        id: "pd_pure",
        decision: "allow" as const,
        matchedRuleId: "allow-test",
        reason: "pure policy result",
        severity: "info" as const,
        latencyMicros: 0
      })
    });
    const workdir = await mkdtemp(join(tmpdir(), "archon-tool-"));
    await writeFile(join(workdir, "README.md"), "latency", "utf8");

    const result = await registry.execute("file_read", { path: "README.md" }, { ...context, workdir });

    expect(result.ok).toBe(true);
    const decision = emittedEvents[0]?.payload.decision;
    expect(decision).toMatchObject({ id: "pd_pure", decision: "allow" });
    expect((decision as { latencyMicros?: number }).latencyMicros).toBeGreaterThan(0);
    expect(emittedEvents[1]?.payload).toMatchObject({
      policyDecision: { id: "pd_pure", latencyMicros: (decision as { latencyMicros: number }).latencyMicros }
    });
  });

  test("defaults to deny when no policy evaluator is configured", async () => {
    emittedEvents.length = 0;
    const registry = new ToolRegistry([createFileReadTool()]);

    const result = await registry.execute("file_read", { path: "README.md" }, context);

    expect(result.ok).toBe(false);
    expect(emittedEvents.map((event) => event.eventType)).toEqual(["policy_decision", "tool_call_denied"]);
    expect(emittedEvents[0]?.payload).toMatchObject({
      decision: { decision: "deny", reason: "No policy evaluator configured; default deny." }
    });
  });

  test("gates file_write per action, shows exact diff, and applies only the approved diff hash", async () => {
    emittedEvents.length = 0;
    const workdir = await mkdtemp(join(tmpdir(), "archon-tool-"));
    const prompts: ApprovalPrompt[] = [];
    const gate: ApprovalGatePort = {
      request: (prompt) => {
        prompts.push(prompt);
        const result: ApprovalResult = {
          status: "approved",
          actionId: prompt.actionId,
          approverId: "alice@example.test",
          decidedAt: new Date("2026-07-04T10:00:00.000Z"),
          diffHash: hashDiff(prompt.diff),
          policyDecisionId: prompt.policyDecisionId,
          latencyMillis: 12
        };
        return Promise.resolve(result);
      }
    };
    const registry = new ToolRegistry([createFileWriteTool()], approvalPolicyEngine, gate);

    const first = await registry.execute("file_write", { path: "README.md", content: "first\n" }, { ...context, workdir });
    const second = await registry.execute("file_write", { path: "README.md", content: "second\n" }, { ...context, workdir });

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(prompts).toHaveLength(2);
    expect(prompts[0]?.diff).toContain("+first");
    expect(prompts[1]?.diff).toContain("-first");
    expect(prompts[1]?.diff).toContain("+second");
    expect(await readFile(join(workdir, "README.md"), "utf8")).toBe("second\n");
    expect(emittedEvents.map((event) => event.eventType)).toEqual([
      "policy_decision",
      "approval_requested",
      "approval_granted",
      "tool_call_completed",
      "policy_decision",
      "approval_requested",
      "approval_granted",
      "tool_call_completed"
    ]);
    expect(emittedEvents[2]?.payload).toMatchObject({
      approverId: "alice@example.test",
      actionId: prompts[0]?.actionId,
      diffHash: hashDiff(prompts[0]?.diff ?? ""),
      policyDecisionId: "pd_approval"
    });
    expect(emittedEvents[3]?.payload).toMatchObject({
      appliedDiffHash: hashDiff(prompts[0]?.diff ?? ""),
      shownDiffHash: hashDiff(prompts[0]?.diff ?? "")
    });
  });

  test("does not execute rejected approvals and returns structured re-plan feedback", async () => {
    emittedEvents.length = 0;
    const workdir = await mkdtemp(join(tmpdir(), "archon-tool-"));
    const gate: ApprovalGatePort = {
      request: (prompt) =>
        Promise.resolve({
          status: "rejected",
          actionId: prompt.actionId,
          approverId: "alice@example.test",
          decidedAt: new Date("2026-07-04T10:00:00.000Z"),
          diffHash: hashDiff(prompt.diff),
          policyDecisionId: prompt.policyDecisionId,
          latencyMillis: 5
        })
    };
    const registry = new ToolRegistry([createFileWriteTool()], approvalPolicyEngine, gate);

    const result = await registry.execute("file_write", { path: "README.md", content: "blocked\n" }, { ...context, workdir });

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error("rejected write unexpectedly succeeded");
    }
    expect(result.error).toMatchObject({ code: "APPROVAL_REJECTED" });
    expect(result.error.message).toContain("re-plan");
    await expect(readFile(join(workdir, "README.md"), "utf8")).rejects.toThrow();
    expect(emittedEvents.map((event) => event.eventType)).toEqual([
      "policy_decision",
      "approval_requested",
      "approval_rejected",
      "tool_call_denied"
    ]);
  });

  test("fails closed when the approval result diff hash does not match the shown diff", async () => {
    emittedEvents.length = 0;
    const workdir = await mkdtemp(join(tmpdir(), "archon-tool-"));
    const gate: ApprovalGatePort = {
      request: (prompt) =>
        Promise.resolve({
          status: "approved",
          actionId: prompt.actionId,
          approverId: "alice@example.test",
          decidedAt: new Date("2026-07-04T10:00:00.000Z"),
          diffHash: hashDiff("different diff"),
          policyDecisionId: prompt.policyDecisionId,
          latencyMillis: 2
        })
    };
    const registry = new ToolRegistry([createFileWriteTool()], approvalPolicyEngine, gate);

    const result = await registry.execute("file_write", { path: "README.md", content: "blocked\n" }, { ...context, workdir });

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error("mismatched approval unexpectedly succeeded");
    }
    expect(result.error).toMatchObject({ code: "APPROVAL_DIFF_MISMATCH" });
    await expect(readFile(join(workdir, "README.md"), "utf8")).rejects.toThrow();
    expect(emittedEvents.map((event) => event.eventType)).toEqual([
      "policy_decision",
      "approval_requested",
      "approval_granted",
      "tool_call_denied"
    ]);
  });

  test("fails closed when policy requires approval for a non-approvable tool", async () => {
    emittedEvents.length = 0;
    const workdir = await mkdtemp(join(tmpdir(), "archon-tool-"));
    await writeFile(join(workdir, "README.md"), "readable\n", "utf8");
    const registry = new ToolRegistry([createFileReadTool()], approvalPolicyEngine);

    const result = await registry.execute("file_read", { path: "README.md" }, { ...context, workdir });

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error("non-approvable tool unexpectedly executed");
    }
    expect(result.error).toMatchObject({ code: "POLICY_DENIED" });
    expect(emittedEvents.map((event) => event.eventType)).toEqual(["policy_decision", "tool_call_denied"]);
  });

  test("denies file_write outside the workspace before tool execution", async () => {
    emittedEvents.length = 0;
    const workdir = await mkdtemp(join(tmpdir(), "archon-tool-"));
    const registry = new ToolRegistry([createFileWriteTool()], allowPolicyEngine);

    const result = await registry.execute(
      "file_write",
      { path: "../outside.txt", content: "secret\n" },
      { ...context, workdir }
    );

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error("outside write unexpectedly succeeded");
    }
    expect(result.error).toMatchObject({ code: "POLICY_DENIED" });
    expect(emittedEvents.map((event) => event.eventType)).toEqual(["policy_decision", "tool_call_denied"]);
    expect(emittedEvents[0]?.payload).toMatchObject({
      decision: { decision: "deny", matchedRuleId: "workspace-scope" }
    });
  });

  test("file_edit re-gates when the file drifts after approval and applies only the new approved diff", async () => {
    emittedEvents.length = 0;
    const workdir = await mkdtemp(join(tmpdir(), "archon-tool-"));
    await writeFile(join(workdir, "README.md"), "one\n", "utf8");
    let approvals = 0;
    const gate: ApprovalGatePort = {
      request: async (prompt) => {
        approvals += 1;
        if (approvals === 1) {
          await writeFile(join(workdir, "README.md"), "one\ntwo\n", "utf8");
        }
        return {
          status: "approved",
          actionId: prompt.actionId,
          approverId: "alice@example.test",
          decidedAt: new Date("2026-07-04T10:00:00.000Z"),
          diffHash: hashDiff(prompt.diff),
          policyDecisionId: prompt.policyDecisionId,
          latencyMillis: 3
        };
      }
    };
    const registry = new ToolRegistry([createFileEditTool()], approvalPolicyEngine, gate);

    const result = await registry.execute(
      "file_edit",
      { path: "README.md", search: "one\n", replace: "ONE\n" },
      { ...context, workdir }
    );

    expect(result.ok).toBe(true);
    expect(approvals).toBe(2);
    expect(await readFile(join(workdir, "README.md"), "utf8")).toBe("ONE\ntwo\n");
  });

  test("ring-2 file_write and file_edit still require approval when policy allows", async () => {
    emittedEvents.length = 0;
    const workdir = await mkdtemp(join(tmpdir(), "archon-tool-"));
    const gate: ApprovalGatePort = {
      request: (prompt) =>
        Promise.resolve({
          status: "approved",
          actionId: prompt.actionId,
          approverId: "alice@example.test",
          decidedAt: new Date("2026-07-04T10:00:00.000Z"),
          diffHash: hashDiff(prompt.diff),
          policyDecisionId: prompt.policyDecisionId,
          latencyMillis: 1
        })
    };
    const registry = new ToolRegistry([createFileWriteTool(), createFileEditTool()], allowPolicyEngine, gate);

    const write = await registry.execute("file_write", { path: "nested/README.md", content: "hello\n" }, { ...context, workdir });
    const edit = await registry.execute(
      "file_edit",
      { path: "nested/README.md", search: "hello", replace: "hi" },
      { ...context, workdir }
    );

    expect(write.ok).toBe(true);
    expect(edit.ok).toBe(true);
    expect(await readFile(join(workdir, "nested/README.md"), "utf8")).toBe("hi\n");
    expect(emittedEvents.map((event) => event.eventType)).toEqual([
      "policy_decision",
      "approval_requested",
      "approval_granted",
      "tool_call_completed",
      "policy_decision",
      "approval_requested",
      "approval_granted",
      "tool_call_completed"
    ]);
  });

  test("returns structured file_write and file_edit validation errors", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-tool-"));
    await writeFile(join(workdir, "README.md"), "hello\n", "utf8");
    const registry = new ToolRegistry([createFileWriteTool(), createFileEditTool()], allowPolicyEngine);

    await expect(registry.execute("file_write", { path: "README.md" }, { ...context, workdir })).resolves.toMatchObject({
      ok: false,
      error: { code: "INVALID_PARAMS" }
    });
    await expect(
      registry.execute("file_edit", { path: "README.md", search: "missing", replace: "x" }, { ...context, workdir })
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "SEARCH_NOT_FOUND" }
    });
  });

  test("file_write and file_edit fail closed when called directly with stale or invalid params", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-tool-"));
    await writeFile(join(workdir, "README.md"), "hello\n", "utf8");
    const writeTool = createFileWriteTool();
    const editTool = createFileEditTool();

    await expect(writeTool.execute({ path: "README.md" }, { ...context, workdir })).resolves.toMatchObject({
      error: { code: "INVALID_PARAMS" }
    });
    await expect(
      writeTool.execute(
        { path: "../outside.txt", content: "blocked\n", approvedDiffHash: hashDiff("anything") },
        { ...context, workdir }
      )
    ).resolves.toMatchObject({
      error: { code: "PATH_OUTSIDE_WORKDIR" }
    });
    await expect(
      writeTool.execute(
        { path: "README.md", content: "changed\n", approvedDiffHash: hashDiff("different") },
        { ...context, workdir }
      )
    ).resolves.toMatchObject({
      error: { code: "APPROVAL_STALE" }
    });
    await expect(editTool.execute({ path: "README.md", search: 1, replace: "x" }, { ...context, workdir })).resolves.toMatchObject({
      error: { code: "INVALID_PARAMS" }
    });
    await expect(
      editTool.execute(
        { path: "README.md", search: "hello", replace: "HELLO", approvedDiffHash: hashDiff("different") },
        { ...context, workdir }
      )
    ).resolves.toMatchObject({
      error: { code: "APPROVAL_STALE" }
    });
    await expect(writeTool.prepareApproval({ path: "../outside.txt", content: "blocked\n" }, { ...context, workdir })).resolves.toMatchObject({
      error: { code: "PATH_OUTSIDE_WORKDIR" }
    });
  });

  test("denies file_write and file_edit through symlinks that escape the workspace", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-tool-"));
    const outside = await mkdtemp(join(tmpdir(), "archon-outside-"));
    await writeFile(join(outside, "target.txt"), "outside\n", "utf8");
    await symlink(join(outside, "target.txt"), join(workdir, "linked-file.txt"));
    const registry = new ToolRegistry([createFileWriteTool(), createFileEditTool()], allowPolicyEngine);

    await expect(
      registry.execute("file_write", { path: "linked-file.txt", content: "changed\n" }, { ...context, workdir })
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "POLICY_DENIED" }
    });
    await expect(
      registry.execute(
        "file_edit",
        { path: "linked-file.txt", search: "outside", replace: "changed" },
        { ...context, workdir }
      )
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "POLICY_DENIED" }
    });
    await expect(readFile(join(outside, "target.txt"), "utf8")).resolves.toBe("outside\n");
  });

  test("returns tool errors and thrown errors without completed audit entries", async () => {
    emittedEvents.length = 0;
    const registry = new ToolRegistry(
      [
        {
          name: "bad_tool",
          description: "bad",
          category: "read",
          defaultRing: 3,
          execute: () => Promise.resolve({ content: "", error: { code: "BAD", message: "bad params" } })
        },
        {
          name: "throws_tool",
          description: "throws",
          category: "read",
          defaultRing: 3,
          execute: () => {
            throw new Error("boom");
          }
        }
      ],
      allowPolicyEngine
    );

    await expect(registry.execute("bad_tool", {}, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "BAD", message: "bad params" }
    });
    await expect(registry.execute("throws_tool", {}, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "TOOL_EXECUTION_FAILED", message: "boom" }
    });
  });
});
