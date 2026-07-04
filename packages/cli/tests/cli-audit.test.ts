import { mkdir, mkdtemp } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { SQLiteAuditStore } from "@archon/audit";
import { runCli } from "../src/index.js";

const require = createRequire(import.meta.url);
const sqlite = require("node:sqlite") as {
  DatabaseSync: new (path: string) => {
    prepare(sql: string): { run(...values: unknown[]): void };
  };
};

describe("archon audit verify", () => {
  test("reports a clean chain: events verified, signatures valid, no gaps, signing key", async () => {
    const home = await mkdtemp(join(tmpdir(), "archon-cli-home-"));
    await mkdir(join(home, ".archon"), { recursive: true });
    const auditDb = join(home, ".archon", "audit.db");
    const audit = new SQLiteAuditStore(auditDb);
    await audit.append({
      sessionId: "sess_verify",
      eventType: "session_start",
      actorId: "user-1",
      payload: {},
      timestamp: new Date("2026-07-04T10:00:00.000Z")
    });
    await audit.append({
      sessionId: "sess_verify",
      eventType: "session_end",
      actorId: "user-1",
      payload: {},
      timestamp: new Date("2026-07-04T10:00:01.000Z")
    });
    const writes: string[] = [];

    const exitCode = await runCli(["audit", "verify", "--session", "sess_verify", "--audit-db", auditDb], {
      stdout: (line) => writes.push(line),
      stderr: (line) => writes.push(`ERR:${line}`)
    });

    expect(exitCode).toBe(0);
    const output = writes.join("\n");
    expect(output).toContain("events verified: 2");
    expect(output).toContain("signatures valid: yes");
    expect(output).toContain("gaps: none");
    expect(output).toMatch(/signing keys?: [0-9a-f]{16}/);
  });

  test("fails clearly with the offending event when the chain has been tampered with", async () => {
    const home = await mkdtemp(join(tmpdir(), "archon-cli-home-"));
    await mkdir(join(home, ".archon"), { recursive: true });
    const auditDb = join(home, ".archon", "audit.db");
    const audit = new SQLiteAuditStore(auditDb);
    await audit.append({
      sessionId: "sess_tampered",
      eventType: "session_start",
      actorId: "user-1",
      payload: {},
      timestamp: new Date("2026-07-04T10:00:00.000Z")
    });
    const db = new sqlite.DatabaseSync(auditDb);
    db.prepare("UPDATE audit_events SET actor_id = ? WHERE session_id = ? AND seq = ?").run(
      "attacker",
      "sess_tampered",
      1
    );

    const writes: string[] = [];
    const exitCode = await runCli(["audit", "verify", "--session", "sess_tampered", "--audit-db", auditDb], {
      stdout: (line) => writes.push(line),
      stderr: (line) => writes.push(`ERR:${line}`)
    });

    expect(exitCode).toBe(1);
    const output = writes.join("\n");
    expect(output).toContain("TAMPER DETECTED");
    expect(output).toContain("seq 1");
  });

  test("requires --session", async () => {
    const writes: string[] = [];
    const exitCode = await runCli(["audit", "verify"], {
      stdout: (line) => writes.push(line),
      stderr: (line) => writes.push(`ERR:${line}`)
    });
    expect(exitCode).toBe(2);
    expect(writes.join("\n")).toContain("Usage: archon audit verify");
  });
});

describe("archon audit replay", () => {
  test("replays a session's events to the terminal in order", async () => {
    const home = await mkdtemp(join(tmpdir(), "archon-cli-home-"));
    await mkdir(join(home, ".archon"), { recursive: true });
    const auditDb = join(home, ".archon", "audit.db");
    const audit = new SQLiteAuditStore(auditDb);
    await audit.append({
      sessionId: "sess_replay",
      eventType: "session_start",
      actorId: "user-1",
      payload: { workdir: "/workspace" },
      timestamp: new Date("2026-07-04T10:00:00.000Z")
    });
    await audit.append({
      sessionId: "sess_replay",
      eventType: "session_end",
      actorId: "user-1",
      payload: { status: "completed" },
      timestamp: new Date("2026-07-04T10:00:01.000Z")
    });
    const writes: string[] = [];

    const exitCode = await runCli(["audit", "replay", "--session", "sess_replay", "--audit-db", auditDb], {
      stdout: (line) => writes.push(line),
      stderr: (line) => writes.push(`ERR:${line}`)
    });

    expect(exitCode).toBe(0);
    expect(writes).toEqual([
      "[1] 2026-07-04T10:00:00.000Z SESSION_START user-1 workdir=/workspace",
      "[2] 2026-07-04T10:00:01.000Z SESSION_END user-1 status=completed"
    ]);
  });
});
