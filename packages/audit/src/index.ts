import { etc as edEtc, getPublicKey as edGetPublicKey, sign as edSign, utils as edUtils, verify as edVerify } from "@noble/ed25519";
import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import type { AuditAppendInput, AuditEvent, AuditFilter, AuditStore, VerificationResult } from "@archon/core";

edEtc.sha512Sync = (...messages: Uint8Array[]): Uint8Array => {
  const hash = createHash("sha512");
  for (const message of messages) {
    hash.update(message);
  }
  return new Uint8Array(hash.digest());
};

export type SigningAlgorithm = "ed25519";

export interface Signer {
  readonly keyId: string;
  readonly alg: SigningAlgorithm;
  readonly publicKeyHex: string;
  sign(messageHex: string): string;
}

/**
 * Ed25519 signer for audit-event signatures.
 *
 * Local-mode groundwork only: the private key lives in process memory for the
 * lifetime of this instance. This is not the enterprise trust model — server
 * mode is expected to swap this for an HSM/KMS-backed signer (see ADR-004 and
 * SECURITY.md §4). Because a fresh instance mints a fresh key, a single audit
 * chain may legitimately carry more than one `key_id` across process restarts;
 * `verify()` resolves each event's public key independently by `key_id`.
 */
export class Ed25519Signer implements Signer {
  public readonly alg: SigningAlgorithm = "ed25519";
  public readonly keyId: string;
  public readonly publicKeyHex: string;

  private constructor(
    private readonly privateKey: Uint8Array,
    publicKey: Uint8Array
  ) {
    this.publicKeyHex = Buffer.from(publicKey).toString("hex");
    this.keyId = createHash("sha256").update(publicKey).digest("hex").slice(0, 16);
  }

  public static generate(): Ed25519Signer {
    const privateKey = edUtils.randomPrivateKey();
    const publicKey = edGetPublicKey(privateKey);
    return new Ed25519Signer(privateKey, publicKey);
  }

  public sign(messageHex: string): string {
    const signature = edSign(Buffer.from(messageHex, "hex"), this.privateKey);
    return Buffer.from(signature).toString("hex");
  }
}

export function verifyEd25519(publicKeyHex: string, messageHex: string, signatureHex: string): boolean {
  try {
    return edVerify(
      Buffer.from(signatureHex, "hex"),
      Buffer.from(messageHex, "hex"),
      Buffer.from(publicKeyHex, "hex")
    );
  } catch {
    return false;
  }
}

type SqlValue = string | number | null;
type StatementSync = {
  run(...values: SqlValue[]): void;
  all(...values: SqlValue[]): unknown[];
  get(...values: SqlValue[]): unknown;
};
type DatabaseSyncInstance = {
  exec(sql: string): void;
  prepare(sql: string): StatementSync;
};
type DatabaseSyncConstructor = new (path: string) => DatabaseSyncInstance;

interface AuditRow {
  id: string;
  session_id: string;
  seq: number;
  event_type: string;
  actor_id: string;
  trace_id: string | null;
  payload: string;
  prev_hash: string;
  hash: string;
  key_id: string;
  alg: "ed25519" | "ml-dsa-65";
  signature: string;
  timestamp: string;
}

export interface SQLiteAuditStoreOptions {
  signer?: Signer;
}

export class SQLiteAuditStore implements AuditStore {
  public static readonly GENESIS_HASH = "0".repeat(64);

  private readonly db: DatabaseSyncInstance;
  private readonly signer: Signer;

  public constructor(
    private readonly dbPath: string,
    options: SQLiteAuditStoreOptions = {}
  ) {
    const require = createRequire(import.meta.url);
    const sqlite = require("node:sqlite") as { DatabaseSync: DatabaseSyncConstructor };
    this.db = new sqlite.DatabaseSync(dbPath);
    this.signer = options.signer ?? Ed25519Signer.generate();
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS audit_events (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        event_type TEXT NOT NULL,
        actor_id TEXT NOT NULL,
        trace_id TEXT,
        payload TEXT NOT NULL,
        prev_hash TEXT NOT NULL,
        hash TEXT NOT NULL,
        key_id TEXT NOT NULL,
        alg TEXT NOT NULL,
        signature TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        UNIQUE(session_id, seq)
      );
      CREATE INDEX IF NOT EXISTS audit_events_session_seq_idx ON audit_events(session_id, seq);
      CREATE TABLE IF NOT EXISTS signing_keys (
        key_id TEXT PRIMARY KEY,
        alg TEXT NOT NULL,
        public_key TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);
    this.db
      .prepare(
        "INSERT OR IGNORE INTO signing_keys (key_id, alg, public_key, created_at) VALUES (?, ?, ?, ?)"
      )
      .run(this.signer.keyId, this.signer.alg, this.signer.publicKeyHex, new Date().toISOString());
  }

  public static async create(dbPath: string, options: SQLiteAuditStoreOptions = {}): Promise<SQLiteAuditStore> {
    await mkdir(dirname(dbPath), { recursive: true });
    return new SQLiteAuditStore(dbPath, options);
  }

  public append(event: AuditAppendInput): Promise<AuditEvent> {
    const latest = this.latestForSession(event.sessionId);
    const seq = latest ? latest.seq + 1 : 1;
    const prevHash = latest ? latest.hash : SQLiteAuditStore.GENESIS_HASH;
    const timestamp = event.timestamp.toISOString();
    const id = `audit_${event.sessionId}_${String(seq)}`;
    const payload = jsonSafe(event.payload) as Record<string, unknown>;
    const payloadJson = canonicalize(payload);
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
    const row: AuditRow = {
      id,
      session_id: event.sessionId,
      seq,
      event_type: event.eventType,
      actor_id: event.actorId,
      trace_id: event.traceId ?? null,
      payload: payloadJson,
      prev_hash: prevHash,
      hash,
      key_id: this.signer.keyId,
      alg: this.signer.alg,
      signature: this.signer.sign(hash),
      timestamp
    };

    this.db
      .prepare(
        `INSERT INTO audit_events
          (id, session_id, seq, event_type, actor_id, trace_id, payload, prev_hash, hash, key_id, alg, signature, timestamp)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(...rowValues(row));

    return Promise.resolve(toAuditEvent(row));
  }

  public query(filter: AuditFilter): Promise<AuditEvent[]> {
    const rows = filter.sessionId
      ? this.db
          .prepare("SELECT * FROM audit_events WHERE session_id = ? ORDER BY seq ASC")
          .all(filter.sessionId)
      : this.db.prepare("SELECT * FROM audit_events ORDER BY session_id ASC, seq ASC").all();
    return Promise.resolve(rows.map((row) => toAuditEvent(row as AuditRow)));
  }

  public async verify(sessionId: string): Promise<VerificationResult> {
    const events = await this.query({ sessionId });
    const errors: string[] = [];
    const keyIds = new Set<string>();
    let signaturesValid = true;
    let firstFailureSeq: number | undefined;
    let expectedPrevHash = SQLiteAuditStore.GENESIS_HASH;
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
        const publicKey = this.resolvePublicKey(event.keyId);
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

  private resolvePublicKey(keyId: string): string | undefined {
    const row = this.db.prepare("SELECT public_key FROM signing_keys WHERE key_id = ?").get(keyId) as
      | { public_key: string }
      | undefined;
    return row?.public_key;
  }

  private latestForSession(sessionId: string): AuditRow | null {
    const row = this.db
      .prepare("SELECT * FROM audit_events WHERE session_id = ? ORDER BY seq DESC LIMIT 1")
      .get(sessionId);
    return row ? (row as AuditRow) : null;
  }
}

function rowValues(row: AuditRow): SqlValue[] {
  return [
    row.id,
    row.session_id,
    row.seq,
    row.event_type,
    row.actor_id,
    row.trace_id,
    row.payload,
    row.prev_hash,
    row.hash,
    row.key_id,
    row.alg,
    row.signature,
    row.timestamp
  ];
}

function toAuditEvent(row: AuditRow): AuditEvent {
  return {
    id: row.id,
    sessionId: row.session_id,
    seq: row.seq,
    eventType: row.event_type as AuditEvent["eventType"],
    actorId: row.actor_id,
    ...(row.trace_id ? { traceId: row.trace_id } : {}),
    payload: JSON.parse(row.payload) as Record<string, unknown>,
    prevHash: row.prev_hash,
    hash: row.hash,
    keyId: row.key_id,
    alg: row.alg,
    signature: row.signature,
    timestamp: new Date(row.timestamp)
  };
}

function hashEvent(fields: {
  sessionId: string;
  seq: number;
  eventType: string;
  actorId: string;
  traceId: string | null;
  payload: Record<string, unknown>;
  prevHash: string;
  timestamp: string;
}): string {
  return createHash("sha256").update(canonicalize(fields)).digest("hex");
}

function canonicalize(value: unknown): string {
  if (value === undefined) {
    return "null";
  }
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalize(entry)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalize(record[key])}`)
    .join(",")}}`;
}

/**
 * Terminal-format replay renderer (W4-5). Renders prompts, policy decisions,
 * tool calls, and approvals from an audit chain in append order. HTML/JSON
 * replay formats are out of scope until Week 10.
 */
export function renderReplay(events: AuditEvent[]): string[] {
  return events.map((event) => {
    const prefix = `[${String(event.seq)}] ${event.timestamp.toISOString()}`;
    return `${prefix} ${renderReplayLine(event)}`;
  });
}

function displayValue(value: unknown, fallback = ""): string {
  if (value === undefined || value === null) {
    return fallback;
  }
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return canonicalize(value);
}

function renderReplayLine(event: AuditEvent): string {
  const payload = event.payload;
  switch (event.eventType) {
    case "session_start":
      return `SESSION_START ${event.actorId} workdir=${displayValue(payload.workdir)}`;
    case "session_end":
      return `SESSION_END ${event.actorId} status=${displayValue(payload.status)}`;
    case "llm_request":
      return `LLM_REQUEST  ${event.actorId} ${displayValue(payload.provider)}/${displayValue(payload.model)}: "${displayValue(payload.message)}"`;
    case "llm_response":
      return `LLM_RESPONSE ${event.actorId} ${displayValue(payload.provider)}/${displayValue(payload.model)}: "${displayValue(payload.content)}"`;
    case "policy_decision": {
      const decision = isRecord(payload.decision) ? payload.decision : {};
      return `POLICY      ${event.actorId} ${displayValue(payload.tool)} ring${displayValue(payload.ring)} -> ${displayValue(decision.decision)} (rule: ${displayValue(decision.matchedRuleId, "none")})`;
    }
    case "approval_requested":
      return `APPROVAL_REQ ${event.actorId} ${displayValue(payload.tool)}: ${displayValue(payload.description)}`;
    case "approval_granted":
      return `APPROVAL_OK ${event.actorId} ${displayValue(payload.tool)} approved by ${displayValue(payload.approverId)}`;
    case "approval_rejected":
      return `APPROVAL_NO ${event.actorId} ${displayValue(payload.tool)} rejected by ${displayValue(payload.approverId)}`;
    case "approval_timeout":
      return `APPROVAL_TO ${event.actorId} ${displayValue(payload.tool)} timed out`;
    case "tool_call_completed":
      return `TOOL_DONE   ${event.actorId} ${displayValue(payload.tool)} ring${displayValue(payload.ring)} ok`;
    case "tool_call_denied":
      return `TOOL_DENIED ${event.actorId} ${displayValue(payload.tool)} ${displayValue(payload.code)}: ${displayValue(payload.reason)}`;
    default:
      return `${event.eventType.toUpperCase()} ${event.actorId} ${canonicalize(payload)}`;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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
