import type { AuditAppendInput, AuditEvent, AuditFilter, AuditStore, VerificationResult } from "@archon/core";
import { hashEvent } from "./hashChain.js";
import { Ed25519Signer, verifyEd25519, type Signer } from "./signing.js";

/**
 * Minimal shape both `pg.Pool`/`pg.Client` and `@electric-sql/pglite` satisfy,
 * so production code can run against real Postgres while tests exercise the
 * same SQL against an embedded engine without a network dependency (W12-4).
 */
export interface PgQueryable {
  query(text: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
}

export interface PostgresAuditStoreOptions {
  signer?: Signer;
  /**
   * Least-privilege role the application connects as. UPDATE/DELETE are
   * revoked from this role so a compromised or buggy application process
   * cannot rewrite history (TECH-SPEC §4). A superuser/table owner can still
   * bypass GRANT/REVOKE — see the BEFORE UPDATE/DELETE trigger below for the
   * second, privilege-independent layer, and treat "who can log in as
   * owner/superuser" as an operational control outside this class's scope.
   */
  appRole?: string;
}

const DEFAULT_APP_ROLE = "archon_app";

interface AuditRow {
  id: string;
  session_id: string;
  seq: number;
  event_type: string;
  actor_id: string;
  trace_id: string | null;
  payload: string | Record<string, unknown>;
  prev_hash: string;
  hash: string;
  key_id: string;
  alg: "ed25519" | "ml-dsa-65";
  signature: string;
  timestamp: string | Date;
}

export class PostgresAuditStore implements AuditStore {
  public static readonly GENESIS_HASH = "0".repeat(64);

  private constructor(
    private readonly db: PgQueryable,
    private signer: Signer
  ) {}

  /**
   * Idempotent bootstrap: creates the append-only, monthly-partitioned audit
   * table plus the privilege and trigger-based immutability guarantees. Safe
   * to call on every process start.
   */
  public static async create(db: PgQueryable, options: PostgresAuditStoreOptions = {}): Promise<PostgresAuditStore> {
    const signer = options.signer ?? Ed25519Signer.generate();
    const appRole = options.appRole ?? DEFAULT_APP_ROLE;

    await db.query(`
      CREATE TABLE IF NOT EXISTS audit_events (
        id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        event_type TEXT NOT NULL,
        actor_id TEXT NOT NULL,
        trace_id TEXT,
        payload JSONB NOT NULL,
        prev_hash TEXT NOT NULL,
        hash TEXT NOT NULL,
        key_id TEXT NOT NULL,
        alg TEXT NOT NULL,
        signature TEXT NOT NULL,
        timestamp TIMESTAMPTZ NOT NULL,
        PRIMARY KEY (session_id, seq, timestamp)
      ) PARTITION BY RANGE (timestamp);
    `);
    await db.query(`CREATE INDEX IF NOT EXISTS audit_events_session_seq_idx ON audit_events (session_id, seq);`);
    await db.query(`
      CREATE TABLE IF NOT EXISTS signing_keys (
        key_id TEXT PRIMARY KEY,
        alg TEXT NOT NULL,
        public_key TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL
      );
    `);
    await db.query(
      `INSERT INTO signing_keys (key_id, alg, public_key, created_at)
       VALUES ($1, $2, $3, now())
       ON CONFLICT (key_id) DO NOTHING;`,
      [signer.keyId, signer.alg, signer.publicKeyHex]
    );

    await ensurePartitionForMonth(db, new Date());
    await ensurePartitionForMonth(db, addMonths(new Date(), 1));

    await db.query(`
      CREATE OR REPLACE FUNCTION archon_audit_events_immutable() RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION 'audit_events is append-only: % is not permitted', TG_OP;
      END;
      $$ LANGUAGE plpgsql;
    `);
    await db.query(`DROP TRIGGER IF EXISTS archon_audit_events_no_mutation ON audit_events;`);
    await db.query(`
      CREATE TRIGGER archon_audit_events_no_mutation
      BEFORE UPDATE OR DELETE ON audit_events
      FOR EACH ROW EXECUTE FUNCTION archon_audit_events_immutable();
    `);

    await grantLeastPrivilege(db, appRole);

    return new PostgresAuditStore(db, signer);
  }

  public async append(event: AuditAppendInput): Promise<AuditEvent> {
    await ensurePartitionForMonth(this.db, event.timestamp);
    const latest = await this.latestForSession(event.sessionId);
    const seq = latest ? latest.seq + 1 : 1;
    const prevHash = latest ? latest.hash : PostgresAuditStore.GENESIS_HASH;
    const timestamp = event.timestamp.toISOString();
    const id = `audit_${event.sessionId}_${String(seq)}`;
    const payload = jsonSafe(event.payload) as Record<string, unknown>;
    const hash = hashEvent({
      sessionId: event.sessionId,
      seq,
      eventType: event.eventType,
      actorId: event.actorId,
      traceId: event.traceId ?? null,
      payload,
      prevHash,
      timestamp
    });
    const signature = this.signer.sign(hash);

    await this.db.query(
      `INSERT INTO audit_events
        (id, session_id, seq, event_type, actor_id, trace_id, payload, prev_hash, hash, key_id, alg, signature, timestamp)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [
        id,
        event.sessionId,
        seq,
        event.eventType,
        event.actorId,
        event.traceId ?? null,
        JSON.stringify(payload),
        prevHash,
        hash,
        this.signer.keyId,
        this.signer.alg,
        signature,
        timestamp
      ]
    );

    return {
      id,
      sessionId: event.sessionId,
      seq,
      eventType: event.eventType,
      actorId: event.actorId,
      ...(event.traceId ? { traceId: event.traceId } : {}),
      payload,
      prevHash,
      hash,
      keyId: this.signer.keyId,
      alg: this.signer.alg,
      signature,
      timestamp: event.timestamp
    };
  }

  public async query(filter: AuditFilter): Promise<AuditEvent[]> {
    const result = filter.sessionId
      ? await this.db.query("SELECT * FROM audit_events WHERE session_id = $1 ORDER BY seq ASC", [filter.sessionId])
      : await this.db.query("SELECT * FROM audit_events ORDER BY session_id ASC, seq ASC");
    return (result.rows as unknown as AuditRow[]).map(toAuditEvent);
  }

  public async verify(sessionId: string): Promise<VerificationResult> {
    const events = await this.query({ sessionId });
    const errors: string[] = [];
    const keyIds = new Set<string>();
    let signaturesValid = true;
    let firstFailureSeq: number | undefined;
    let expectedPrevHash = PostgresAuditStore.GENESIS_HASH;
    let expectedSeq = 1;

    const recordFailure = (message: string, seq: number): void => {
      errors.push(message);
      firstFailureSeq ??= seq;
    };

    for (const event of events) {
      keyIds.add(event.keyId);
      if (event.seq !== expectedSeq) {
        recordFailure(`Expected seq ${String(expectedSeq)}, found ${String(event.seq)}`, event.seq);
      }
      if (event.prevHash !== expectedPrevHash) {
        recordFailure(`Expected prevHash ${expectedPrevHash}, found ${event.prevHash} at seq ${String(event.seq)}`, event.seq);
      }
      const recomputed = hashEvent({
        sessionId: event.sessionId,
        seq: event.seq,
        eventType: event.eventType,
        actorId: event.actorId,
        traceId: event.traceId ?? null,
        payload: event.payload,
        prevHash: event.prevHash,
        timestamp: event.timestamp.toISOString()
      });
      if (event.hash !== recomputed) {
        recordFailure(`Hash mismatch at seq ${String(event.seq)}`, event.seq);
        signaturesValid = false;
      } else {
        const publicKey = await this.resolvePublicKey(event.keyId);
        if (!publicKey) {
          recordFailure(`Unknown signing key ${event.keyId} at seq ${String(event.seq)}`, event.seq);
          signaturesValid = false;
        } else if (!verifyEd25519(publicKey, event.hash, event.signature)) {
          recordFailure(`Invalid signature at seq ${String(event.seq)}`, event.seq);
          signaturesValid = false;
        }
      }
      expectedPrevHash = event.hash;
      expectedSeq += 1;
    }

    return {
      ok: errors.length === 0,
      errors,
      eventsVerified: events.length,
      signaturesValid,
      keyIds: [...keyIds],
      ...(firstFailureSeq === undefined ? {} : { firstFailureSeq })
    };
  }

  private async resolvePublicKey(keyId: string): Promise<string | undefined> {
    const result = await this.db.query("SELECT public_key FROM signing_keys WHERE key_id = $1", [keyId]);
    const row = result.rows[0] as unknown as { public_key: string } | undefined;
    return row?.public_key;
  }

  public async resolvePublicKeyForExport(keyId: string): Promise<string> {
    const publicKey = await this.resolvePublicKey(keyId);
    if (!publicKey) {
      throw new Error(`Unknown signing key ${keyId}`);
    }
    return publicKey;
  }

  public async rotateSignerForExport(nextSigner: Signer): Promise<void> {
    this.signer = nextSigner;
    await this.db.query(
      `INSERT INTO signing_keys (key_id, alg, public_key, created_at)
       VALUES ($1, $2, $3, now())
       ON CONFLICT (key_id) DO NOTHING;`,
      [nextSigner.keyId, nextSigner.alg, nextSigner.publicKeyHex]
    );
  }

  private async latestForSession(sessionId: string): Promise<AuditRow | undefined> {
    const result = await this.db.query("SELECT * FROM audit_events WHERE session_id = $1 ORDER BY seq DESC LIMIT 1", [
      sessionId
    ]);
    return result.rows[0] as unknown as AuditRow | undefined;
  }
}

/** Creates the monthly partition covering `date` if it does not already exist. */
async function ensurePartitionForMonth(db: PgQueryable, date: Date): Promise<void> {
  const start = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
  const end = addMonths(start, 1);
  const suffix = `${String(start.getUTCFullYear())}_${String(start.getUTCMonth() + 1).padStart(2, "0")}`;
  await db.query(
    `CREATE TABLE IF NOT EXISTS audit_events_${suffix} PARTITION OF audit_events
     FOR VALUES FROM ('${start.toISOString()}') TO ('${end.toISOString()}');`
  );
}

function addMonths(date: Date, months: number): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1));
}

/**
 * Grants the app role only what it needs (SELECT/INSERT) and explicitly
 * revokes UPDATE/DELETE. Wrapped defensively: some embedded/test Postgres
 * engines don't implement the full multi-role login model, in which case the
 * BEFORE trigger installed in `create()` remains the enforcement layer.
 */
async function grantLeastPrivilege(db: PgQueryable, appRole: string): Promise<void> {
  try {
    await db.query(
      `DO $$
       BEGIN
         IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = '${appRole}') THEN
           CREATE ROLE ${appRole} LOGIN;
         END IF;
       END
       $$;`
    );
    await db.query(`GRANT SELECT, INSERT ON audit_events TO ${appRole};`);
    await db.query(`REVOKE UPDATE, DELETE ON audit_events FROM ${appRole};`);
  } catch {
    // Role/grant model unsupported by this engine; the immutability trigger
    // still enforces append-only regardless of the connecting role.
  }
}

function toAuditEvent(row: AuditRow): AuditEvent {
  const payload = typeof row.payload === "string" ? (JSON.parse(row.payload) as Record<string, unknown>) : row.payload;
  const timestamp = row.timestamp instanceof Date ? row.timestamp : new Date(row.timestamp);
  return {
    id: row.id,
    sessionId: row.session_id,
    seq: row.seq,
    eventType: row.event_type as AuditEvent["eventType"],
    actorId: row.actor_id,
    ...(row.trace_id ? { traceId: row.trace_id } : {}),
    payload,
    prevHash: row.prev_hash,
    hash: row.hash,
    keyId: row.key_id,
    alg: row.alg,
    signature: row.signature,
    timestamp
  };
}

function jsonSafe(value: unknown): unknown {
  if (value === undefined) {
    return null;
  }
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((entry) => jsonSafe(entry));
  }
  const source = value as Record<string, unknown>;
  return Object.fromEntries(Object.entries(source).map(([key, entry]) => [key, jsonSafe(entry)]));
}
