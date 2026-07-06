import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { SQLiteAuditStore } from "@archon/audit";
import { runCli } from "../src/index.js";

describe("archon workflow slash commands", () => {
  test("/plan writes durable plan and state artifacts with phase audit", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-cli-workflow-"));
    const auditDb = join(workdir, ".archon", "audit.db");
    await mkdir(join(workdir, ".archon"), { recursive: true });
    const output: string[] = [];

    const exitCode = await runCli(
      ["/plan", "--workdir", workdir, "--task", "Add workflow", "--discussion", "operator approved", "--audit-db", auditDb],
      { stdout: (line) => output.push(line), stderr: (line) => output.push(`ERR:${line}`) }
    );

    expect(exitCode).toBe(0);
    const planId = output.find((line) => line.startsWith("plan: "))?.slice("plan: ".length);
    expect(planId).toMatch(/^plan_/u);
    if (!planId) {
      throw new Error("plan id was not printed");
    }
    await expect(stat(join(workdir, ".archon", "plan", `${planId}.md`))).resolves.toBeTruthy();
    await expect(stat(join(workdir, ".archon", "state", "workflow.json"))).resolves.toBeTruthy();
    const audit = new SQLiteAuditStore(auditDb);
    expect((await audit.query({})).map((event) => event.eventType)).toEqual(["phase_transition"]);
  });

  test("/execute is policy gated and /verify writes unverified evidence", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-cli-workflow-"));
    const auditDb = join(workdir, ".archon", "audit.db");
    const output: string[] = [];
    const policyPath = join(workdir, "policy.yaml");
    await writeFile(
      policyPath,
      `
version: 1
rules:
  - id: allow-execute
    effect: allow
    reason: execute phase allowed
    match:
      tools: [workflow_execute]
  - id: allow-verification-command
    effect: allow
    reason: verification commands allowed
    match:
      tools: [verification_command]
`,
      "utf8"
    );

    await runCli(
      ["/plan", "--workdir", workdir, "--task", "Verify workflow", "--discussion", "ready", "--audit-db", auditDb],
      { stdout: (line) => output.push(line), stderr: (line) => output.push(`ERR:${line}`) }
    );
    const planId = output.find((line) => line.startsWith("plan: "))?.slice("plan: ".length) as string;

    const executeCode = await runCli(
      ["/execute", "--workdir", workdir, "--plan-id", planId, "--policy", policyPath, "--audit-db", auditDb],
      { stdout: (line) => output.push(line), stderr: (line) => output.push(`ERR:${line}`) }
    );
    const verifyCode = await runCli(
      ["/verify", "--workdir", workdir, "--plan-id", planId, "--checks", "test:pass:tests ok,lint:fail:lint failed", "--audit-db", auditDb],
      { stdout: (line) => output.push(line), stderr: (line) => output.push(`ERR:${line}`) }
    );

    expect(executeCode).toBe(0);
    expect(verifyCode).toBe(1);
    expect(await readFile(join(workdir, ".archon", "verify", `${planId}.md`), "utf8")).toContain("status: unverified");
    const audit = new SQLiteAuditStore(auditDb);
    expect((await audit.query({})).map((event) => event.eventType)).toEqual([
      "phase_transition",
      "phase_transition",
      "phase_transition",
      "verification_failed"
    ]);
  });

  test("/verify can run configured commands from the workspace", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-cli-workflow-cmds-"));
    const auditDb = join(workdir, ".archon", "audit.db");
    const output: string[] = [];
    await runCli(
      ["/plan", "--workdir", workdir, "--task", "Command verify", "--discussion", "ready", "--audit-db", auditDb],
      { stdout: (line) => output.push(line), stderr: (line) => output.push(`ERR:${line}`) }
    );
    const planId = output.find((line) => line.startsWith("plan: "))?.slice("plan: ".length);
    if (!planId) {
      throw new Error("plan id was not printed");
    }
    const policyPath = join(workdir, "policy.yaml");
    await writeFile(
      policyPath,
      `
version: 1
rules:
  - id: allow-execute
    effect: allow
    reason: execute phase allowed
    match:
      tools: [workflow_execute]
  - id: allow-verification-command
    effect: allow
    reason: verification commands allowed
    match:
      tools: [verification_command]
`,
      "utf8"
    );
    await runCli(["/execute", "--workdir", workdir, "--plan-id", planId, "--policy", policyPath, "--audit-db", auditDb], {
      stdout: (line) => output.push(line),
      stderr: (line) => output.push(`ERR:${line}`)
    });

    const exitCode = await runCli(
      ["/verify", "--workdir", workdir, "--plan-id", planId, "--commands", "test=node -e 'console.log(42)'", "--policy", policyPath, "--audit-db", auditDb],
      { stdout: (line) => output.push(line), stderr: (line) => output.push(`ERR:${line}`) }
    );

    expect(exitCode).toBe(0);
    expect(await readFile(join(workdir, ".archon", "verify", `${planId}.md`), "utf8")).toContain("42");
  });

  test("/verify command execution fails closed without an allow policy", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-cli-workflow-deny-"));
    const auditDb = join(workdir, ".archon", "audit.db");
    const output: string[] = [];
    await runCli(["/plan", "--workdir", workdir, "--task", "Deny verify", "--discussion", "ready", "--audit-db", auditDb], {
      stdout: (line) => output.push(line),
      stderr: (line) => output.push(`ERR:${line}`)
    });
    const planId = output.find((line) => line.startsWith("plan: "))?.slice("plan: ".length);
    if (!planId) {
      throw new Error("plan id was not printed");
    }
    const policyPath = join(workdir, "policy.yaml");
    await writeFile(
      policyPath,
      `
version: 1
rules:
  - id: allow-execute
    effect: allow
    reason: execute phase allowed
    match:
      tools: [workflow_execute]
`,
      "utf8"
    );
    await runCli(["/execute", "--workdir", workdir, "--plan-id", planId, "--policy", policyPath, "--audit-db", auditDb], {
      stdout: (line) => output.push(line),
      stderr: (line) => output.push(`ERR:${line}`)
    });

    const exitCode = await runCli(
      ["/verify", "--workdir", workdir, "--plan-id", planId, "--commands", "test=node -e 'console.log(42)'", "--audit-db", auditDb],
      { stdout: (line) => output.push(line), stderr: (line) => output.push(`ERR:${line}`) }
    );

    expect(exitCode).toBe(1);
    expect(output.join("\n")).toContain("POLICY_DENIED");
  });

  test("/verify rejects malformed check entries", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-cli-workflow-bad-check-"));
    const auditDb = join(workdir, ".archon", "audit.db");
    const output: string[] = [];
    await runCli(["/plan", "--workdir", workdir, "--task", "Bad verify", "--discussion", "ready", "--audit-db", auditDb], {
      stdout: (line) => output.push(line),
      stderr: (line) => output.push(`ERR:${line}`)
    });
    const planId = output.find((line) => line.startsWith("plan: "))?.slice("plan: ".length);
    if (!planId) {
      throw new Error("plan id was not printed");
    }

    const exitCode = await runCli(
      ["/verify", "--workdir", workdir, "--plan-id", planId, "--checks", "lint:maybe:bad-status", "--audit-db", auditDb],
      { stdout: (line) => output.push(line), stderr: (line) => output.push(`ERR:${line}`) }
    );

    expect(exitCode).toBe(1);
    expect(output.join("\n")).toContain("--checks entries must be name:pass|fail:output");
  });

  test("/verify records command stderr when an allowed verification command fails", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-cli-workflow-failing-cmd-"));
    const auditDb = join(workdir, ".archon", "audit.db");
    const output: string[] = [];
    await runCli(["/plan", "--workdir", workdir, "--task", "Failing command verify", "--discussion", "ready", "--audit-db", auditDb], {
      stdout: (line) => output.push(line),
      stderr: (line) => output.push(`ERR:${line}`)
    });
    const planId = output.find((line) => line.startsWith("plan: "))?.slice("plan: ".length);
    if (!planId) {
      throw new Error("plan id was not printed");
    }
    const policyPath = join(workdir, "policy.yaml");
    await writeFile(
      policyPath,
      `
version: 1
rules:
  - id: allow-execute
    effect: allow
    reason: execute phase allowed
    match:
      tools: [workflow_execute]
  - id: allow-verification-command
    effect: allow
    reason: verification commands allowed
    match:
      tools: [verification_command]
`,
      "utf8"
    );
    await runCli(["/execute", "--workdir", workdir, "--plan-id", planId, "--policy", policyPath, "--audit-db", auditDb], {
      stdout: (line) => output.push(line),
      stderr: (line) => output.push(`ERR:${line}`)
    });

    const exitCode = await runCli(
      [
        "/verify",
        "--workdir",
        workdir,
        "--plan-id",
        planId,
        "--commands",
        "test=node -e 'throw new Error(\"expected failure\")'",
        "--policy",
        policyPath,
        "--audit-db",
        auditDb
      ],
      { stdout: (line) => output.push(line), stderr: (line) => output.push(`ERR:${line}`) }
    );

    expect(exitCode).toBe(1);
    expect(output.join("\n")).toContain("expected failure");
    expect(await readFile(join(workdir, ".archon", "verify", `${planId}.md`), "utf8")).toContain("expected failure");
  });
});
