import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SQLiteAuditStore } from "@archon/audit";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runCli, type CliIo } from "../src/index.js";

describe("archon compliance CLI (W17-1)", () => {
  let dir: string;
  let io: CliIo;
  let stdout: string[];
  let stderr: string[];

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "archon-cli-compliance-"));
    stdout = [];
    stderr = [];
    io = { stdout: (line) => stdout.push(line), stderr: (line) => stderr.push(line) };
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("writes reproducible HTML and PDF compliance evidence reports for a date range", async () => {
    const dbPath = join(dir, "audit.db");
    const auditStore = await SQLiteAuditStore.create(dbPath);
    await auditStore.append({
      sessionId: "sess_cli_compliance",
      eventType: "policy_decision",
      actorId: "agent-1",
      payload: { decision: { decision: "allow" }, policyVersion: "policy-v1" },
      timestamp: new Date("2026-07-01T00:00:00.000Z")
    });

    const exitCode = await runCli(
      [
        "compliance",
        "report",
        "--from",
        "2026-07-01T00:00:00.000Z",
        "--to",
        "2026-07-02T00:00:00.000Z",
        "--audit-db",
        dbPath,
        "--out-dir",
        dir,
        "--generated-at",
        "2026-07-05T00:00:00.000Z"
      ],
      io
    );

    expect(exitCode).toBe(0);
    expect(stderr).toEqual([]);
    expect(stdout.join("\n")).toContain("compliance-html:");
    expect(await readFile(join(dir, "archon-compliance-2026-07-01-2026-07-02.html"), "utf8")).toContain("not an attestation");
    expect((await readFile(join(dir, "archon-compliance-2026-07-01-2026-07-02.pdf"))).subarray(0, 5).toString("utf8")).toBe("%PDF-");
  });

  it("fails clearly when compliance report dates are missing or invalid", async () => {
    await expect(runCli(["compliance", "report", "--from", "not-a-date", "--to", "2026-07-02T00:00:00.000Z"], io)).resolves.toBe(2);
    expect(stderr.join("\n")).toContain("valid ISO");

    stderr = [];
    await expect(runCli(["compliance", "report", "--from", "2026-07-01T00:00:00.000Z"], io)).resolves.toBe(2);
    expect(stderr.join("\n")).toContain("Usage: archon compliance report");
  });
});
