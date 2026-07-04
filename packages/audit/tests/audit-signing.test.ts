import { mkdtemp } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { Ed25519Signer, SQLiteAuditStore } from "../src/index.js";

const require = createRequire(import.meta.url);
const sqlite = require("node:sqlite") as {
  DatabaseSync: new (path: string) => {
    prepare(sql: string): { run(...values: unknown[]): void; get(...values: unknown[]): unknown };
  };
};

describe("Ed25519 audit signing", () => {
  test("appended events carry a verifiable ed25519 signature and key_id/alg", async () => {
    const dir = await mkdtemp(join(tmpdir(), "archon-audit-sign-"));
    const store = new SQLiteAuditStore(join(dir, "audit.db"));

    const event = await store.append({
      sessionId: "sess_sign",
      eventType: "session_start",
      actorId: "user-1",
      payload: { workdir: dir },
      timestamp: new Date("2026-07-04T10:00:00.000Z")
    });

    expect(event.alg).toBe("ed25519");
    expect(event.keyId).toMatch(/^[0-9a-f]{16}$/);
    expect(event.signature).toMatch(/^[0-9a-f]{128}$/);

    const result = await store.verify("sess_sign");
    expect(result.ok).toBe(true);
    expect(result.signaturesValid).toBe(true);
  });

  test("verify() reports events verified, signature validity, and signing keys used", async () => {
    const dir = await mkdtemp(join(tmpdir(), "archon-audit-sign-"));
    const store = new SQLiteAuditStore(join(dir, "audit.db"));
    await store.append({
      sessionId: "sess_report",
      eventType: "session_start",
      actorId: "user-1",
      payload: {},
      timestamp: new Date("2026-07-04T10:00:00.000Z")
    });
    await store.append({
      sessionId: "sess_report",
      eventType: "session_end",
      actorId: "user-1",
      payload: {},
      timestamp: new Date("2026-07-04T10:00:01.000Z")
    });

    const result = await store.verify("sess_report");

    expect(result.ok).toBe(true);
    expect(result.eventsVerified).toBe(2);
    expect(result.signaturesValid).toBe(true);
    expect(result.keyIds).toHaveLength(1);
  });

  test("a chain may carry more than one signing key across rotations", async () => {
    const dir = await mkdtemp(join(tmpdir(), "archon-audit-sign-"));
    const dbPath = join(dir, "audit.db");
    const firstSigner = Ed25519Signer.generate();
    const secondSigner = Ed25519Signer.generate();
    const firstStore = new SQLiteAuditStore(dbPath, { signer: firstSigner });
    await firstStore.append({
      sessionId: "sess_rotate",
      eventType: "session_start",
      actorId: "user-1",
      payload: {},
      timestamp: new Date("2026-07-04T10:00:00.000Z")
    });
    const secondStore = new SQLiteAuditStore(dbPath, { signer: secondSigner });
    await secondStore.append({
      sessionId: "sess_rotate",
      eventType: "session_end",
      actorId: "user-1",
      payload: {},
      timestamp: new Date("2026-07-04T10:00:01.000Z")
    });

    const result = await secondStore.verify("sess_rotate");

    expect(result.ok).toBe(true);
    expect(result.keyIds.sort()).toEqual([firstSigner.keyId, secondSigner.keyId].sort());
  });

  test("tampering any integrity field invalidates the hash and fails verify with the offending seq", async () => {
    const dir = await mkdtemp(join(tmpdir(), "archon-audit-sign-"));
    const dbPath = join(dir, "audit.db");
    const store = new SQLiteAuditStore(dbPath);
    await store.append({
      sessionId: "sess_tamper",
      eventType: "session_start",
      actorId: "user-1",
      payload: { note: "original" },
      timestamp: new Date("2026-07-04T10:00:00.000Z")
    });

    const db = new sqlite.DatabaseSync(dbPath);
    db.prepare("UPDATE audit_events SET actor_id = ? WHERE session_id = ? AND seq = ?").run(
      "attacker",
      "sess_tamper",
      1
    );

    const result = await store.verify("sess_tamper");

    expect(result.ok).toBe(false);
    expect(result.signaturesValid).toBe(false);
    expect(result.firstFailureSeq).toBe(1);
    expect(result.errors.some((error) => error.includes("seq 1"))).toBe(true);
  });

  test("a valid hash chain with a forged signature is rejected", async () => {
    const dir = await mkdtemp(join(tmpdir(), "archon-audit-sign-"));
    const dbPath = join(dir, "audit.db");
    const store = new SQLiteAuditStore(dbPath);
    await store.append({
      sessionId: "sess_forge",
      eventType: "session_start",
      actorId: "user-1",
      payload: {},
      timestamp: new Date("2026-07-04T10:00:00.000Z")
    });

    const db = new sqlite.DatabaseSync(dbPath);
    db.prepare("UPDATE audit_events SET signature = ? WHERE session_id = ? AND seq = ?").run(
      "0".repeat(128),
      "sess_forge",
      1
    );

    const result = await store.verify("sess_forge");

    expect(result.ok).toBe(false);
    expect(result.signaturesValid).toBe(false);
  });

  test("verify fails closed when the signing key_id is unknown", async () => {
    const dir = await mkdtemp(join(tmpdir(), "archon-audit-sign-"));
    const dbPath = join(dir, "audit.db");
    const store = new SQLiteAuditStore(dbPath);
    await store.append({
      sessionId: "sess_unknown_key",
      eventType: "session_start",
      actorId: "user-1",
      payload: {},
      timestamp: new Date("2026-07-04T10:00:00.000Z")
    });

    const db = new sqlite.DatabaseSync(dbPath);
    db.prepare("UPDATE audit_events SET key_id = ? WHERE session_id = ? AND seq = ?").run(
      "deadbeefdeadbeef",
      "sess_unknown_key",
      1
    );

    const result = await store.verify("sess_unknown_key");

    expect(result.ok).toBe(false);
    expect(result.errors.some((error) => error.includes("Unknown signing key"))).toBe(true);
  });
});
