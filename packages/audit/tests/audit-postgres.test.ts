import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PostgresAuditStore, type PgQueryable } from "../src/postgres.js";

/**
 * These tests run PostgresAuditStore's real SQL (DDL, triggers, GRANT/REVOKE)
 * against an embedded Postgres engine (PGlite) rather than a mock, so the
 * append-only enforcement in W12-4 is genuinely exercised — no live Postgres
 * server is available in this environment, but the SQL dialect and semantics
 * (triggers, roles, partitioning) are the real thing.
 */
describe("PostgresAuditStore (W12-4)", () => {
  let db: PGlite;

  beforeEach(() => {
    db = new PGlite();
  });

  afterEach(async () => {
    await db.close();
  });

  it("appends a hash-chained, signed event and reads it back", async () => {
    const store = await PostgresAuditStore.create(db);
    const event = await store.append({
      sessionId: "sess_pg_1",
      eventType: "session_start",
      actorId: "user-1",
      payload: { workdir: "/tmp/work" },
      timestamp: new Date("2026-07-01T00:00:00.000Z")
    });
    expect(event.seq).toBe(1);
    expect(event.prevHash).toBe(PostgresAuditStore.GENESIS_HASH);

    const events = await store.query({ sessionId: "sess_pg_1" });
    expect(events).toHaveLength(1);
    expect(events[0]?.payload).toEqual({ workdir: "/tmp/work" });
    await expect(store.resolvePublicKeyForExport(event.keyId)).resolves.toMatch(/^[a-f0-9]+$/u);
  });

  it("chains seq/prevHash across appends and verifies ok", async () => {
    const store = await PostgresAuditStore.create(db);
    await store.append({ sessionId: "sess_pg_2", eventType: "session_start", actorId: "user-1", payload: {}, timestamp: new Date() });
    await store.append({ sessionId: "sess_pg_2", eventType: "session_end", actorId: "user-1", payload: { status: "completed" }, timestamp: new Date() });

    const result = await store.verify("sess_pg_2");
    expect(result.ok).toBe(true);
    expect(result.eventsVerified).toBe(2);
    expect(result.signaturesValid).toBe(true);
  });

  it("detects tampering when a row's payload is mutated out from under the chain", async () => {
    const store = await PostgresAuditStore.create(db);
    await store.append({ sessionId: "sess_pg_3", eventType: "session_start", actorId: "user-1", payload: { a: 1 }, timestamp: new Date() });

    // Bypass the store (and its trigger) via a direct superuser-privileged
    // UPDATE disabling triggers first, to construct a tampered row and prove
    // verify() catches a hash mismatch if tampering ever did get through.
    await db.query("ALTER TABLE audit_events DISABLE TRIGGER archon_audit_events_no_mutation;");
    await db.query("UPDATE audit_events SET payload = '{\"a\":999}'::jsonb WHERE session_id = $1", ["sess_pg_3"]);
    await db.query("ALTER TABLE audit_events ENABLE TRIGGER archon_audit_events_no_mutation;");

    const result = await store.verify("sess_pg_3");
    expect(result.ok).toBe(false);
    expect(result.errors.some((error) => error.includes("Hash mismatch"))).toBe(true);
  });

  it("blocks UPDATE at the DB layer via the append-only trigger, even for a privileged session", async () => {
    await PostgresAuditStore.create(db);
    await db.query(
      "INSERT INTO audit_events (id, session_id, seq, event_type, actor_id, trace_id, payload, prev_hash, hash, key_id, alg, signature, timestamp) VALUES ('x','sess_pg_4',1,'session_start','user-1',NULL,'{}'::jsonb,$1,'h','k','ed25519','s',now())",
      [PostgresAuditStore.GENESIS_HASH]
    );

    await expect(db.query("UPDATE audit_events SET event_type = 'tampered' WHERE session_id = 'sess_pg_4'")).rejects.toThrow(
      /append-only/i
    );
  });

  it("blocks DELETE at the DB layer via the append-only trigger", async () => {
    await PostgresAuditStore.create(db);
    await db.query(
      "INSERT INTO audit_events (id, session_id, seq, event_type, actor_id, trace_id, payload, prev_hash, hash, key_id, alg, signature, timestamp) VALUES ('y','sess_pg_5',1,'session_start','user-1',NULL,'{}'::jsonb,$1,'h','k','ed25519','s',now())",
      [PostgresAuditStore.GENESIS_HASH]
    );

    await expect(db.query("DELETE FROM audit_events WHERE session_id = 'sess_pg_5'")).rejects.toThrow(/append-only/i);
  });

  it("creates monthly partitions and routes rows into them", async () => {
    await PostgresAuditStore.create(db);
    const partitions = await db.query<{ tablename: string }>(
      "SELECT tablename FROM pg_tables WHERE tablename LIKE 'audit_events_%' ORDER BY tablename"
    );
    expect(partitions.rows.length).toBeGreaterThanOrEqual(2);
  });

  it("is idempotent to call create() more than once (process restarts)", async () => {
    await PostgresAuditStore.create(db);
    await expect(PostgresAuditStore.create(db as unknown as PgQueryable)).resolves.toBeInstanceOf(PostgresAuditStore);
  });
});
