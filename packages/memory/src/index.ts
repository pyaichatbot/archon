import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import type { AuditEmitter } from "@archon/core";

type SqlValue = string | number | null;
type StatementSync = {
  run(...values: SqlValue[]): { lastInsertRowid: number | bigint; changes: number };
  all(...values: SqlValue[]): unknown[];
  get(...values: SqlValue[]): unknown;
};
type DatabaseSyncInstance = {
  exec(sql: string): void;
  prepare(sql: string): StatementSync;
};
type DatabaseSyncConstructor = new (path: string) => DatabaseSyncInstance;
type LoadableDatabaseSyncConstructor = new (path: string, options: { allowExtension: boolean }) => DatabaseSyncInstance;

export interface MemoryPolicy {
  canWrite(namespace: string, text: string): boolean;
  canReadNamespace(namespace: string): boolean;
}

export class MemoryPolicyDeniedError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "MemoryPolicyDeniedError";
  }
}

export class MemoryDimensionError extends Error {
  public constructor(expected: number, actual: number) {
    super(`Embedding dimension mismatch: expected ${String(expected)}, got ${String(actual)}.`);
    this.name = "MemoryDimensionError";
  }
}

export interface WorkingMemoryOptions {
  contextBudgetTokens: number;
}

export class WorkingMemory {
  private readonly maxTokens: number;
  private readonly values: string[] = [];

  public constructor(options: WorkingMemoryOptions) {
    this.maxTokens = Math.floor(options.contextBudgetTokens * 0.2);
  }

  public add(value: string): boolean {
    const next = this.tokenEstimate() + estimateTokens(value);
    if (next > this.maxTokens) {
      return false;
    }
    this.values.push(value);
    return true;
  }

  public entries(): string[] {
    return [...this.values];
  }

  public tokenEstimate(): number {
    return this.values.reduce((total, value) => total + estimateTokens(value), 0);
  }

  public endSession(): void {
    this.values.length = 0;
  }
}

export interface SemanticMemoryOptions {
  dbPath: string;
  namespace: string;
  embeddingModel: string;
  dimensions: number;
  retentionDays: number;
  policy: MemoryPolicy;
  auditEmitter?: AuditEmitter;
  sessionId?: string;
  actorId?: string;
  now?: () => Date;
}

export interface SemanticWriteInput {
  id: string;
  task: string;
  actor: string;
  text: string;
  embedding: number[];
  createdAt?: Date;
}

export interface SemanticSearchInput {
  embedding: number[];
  topK: number;
  namespace?: string;
}

export interface SemanticSearchResult {
  id: string;
  text: string;
  task: string;
  actor: string;
  score: number;
}

interface SemanticRow {
  id: string;
  vector_rowid: number;
  namespace: string;
  embedding_model: string;
  dimensions: number;
  task: string;
  actor: string;
  text: string;
  created_at: string;
  expires_at: string;
}

export class SemanticMemory {
  private readonly db: DatabaseSyncInstance;
  private readonly now: () => Date;

  private constructor(private readonly options: SemanticMemoryOptions) {
    this.db = openDatabase(options.dbPath);
    this.now = options.now ?? (() => new Date());
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS semantic_namespace_dimensions (
        namespace TEXT NOT NULL,
        embedding_model TEXT NOT NULL,
        dimensions INTEGER NOT NULL,
        PRIMARY KEY (namespace, embedding_model)
      );
      CREATE TABLE IF NOT EXISTS semantic_memory (
        id TEXT NOT NULL,
        vector_rowid INTEGER NOT NULL,
        namespace TEXT NOT NULL,
        embedding_model TEXT NOT NULL,
        dimensions INTEGER NOT NULL,
        task TEXT NOT NULL,
        actor TEXT NOT NULL,
        text TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        PRIMARY KEY (namespace, id)
      );
      CREATE INDEX IF NOT EXISTS semantic_memory_namespace_idx ON semantic_memory(namespace, expires_at);
    `);
    this.db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS ${this.vectorTable()} USING vec0(embedding float[${String(options.dimensions)}])`);
  }

  public static async create(options: SemanticMemoryOptions): Promise<SemanticMemory> {
    await mkdir(dirname(options.dbPath), { recursive: true });
    return new SemanticMemory(options);
  }

  public async write(input: SemanticWriteInput): Promise<void> {
    this.assertCanWrite(input.text);
    this.assertDimensions(input.embedding);
    this.assertNamespaceDimensions();
    const createdAt = input.createdAt ?? this.now();
    const expiresAt = new Date(createdAt.getTime() + this.options.retentionDays * 86_400_000);
    const vectorInsert = this.db
      .prepare(`INSERT INTO ${this.vectorTable()} (embedding) VALUES (?)`)
      .run(JSON.stringify(input.embedding));
    const vectorRowid = Number(vectorInsert.lastInsertRowid);
    this.db
      .prepare(
        `INSERT INTO semantic_memory
          (id, vector_rowid, namespace, embedding_model, dimensions, task, actor, text, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        input.id,
        vectorRowid,
        this.options.namespace,
        this.options.embeddingModel,
        this.options.dimensions,
        input.task,
        input.actor,
        input.text,
        createdAt.toISOString(),
        expiresAt.toISOString()
      );
    await this.audit("memory_write", { memoryType: "semantic", namespace: this.options.namespace, id: input.id });
  }

  public async search(input: SemanticSearchInput): Promise<SemanticSearchResult[]> {
    const namespace = input.namespace ?? this.options.namespace;
    this.assertCanRead(namespace);
    this.assertDimensions(input.embedding);
    const vectorRows = this.db
      .prepare(
        `SELECT rowid, distance FROM ${this.vectorTable(namespace)}
         WHERE embedding MATCH ? AND k = ?
         ORDER BY distance ASC`
      )
      .all(JSON.stringify(input.embedding), Math.max(input.topK * 10, input.topK)) as Array<{ rowid: number; distance: number }>;
    const results: SemanticSearchResult[] = [];
    for (const vectorRow of vectorRows) {
      const row = this.db
        .prepare(
          `SELECT * FROM semantic_memory
           WHERE namespace = ? AND embedding_model = ? AND dimensions = ? AND expires_at > ? AND vector_rowid = ?`
        )
        .get(namespace, this.options.embeddingModel, this.options.dimensions, this.now().toISOString(), vectorRow.rowid) as
        | SemanticRow
        | undefined;
      if (row) {
        results.push({
          id: row.id,
          text: row.text,
          task: row.task,
          actor: row.actor,
          score: 1 / (1 + vectorRow.distance)
        });
      }
      if (results.length >= input.topK) {
        break;
      }
    }
    await this.audit("memory_read", { memoryType: "semantic", namespace, topK: input.topK, returned: results.length });
    return results;
  }

  public purgeExpired(): number {
    const expired = this.db
      .prepare(
        "SELECT vector_rowid FROM semantic_memory WHERE namespace = ? AND embedding_model = ? AND dimensions = ? AND expires_at <= ?"
      )
      .all(
        this.options.namespace,
        this.options.embeddingModel,
        this.options.dimensions,
        this.now().toISOString()
      ) as Array<{ vector_rowid: number }>;
    for (const row of expired) {
      this.db.prepare(`DELETE FROM ${this.vectorTable()} WHERE rowid = ?`).run(row.vector_rowid);
    }
    this.db
      .prepare("DELETE FROM semantic_memory WHERE namespace = ? AND embedding_model = ? AND dimensions = ? AND expires_at <= ?")
      .run(this.options.namespace, this.options.embeddingModel, this.options.dimensions, this.now().toISOString());
    return expired.length;
  }

  private assertDimensions(embedding: number[]): void {
    if (embedding.length !== this.options.dimensions) {
      throw new MemoryDimensionError(this.options.dimensions, embedding.length);
    }
  }

  private assertCanWrite(text: string): void {
    if (!this.options.policy.canWrite(this.options.namespace, text)) {
      throw new MemoryPolicyDeniedError(`Memory write denied for namespace ${this.options.namespace}.`);
    }
  }

  private assertNamespaceDimensions(): void {
    this.db
      .prepare(
        "INSERT OR IGNORE INTO semantic_namespace_dimensions (namespace, embedding_model, dimensions) VALUES (?, ?, ?)"
      )
      .run(this.options.namespace, this.options.embeddingModel, this.options.dimensions);
    const row = this.db
      .prepare("SELECT dimensions FROM semantic_namespace_dimensions WHERE namespace = ? AND embedding_model = ?")
      .get(this.options.namespace, this.options.embeddingModel) as { dimensions: number } | undefined;
    if (!row || row.dimensions !== this.options.dimensions) {
      throw new MemoryDimensionError(row?.dimensions ?? this.options.dimensions, this.options.dimensions);
    }
  }

  private assertCanRead(namespace: string): void {
    if (!this.options.policy.canReadNamespace(namespace)) {
      throw new MemoryPolicyDeniedError(`Memory read denied for namespace ${namespace}.`);
    }
  }

  private vectorTable(namespace = this.options.namespace): string {
    return semanticVectorTable(namespace, this.options.embeddingModel, this.options.dimensions);
  }

  private async audit(eventType: "memory_read" | "memory_write", payload: Record<string, unknown>): Promise<void> {
    if (!this.options.auditEmitter || !this.options.sessionId || !this.options.actorId) {
      return;
    }
    await this.options.auditEmitter.emit({
      sessionId: this.options.sessionId,
      eventType,
      actorId: this.options.actorId,
      payload,
      timestamp: this.now()
    });
  }
}

export interface EpisodicMemoryOptions {
  dbPath: string;
  namespace: string;
  retentionDays: number;
  policy: MemoryPolicy;
  auditEmitter?: AuditEmitter;
  sessionId?: string;
  actorId?: string;
  now?: () => Date;
}

export interface EpisodicWriteInput {
  id: string;
  sessionId: string;
  task: string;
  actor: string;
  text: string;
  occurredAt?: Date;
}

export interface EpisodicSearchInput {
  namespace?: string;
  sessionId?: string;
  task?: string;
  actor?: string;
  query?: string;
  from?: Date;
  to?: Date;
}

export interface EpisodicSearchResult {
  id: string;
  sessionId: string;
  task: string;
  actor: string;
  text: string;
  occurredAt: Date;
}

interface EpisodicRow {
  id: string;
  session_id: string;
  task: string;
  actor: string;
  text: string;
  occurred_at: string;
}

export class EpisodicMemory {
  private readonly db: DatabaseSyncInstance;
  private readonly now: () => Date;

  private constructor(private readonly options: EpisodicMemoryOptions) {
    this.db = openDatabase(options.dbPath);
    this.now = options.now ?? (() => new Date());
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS episodic_memory (
        id TEXT NOT NULL,
        namespace TEXT NOT NULL,
        session_id TEXT NOT NULL,
        task TEXT NOT NULL,
        actor TEXT NOT NULL,
        text TEXT NOT NULL,
        occurred_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        PRIMARY KEY (namespace, id)
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS episodic_memory_fts USING fts5(namespace, id, text);
      CREATE INDEX IF NOT EXISTS episodic_memory_lookup_idx ON episodic_memory(namespace, session_id, task, actor, occurred_at);
    `);
  }

  public static async create(options: EpisodicMemoryOptions): Promise<EpisodicMemory> {
    await mkdir(dirname(options.dbPath), { recursive: true });
    return new EpisodicMemory(options);
  }

  public async write(input: EpisodicWriteInput): Promise<void> {
    if (!this.options.policy.canWrite(this.options.namespace, input.text)) {
      throw new MemoryPolicyDeniedError(`Memory write denied for namespace ${this.options.namespace}.`);
    }
    const occurredAt = input.occurredAt ?? this.now();
    const expiresAt = new Date(occurredAt.getTime() + this.options.retentionDays * 86_400_000);
    this.db
      .prepare(
        `INSERT INTO episodic_memory
          (id, namespace, session_id, task, actor, text, occurred_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        input.id,
        this.options.namespace,
        input.sessionId,
        input.task,
        input.actor,
        input.text,
        occurredAt.toISOString(),
        expiresAt.toISOString()
      );
    this.db.prepare("INSERT INTO episodic_memory_fts (namespace, id, text) VALUES (?, ?, ?)").run(
      this.options.namespace,
      input.id,
      input.text
    );
    await this.audit("memory_write", { memoryType: "episodic", namespace: this.options.namespace, id: input.id });
  }

  public async search(input: EpisodicSearchInput): Promise<EpisodicSearchResult[]> {
    const namespace = input.namespace ?? this.options.namespace;
    if (!this.options.policy.canReadNamespace(namespace)) {
      throw new MemoryPolicyDeniedError(`Memory read denied for namespace ${namespace}.`);
    }
    const clauses = ["namespace = ?", "expires_at > ?"];
    const values: SqlValue[] = [namespace, this.now().toISOString()];
    if (input.sessionId) {
      clauses.push("session_id = ?");
      values.push(input.sessionId);
    }
    if (input.task) {
      clauses.push("task = ?");
      values.push(input.task);
    }
    if (input.actor) {
      clauses.push("actor = ?");
      values.push(input.actor);
    }
    if (input.from) {
      clauses.push("occurred_at >= ?");
      values.push(input.from.toISOString());
    }
    if (input.to) {
      clauses.push("occurred_at <= ?");
      values.push(input.to.toISOString());
    }
    if (input.query) {
      clauses.push("id IN (SELECT id FROM episodic_memory_fts WHERE namespace = ? AND text MATCH ?)");
      values.push(namespace, input.query);
    }
    const rows = this.db
      .prepare(`SELECT id, session_id, task, actor, text, occurred_at FROM episodic_memory WHERE ${clauses.join(" AND ")} ORDER BY occurred_at DESC`)
      .all(...values) as EpisodicRow[];
    await this.audit("memory_read", { memoryType: "episodic", namespace, returned: rows.length });
    return rows.map((row) => ({
      id: row.id,
      sessionId: row.session_id,
      task: row.task,
      actor: row.actor,
      text: row.text,
      occurredAt: new Date(row.occurred_at)
    }));
  }

  public purgeExpired(): number {
    const expired = this.db
      .prepare("SELECT id FROM episodic_memory WHERE namespace = ? AND expires_at <= ?")
      .all(this.options.namespace, this.now().toISOString()) as Array<{ id: string }>;
    for (const row of expired) {
      this.db.prepare("DELETE FROM episodic_memory_fts WHERE namespace = ? AND id = ?").run(this.options.namespace, row.id);
    }
    this.db
      .prepare("DELETE FROM episodic_memory WHERE namespace = ? AND expires_at <= ?")
      .run(this.options.namespace, this.now().toISOString());
    return expired.length;
  }

  private async audit(eventType: "memory_read" | "memory_write", payload: Record<string, unknown>): Promise<void> {
    if (!this.options.auditEmitter || !this.options.sessionId || !this.options.actorId) {
      return;
    }
    await this.options.auditEmitter.emit({
      sessionId: this.options.sessionId,
      eventType,
      actorId: this.options.actorId,
      payload,
      timestamp: this.now()
    });
  }
}

function openDatabase(path: string): DatabaseSyncInstance {
  const require = createRequire(import.meta.url);
  const sqlite = require("node:sqlite") as { DatabaseSync: DatabaseSyncConstructor & LoadableDatabaseSyncConstructor };
  const sqliteVec = require("sqlite-vec") as { load(database: DatabaseSyncInstance): void };
  const db = new sqlite.DatabaseSync(path, { allowExtension: true });
  sqliteVec.load(db);
  return db;
}

function estimateTokens(value: string): number {
  return Math.max(1, Math.ceil(value.length / 4));
}

function semanticVectorTable(namespace: string, embeddingModel: string, dimensions: number): string {
  if (!Number.isInteger(dimensions) || dimensions <= 0 || dimensions > 4096) {
    throw new MemoryDimensionError(1, dimensions);
  }
  const hash = createHash("sha256").update(`${namespace}:${embeddingModel}:${String(dimensions)}`).digest("hex").slice(0, 16);
  return `semantic_memory_vec_${hash}`;
}
