import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { AuditAppendInput } from "@archon/core";
import { InvalidWorkflowPhaseError, WorkflowManager, type WorkflowPhase } from "@archon/workflow";

function auditSink() {
  const events: AuditAppendInput[] = [];
  return {
    events,
    emitter: {
      emit: (event: AuditAppendInput) => {
        events.push(event);
        return Promise.resolve();
      }
    }
  };
}

describe("WorkflowManager", () => {
  test("creates the .archon schema, writes a plan, and commits before execute in git workspaces", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-workflow-"));
    const commits: string[] = [];
    const committedStateSnapshots: string[] = [];
    const audit = auditSink();
    const workflow = new WorkflowManager({
      workdir,
      sessionId: "sess_w6",
      actorId: "user-1",
      auditEmitter: audit.emitter,
      git: {
        isRepository: () => Promise.resolve(true),
        commit: async (paths, message) => {
          commits.push(`${message}: ${paths.join(",")}`);
          committedStateSnapshots.push(await readFile(join(workdir, ".archon", "state", "workflow.json"), "utf8"));
          return "commit_1";
        }
      }
    });

    const plan = await workflow.plan("Add governed workflow", "Discussed with operator.");

    await expect(stat(join(workdir, ".archon", "plan", `${plan.id}.md`))).resolves.toBeTruthy();
    await expect(stat(join(workdir, ".archon", "state", "workflow.json"))).resolves.toBeTruthy();
    expect(commits).toEqual([`archon plan ${plan.id}: .archon/plan/${plan.id}.md,.archon/state/workflow.json`]);
    expect(JSON.parse(committedStateSnapshots[0] ?? "{}")).toMatchObject({ planCommitted: true, gitRepository: true });

    await workflow.execute(plan.id, {
      evaluate: () => ({
        id: "pd_allow_execute",
        decision: "allow",
        matchedRuleId: "allow-execute",
        reason: "execute phase allowed",
        severity: "info",
        latencyMicros: 1
      })
    });

    expect(audit.events.map((event) => event.eventType)).toEqual(["git_commit", "phase_transition", "phase_transition"]);
    expect(audit.events.filter((event) => event.eventType === "phase_transition").map((event) => (event.payload as { to: WorkflowPhase }).to)).toEqual(["PLAN", "EXECUTE"]);
    expect(audit.events[2]?.payload).toMatchObject({ policyDecision: { decision: "allow" } });
  });

  test("degrades gracefully outside git and records verification evidence including unverified failures", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-workflow-nongit-"));
    const audit = auditSink();
    const workflow = new WorkflowManager({
      workdir,
      sessionId: "sess_verify",
      actorId: "user-1",
      auditEmitter: audit.emitter,
      git: {
        isRepository: () => Promise.resolve(false),
        commit: () => {
          throw new Error("commit must not be attempted outside git");
        }
      }
    });

    const plan = await workflow.plan("Verify evidence", "Need durable checks.");
    await workflow.execute(plan.id, {
      evaluate: () => ({
        id: "pd_allow_execute",
        decision: "allow",
        matchedRuleId: "allow-execute",
        reason: "execute phase allowed",
        severity: "info",
        latencyMicros: 1
      })
    });
    const result = await workflow.verify(plan.id, [
      { name: "test", run: () => Promise.resolve({ ok: true, output: "tests passed" }) },
      { name: "lint", run: () => Promise.resolve({ ok: false, output: "lint failed" }) }
    ]);

    expect(result.status).toBe("unverified");
    const evidence = await readFile(join(workdir, ".archon", "verify", `${plan.id}.md`), "utf8");
    expect(evidence).toContain("status: unverified");
    expect(evidence).toContain("lint failed");
    expect(audit.events.at(-1)).toMatchObject({
      eventType: "verification_failed",
      payload: { planId: plan.id, status: "unverified" }
    });
  });

  test("refuses execute without the active durable plan and refuses verify before execute", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-workflow-invalid-"));
    const audit = auditSink();
    const workflow = new WorkflowManager({
      workdir,
      sessionId: "sess_invalid",
      actorId: "user-1",
      auditEmitter: audit.emitter,
      git: { isRepository: () => Promise.resolve(true), commit: () => Promise.resolve("commit_1") }
    });
    const allow = {
      evaluate: () => ({
        id: "pd_allow_execute",
        decision: "allow" as const,
        matchedRuleId: "allow-execute",
        reason: "execute phase allowed",
        severity: "info" as const,
        latencyMicros: 1
      })
    };

    await expect(workflow.execute("plan_missing", allow)).rejects.toBeInstanceOf(InvalidWorkflowPhaseError);

    const plan = await workflow.plan("Ordered phases", "Plan first.");
    await expect(workflow.verify(plan.id, [{ name: "test", run: () => Promise.resolve({ ok: true, output: "ok" }) }])).rejects.toBeInstanceOf(
      InvalidWorkflowPhaseError
    );

    await writeFile(join(workdir, ".archon", "state", "workflow.json"), JSON.stringify({ activePlanId: plan.id, phase: "PLAN", updatedAt: new Date().toISOString(), planCommitted: false, gitRepository: true }), "utf8");
    await expect(workflow.execute(plan.id, allow)).rejects.toThrow(/committed/i);
  });

  test("rolls plan state back to uncommitted when git commit fails", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-workflow-commit-fail-"));
    const audit = auditSink();
    const workflow = new WorkflowManager({
      workdir,
      sessionId: "sess_commit_fail",
      actorId: "user-1",
      auditEmitter: audit.emitter,
      git: {
        isRepository: () => Promise.resolve(true),
        commit: () => Promise.reject(new Error("git rejected commit"))
      }
    });

    await expect(workflow.plan("Commit failure", "Plan cannot commit.")).rejects.toThrow(/git rejected/);
    expect(JSON.parse(await readFile(join(workdir, ".archon", "state", "workflow.json"), "utf8"))).toMatchObject({
      planCommitted: false,
      gitRepository: true
    });
  });
});
