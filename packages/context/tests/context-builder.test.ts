import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { AuditAppendInput } from "@archon/core";
import { ContextBuilder, createDefaultSkills, type ContextSourceKind } from "@archon/context";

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

describe("ContextBuilder", () => {
  test("assembles repo context with external labels, active plan, git state, and working memory", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-context-"));
    await writeFile(join(workdir, "ARCHON.md"), "Project truth from archon file", "utf8");
    await mkdir(join(workdir, ".archon", "plan"), { recursive: true });
    await mkdir(join(workdir, ".archon", "state"), { recursive: true });
    await writeFile(join(workdir, ".archon", "plan", "plan_1.md"), "# Plan\nShip context builder", "utf8");
    await writeFile(join(workdir, ".archon", "state", "workflow.json"), JSON.stringify({ activePlanId: "plan_1", phase: "PLAN", updatedAt: new Date().toISOString() }), "utf8");
    const audit = auditSink();
    const builder = new ContextBuilder({
      workdir,
      sessionId: "sess_context",
      actorId: "user-1",
      auditEmitter: audit.emitter,
      providerMaxTokens: 2000,
      git: { status: () => Promise.resolve("## main\n M README.md") },
      workingMemory: { entries: () => ["Remember repo-specific decision"] },
      readScope: { canRead: () => true },
      skills: createDefaultSkills()
    });

    const context = await builder.build("please update docs");

    expect(context.sections.map((section) => section.id)).toEqual([
      "project-summary",
      "git-state",
      "active-plan",
      "working-memory",
      "skill-stub:coding",
      "skill-stub:documentation",
      "skill-stub:testing",
      "skill:documentation"
    ]);
    expect(new Set(context.sections.map((section) => section.source))).toContain<ContextSourceKind>("EXTERNAL");
    expect(context.sections.find((section) => section.id === "skill:documentation")?.contentHash).toMatch(/^[a-f0-9]{64}$/u);
    expect(audit.events.map((event) => event.eventType)).toEqual(["skill_loaded", "context_built"]);
  });

  test("enforces 60 percent budget by priority and audits dropped sources", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-context-budget-"));
    await writeFile(join(workdir, "README.md"), "readme ".repeat(600), "utf8");
    const audit = auditSink();
    const builder = new ContextBuilder({
      workdir,
      sessionId: "sess_budget",
      actorId: "user-1",
      auditEmitter: audit.emitter,
      providerMaxTokens: 100,
      git: { status: () => Promise.resolve("git ".repeat(80)) },
      workingMemory: { entries: () => ["memory ".repeat(80)] },
      readScope: { canRead: () => true },
      skills: createDefaultSkills()
    });

    const context = await builder.build("write code tests");

    expect(context.tokenEstimate).toBeLessThanOrEqual(60);
    expect(context.droppedSources.length).toBeGreaterThan(0);
    expect(audit.events.at(-1)).toMatchObject({
      eventType: "context_built",
      payload: { budgetTokens: 60, droppedSources: context.droppedSources }
    });
  });

  test("uses granted read scope and state-selected active plan while unused stubs cost zero tokens", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-context-scope-"));
    await writeFile(join(workdir, "ARCHON.md"), "denied archon", "utf8");
    await writeFile(join(workdir, "README.md"), "allowed readme", "utf8");
    await mkdir(join(workdir, ".archon", "plan"), { recursive: true });
    await mkdir(join(workdir, ".archon", "state"), { recursive: true });
    await writeFile(join(workdir, ".archon", "plan", "plan_a.md"), "# Plan A", "utf8");
    await writeFile(join(workdir, ".archon", "plan", "plan_z.md"), "# Plan Z", "utf8");
    await writeFile(join(workdir, ".archon", "state", "workflow.json"), JSON.stringify({ activePlanId: "plan_a", phase: "EXECUTE", updatedAt: new Date().toISOString() }), "utf8");
    const audit = auditSink();

    const context = await new ContextBuilder({
      workdir,
      sessionId: "sess_scope",
      actorId: "user-1",
      auditEmitter: audit.emitter,
      providerMaxTokens: 1000,
      readScope: { canRead: (path) => path !== "ARCHON.md" },
      skills: createDefaultSkills()
    }).build("plain question");

    expect(context.sections.find((section) => section.id === "project-summary")?.content).toBe("allowed readme");
    expect(context.sections.find((section) => section.id === "active-plan")?.content).toBe("# Plan A");
    expect(context.sections.filter((section) => section.id.startsWith("skill-stub:")).every((section) => section.tokenEstimate === 0)).toBe(true);
  });
});
