import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { SQLiteAuditStore } from "@archon/audit";
import { JsonSkillGovernanceStore, loadVerifiedSkill } from "@archon/skills";
import { runCli } from "../src/index.js";

describe("archon policy eval", () => {
  test("dry-runs a request and returns decision with matched rule and bundle version", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-cli-policy-eval-"));
    const policyPath = join(workdir, "policy.yaml");
    await writeFile(
      policyPath,
      `
version: 1
rules:
  - id: approve-writes
    effect: require_approval
    reason: writes need review
    match:
      categories: [write]
`,
      "utf8"
    );
    const writes: string[] = [];

    const exitCode = await runCli(
      [
        "policy",
        "eval",
        "--policy",
        policyPath,
        "--request",
        JSON.stringify({ toolName: "file_write", category: "write", ring: 2, params: { path: "README.md" }, workdir })
      ],
      { stdout: (line) => writes.push(line), stderr: (line) => writes.push(`ERR:${line}`) }
    );

    expect(exitCode).toBe(0);
    const decision = JSON.parse(writes.join("\n")) as Record<string, unknown>;
    expect(decision.decision).toBe("require_approval");
    expect(decision.matchedRuleId).toBe("approve-writes");
    expect(String(decision.policyVersion)).toMatch(/^[0-9a-f]{64}$/u);
  });

  test("dry-runs OPA WASM policies through the async fail-closed worker path", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-cli-policy-eval-opa-"));
    const policyPath = join(workdir, "policy.yaml");
    await writeFile(
      policyPath,
      `
version: 1
engine: opa-wasm
wasmVersion: 1.10.0
wasmBase64: ${Buffer.from("not wasm", "utf8").toString("base64")}
rules: []
`,
      "utf8"
    );
    const writes: string[] = [];

    const exitCode = await runCli(
      [
        "policy",
        "eval",
        "--policy",
        policyPath,
        "--request",
        JSON.stringify({ toolName: "file_write", category: "write", ring: 2, params: { path: "README.md" }, workdir })
      ],
      { stdout: (line) => writes.push(line), stderr: (line) => writes.push(`ERR:${line}`) }
    );

    const decision = JSON.parse(writes.join("\n")) as Record<string, unknown>;
    expect(exitCode).toBe(0);
    expect(decision.decision).toBe("deny");
    // The CLI's fixed 100ms worker timeout (packages/cli/src/index.ts) races
    // a real `worker_thread` spawn against a `setTimeout` (packages/policy/
    // src/index.ts). Both outcomes are the correct fail-closed result for
    // invalid WASM bytes; under CPU contention (e.g. the full suite running
    // in parallel) the worker's own "load failed" message can legitimately
    // lose that race to the timeout, so this asserts on the fail-closed
    // *property* rather than which of the two equally-valid rule IDs won.
    expect(["opa-wasm-load-failed", "opa-eval-timeout"]).toContain(decision.matchedRuleId);
  });
});

describe("archon audit replay formats and kill", () => {
  test("emits JSON and HTML replay formats", async () => {
    const home = await mkdtemp(join(tmpdir(), "archon-cli-replay-"));
    await mkdir(join(home, ".archon"), { recursive: true });
    const auditDb = join(home, ".archon", "audit.db");
    const audit = new SQLiteAuditStore(auditDb);
    await audit.append({
      sessionId: "sess_replay",
      eventType: "llm_request",
      actorId: "user-1",
      payload: { message: "token sk-secret-value" },
      timestamp: new Date("2026-07-04T10:00:00.000Z")
    });

    const jsonOut: string[] = [];
    expect(
      await runCli(["audit", "replay", "--session", "sess_replay", "--audit-db", auditDb, "--format", "json"], {
        stdout: (line) => jsonOut.push(line),
        stderr: (line) => jsonOut.push(`ERR:${line}`)
      })
    ).toBe(0);
    const replay = JSON.parse(jsonOut.join("\n")) as Record<string, unknown>;
    expect(replay).toMatchObject({
      format: "json",
      events: [{ payload: { message: "token [REDACTED]" } }]
    });

    const htmlOut: string[] = [];
    expect(
      await runCli(["audit", "replay", "--session", "sess_replay", "--audit-db", auditDb, "--format", "html"], {
        stdout: (line) => htmlOut.push(line),
        stderr: (line) => htmlOut.push(`ERR:${line}`)
      })
    ).toBe(0);
    expect(htmlOut.join("\n")).toContain("<!doctype html>");
    expect(htmlOut.join("\n")).not.toContain("sk-secret-value");
  });

  test("session kill records kill switch and compensation audit events", async () => {
    const home = await mkdtemp(join(tmpdir(), "archon-cli-kill-"));
    await mkdir(join(home, ".archon"), { recursive: true });
    const auditDb = join(home, ".archon", "audit.db");
    const writes: string[] = [];

    const exitCode = await runCli(["session", "kill", "--session", "sess_runaway", "--audit-db", auditDb, "--actor", "curator-1"], {
      stdout: (line) => writes.push(line),
      stderr: (line) => writes.push(`ERR:${line}`)
    });

    expect(exitCode).toBe(0);
    expect(writes.join("\n")).toContain("killed: sess_runaway");
    const audit = new SQLiteAuditStore(auditDb);
    const events = await audit.query({ sessionId: "sess_runaway" });
    expect(events.map((event) => event.eventType)).toEqual(["kill_switch_triggered", "session_end"]);
    expect(events[0]?.payload).toMatchObject({ compensation: [{ action: "saga_compensation", status: "completed" }] });
  });

  test("session kill stops an active pending write before it applies", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-cli-live-kill-work-"));
    const home = await mkdtemp(join(tmpdir(), "archon-cli-live-kill-home-"));
    await mkdir(join(home, ".archon"), { recursive: true });
    const policyPath = join(workdir, "policy.yaml");
    await writeFile(
      policyPath,
      `
version: 1
rules:
  - id: approve-writes
    effect: require_approval
    reason: live kill fixture
    match:
      tools: [file_write]
`,
      "utf8"
    );
    let approve!: () => void;
    const approval = new Promise<"approve">((resolve) => {
      approve = () => {
        resolve("approve");
      };
    });
    const writes: string[] = [];
    const auditDb = join(home, ".archon", "audit.db");
    const pending = runCli(
      [
        "session",
        "start",
        "--workdir",
        workdir,
        "--write-path",
        "README.md",
        "--content",
        "should not land\n",
        "--policy",
        policyPath,
        "--audit-db",
        auditDb
      ],
      { stdout: (line) => writes.push(line), stderr: (line) => writes.push(`ERR:${line}`) },
      { approvalPrompt: () => approval }
    );
    while (!writes.some((line) => line.startsWith("session: "))) {
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    const sessionId = writes.find((line) => line.startsWith("session: "))?.slice("session: ".length) ?? "";

    expect(
      await runCli(["session", "kill", "--session", sessionId, "--audit-db", auditDb, "--actor", "curator-1"], {
        stdout: () => undefined,
        stderr: () => undefined
      })
    ).toBe(0);
    approve();

    await expect(pending).resolves.toBe(1);
    await expect(readFile(join(workdir, "README.md"), "utf8")).rejects.toThrow();
  });
});

describe("archon skill provenance commands", () => {
  test("signs a skill and gates approve/revoke to curator role", async () => {
    const home = await mkdtemp(join(tmpdir(), "archon-cli-skill-"));
    await mkdir(join(home, ".archon"), { recursive: true });
    const skillPath = join(home, "SKILL.md");
    const signedPath = join(home, "SIGNED.md");
    const publicKeyPath = join(home, "signer.public.json");
    await writeFile(
      skillPath,
      `---
id: coding/typescript-review
version: 1.0.0
status: approved
capabilities:
  - coding/review
---
# Skill
`,
      "utf8"
    );

    const signOut: string[] = [];
    expect(
      await runCli(
        [
          "skill",
          "sign",
          "--path",
          skillPath,
          "--out",
          signedPath,
          "--public-key-out",
          publicKeyPath,
          "--signer",
          "signer-1"
        ],
        { stdout: (line) => signOut.push(line), stderr: (line) => signOut.push(`ERR:${line}`) }
      )
    ).toBe(0);
    const publicKey = JSON.parse(await readFile(publicKeyPath, "utf8")) as { signerId: string; publicKeyPem: string };
    await expect(
      loadVerifiedSkill(await readFile(signedPath, "utf8"), {
        trustedKeys: [publicKey],
        approvedSkillIds: ["coding/typescript-review"],
        revocationList: { revokedSkillIds: [], fetchedAt: new Date(), maxStalenessMs: 86_400_000 }
      })
    ).resolves.toMatchObject({ manifest: { id: "coding/typescript-review" } });

    const auditDb = join(home, ".archon", "audit.db");
    expect(
      await runCli(
        ["skill", "approve", "--skill-id", "coding/typescript-review", "--role", "developer", "--audit-db", auditDb],
        { stdout: () => undefined, stderr: () => undefined }
      )
    ).toBe(1);
    expect(
      await runCli(
        ["skill", "approve", "--skill-id", "coding/typescript-review", "--role", "curator", "--audit-db", auditDb],
        { stdout: () => undefined, stderr: () => undefined }
      )
    ).toBe(0);
    expect(
      await runCli(
        ["skill", "revoke", "--skill-id", "coding/typescript-review", "--role", "curator", "--audit-db", auditDb],
        { stdout: () => undefined, stderr: () => undefined }
      )
    ).toBe(0);
    const store = await JsonSkillGovernanceStore.open(join(home, ".archon", "skills.json"));
    expect(await store.approvedSkillIds()).toEqual([]);
    await expect(store.revocationList({ maxStalenessMs: 1000 })).resolves.toMatchObject({
      revokedSkillIds: ["coding/typescript-review"]
    });
  });
});
