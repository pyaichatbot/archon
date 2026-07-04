import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { SQLiteAuditStore } from "../src/index.js";

describe("SQLiteAuditStore", () => {
  test("appends events with monotonic per-session sequence and hash chain", async () => {
    const dir = await mkdtemp(join(tmpdir(), "archon-audit-"));
    const store = new SQLiteAuditStore(join(dir, "audit.db"));

    const first = await store.append({
      sessionId: "sess_1",
      eventType: "session_start",
      actorId: "user-1",
      payload: { workdir: dir },
      timestamp: new Date("2026-07-04T10:00:00.000Z")
    });
    const second = await store.append({
      sessionId: "sess_1",
      eventType: "tool_call_completed",
      actorId: "agent-1",
      payload: { tool: "file_read" },
      timestamp: new Date("2026-07-04T10:00:01.000Z")
    });

    expect(first.seq).toBe(1);
    expect(first.prevHash).toBe(SQLiteAuditStore.GENESIS_HASH);
    expect(second.seq).toBe(2);
    expect(second.prevHash).toBe(first.hash);
    expect(second.hash).not.toBe(first.hash);
    await expect(store.verify("sess_1")).resolves.toMatchObject({ ok: true });
  });

  test("query returns events in append order", async () => {
    const dir = await mkdtemp(join(tmpdir(), "archon-audit-"));
    const store = new SQLiteAuditStore(join(dir, "audit.db"));

    await store.append({
      sessionId: "sess_2",
      eventType: "session_start",
      actorId: "user-1",
      payload: {},
      timestamp: new Date("2026-07-04T10:00:00.000Z")
    });
    await store.append({
      sessionId: "sess_2",
      eventType: "session_end",
      actorId: "agent-1",
      payload: {},
      timestamp: new Date("2026-07-04T10:00:02.000Z")
    });

    const events = await store.query({ sessionId: "sess_2" });

    expect(events.map((event) => event.eventType)).toEqual(["session_start", "session_end"]);
  });

  test("persists appended events across store instances", async () => {
    const dir = await mkdtemp(join(tmpdir(), "archon-audit-"));
    const dbPath = join(dir, "audit.db");
    const firstStore = new SQLiteAuditStore(dbPath);

    await firstStore.append({
      sessionId: "sess_persisted",
      eventType: "session_start",
      actorId: "user-1",
      payload: { persisted: true },
      timestamp: new Date("2026-07-04T10:00:00.000Z")
    });

    const secondStore = new SQLiteAuditStore(dbPath);
    await expect(secondStore.query({ sessionId: "sess_persisted" })).resolves.toHaveLength(1);
  });

  test("keeps independent monotonic chains per session", async () => {
    const dir = await mkdtemp(join(tmpdir(), "archon-audit-"));
    const store = new SQLiteAuditStore(join(dir, "audit.db"));

    const firstA = await store.append({
      sessionId: "sess_a",
      eventType: "session_start",
      actorId: "user-1",
      payload: {},
      timestamp: new Date("2026-07-04T10:00:00.000Z")
    });
    const firstB = await store.append({
      sessionId: "sess_b",
      eventType: "session_start",
      actorId: "user-2",
      payload: {},
      timestamp: new Date("2026-07-04T10:00:01.000Z")
    });
    const secondA = await store.append({
      sessionId: "sess_a",
      eventType: "session_end",
      actorId: "user-1",
      payload: {},
      timestamp: new Date("2026-07-04T10:00:02.000Z")
    });

    expect(firstA.seq).toBe(1);
    expect(firstB.seq).toBe(1);
    expect(firstB.prevHash).toBe(SQLiteAuditStore.GENESIS_HASH);
    expect(secondA.seq).toBe(2);
    expect(secondA.prevHash).toBe(firstA.hash);
  });
});
