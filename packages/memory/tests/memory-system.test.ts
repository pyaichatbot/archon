import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { AuditAppendInput } from "@archon/core";
import { EpisodicMemory, MemoryPolicyDeniedError, SemanticMemory, WorkingMemory } from "@archon/memory";

function auditSink() {
  const events: AuditAppendInput[] = [];
  return {
    events,
    emitter: {
      emit: (event: AuditAppendInput) => {
        events.push(event);
        return Promise.resolve();
      }
    }
  };
}

describe("WorkingMemory", () => {
  test("caps entries at 20 percent of context budget and clears on session end", () => {
    const memory = new WorkingMemory({ contextBudgetTokens: 100 });

    expect(memory.add("short useful fact")).toBe(true);
    expect(memory.add("x ".repeat(120))).toBe(false);
    expect(memory.tokenEstimate()).toBeLessThanOrEqual(20);

    memory.endSession();
    expect(memory.entries()).toEqual([]);
    expect(memory.tokenEstimate()).toBe(0);
  });
});

describe("SemanticMemory", () => {
  test("retrieves top-k within namespace and rejects mixed embedding dimensions", async () => {
    const audit = auditSink();
    const dbPath = join(await mkdtemp(join(tmpdir(), "archon-semantic-")), "memory.db");
    const memory = await SemanticMemory.create({
      dbPath,
      namespace: "project-a",
      embeddingModel: "test-embed",
      dimensions: 3,
      retentionDays: 30,
      auditEmitter: audit.emitter,
      sessionId: "sess_memory",
      actorId: "user-1",
      policy: { canWrite: () => true, canReadNamespace: (namespace) => namespace === "project-a" }
    });

    await memory.write({ id: "a", task: "docs", actor: "user-1", text: "alpha", embedding: [1, 0, 0] });
    await memory.write({ id: "b", task: "tests", actor: "user-1", text: "beta", embedding: [0, 1, 0] });

    await expect(
      memory.write({ id: "bad", task: "bad", actor: "user-1", text: "bad", embedding: [1, 2] })
    ).rejects.toThrow(/dimension/i);

    const results = await memory.search({ embedding: [0.9, 0.1, 0], topK: 1 });
    expect(results.map((result) => result.id)).toEqual(["a"]);

    await expect(memory.search({ embedding: [1, 0, 0], topK: 1, namespace: "project-b" })).rejects.toBeInstanceOf(
      MemoryPolicyDeniedError
    );
    expect(audit.events.map((event) => event.eventType)).toContain("memory_write");
    expect(audit.events.map((event) => event.eventType)).toContain("memory_read");
  });

  test("rejects mixed dimensions across instances in the same namespace", async () => {
    const dbPath = join(await mkdtemp(join(tmpdir(), "archon-semantic-dims-")), "memory.db");
    const policy = { canWrite: () => true, canReadNamespace: () => true };
    const first = await SemanticMemory.create({
      dbPath,
      namespace: "project-a",
      embeddingModel: "test-embed",
      dimensions: 3,
      retentionDays: 30,
      policy
    });
    await first.write({ id: "a", task: "docs", actor: "user-1", text: "alpha", embedding: [1, 0, 0] });

    const second = await SemanticMemory.create({
      dbPath,
      namespace: "project-a",
      embeddingModel: "test-embed",
      dimensions: 2,
      retentionDays: 30,
      policy
    });

    await expect(second.write({ id: "b", task: "docs", actor: "user-1", text: "beta", embedding: [1, 0] })).rejects.toThrow(/dimension/i);
  });

  test("semantic top-k retrieval is namespace-correct when other projects have closer vectors", async () => {
    const dbPath = join(await mkdtemp(join(tmpdir(), "archon-semantic-namespace-")), "memory.db");
    const policy = { canWrite: () => true, canReadNamespace: (namespace: string) => namespace === "project-a" };
    const projectA = await SemanticMemory.create({
      dbPath,
      namespace: "project-a",
      embeddingModel: "test-embed",
      dimensions: 2,
      retentionDays: 30,
      policy
    });
    const projectB = await SemanticMemory.create({
      dbPath,
      namespace: "project-b",
      embeddingModel: "test-embed",
      dimensions: 2,
      retentionDays: 30,
      policy: { canWrite: () => true, canReadNamespace: () => true }
    });

    for (let index = 0; index < 20; index += 1) {
      await projectB.write({ id: `b-${String(index)}`, task: "other", actor: "user-1", text: "other", embedding: [1, index / 1000] });
    }
    await projectA.write({ id: "a-only", task: "docs", actor: "user-1", text: "alpha", embedding: [0, 1] });

    expect((await projectA.search({ embedding: [1, 0], topK: 1 })).map((result) => result.id)).toEqual(["a-only"]);
  });

  test("policy-allowed cross-namespace semantic reads use the target namespace vector table", async () => {
    const dbPath = join(await mkdtemp(join(tmpdir(), "archon-semantic-cross-read-")), "memory.db");
    const projectA = await SemanticMemory.create({
      dbPath,
      namespace: "project-a",
      embeddingModel: "test-embed",
      dimensions: 2,
      retentionDays: 30,
      policy: { canWrite: () => true, canReadNamespace: () => true }
    });
    const projectB = await SemanticMemory.create({
      dbPath,
      namespace: "project-b",
      embeddingModel: "test-embed",
      dimensions: 2,
      retentionDays: 30,
      policy: { canWrite: () => true, canReadNamespace: () => true }
    });

    await projectA.write({ id: "a", task: "a", actor: "user-1", text: "alpha", embedding: [1, 0] });
    await projectB.write({ id: "b", task: "b", actor: "user-1", text: "beta", embedding: [0, 1] });

    const results = await projectA.search({ namespace: "project-b", embedding: [0, 1], topK: 1 });
    expect(results.map((result) => result.id)).toEqual(["b"]);
    expect(results[0]?.score).toBeGreaterThan(0.99);
  });

  test("purges expired semantic entries from row and vector storage", async () => {
    const dbPath = join(await mkdtemp(join(tmpdir(), "archon-semantic-retention-")), "memory.db");
    const now = new Date("2026-07-05T00:00:00.000Z");
    const memory = await SemanticMemory.create({
      dbPath,
      namespace: "project-a",
      embeddingModel: "test-embed",
      dimensions: 2,
      retentionDays: 1,
      now: () => now,
      policy: { canWrite: () => true, canReadNamespace: () => true }
    });

    await memory.write({
      id: "old",
      task: "old",
      actor: "user-1",
      text: "old",
      embedding: [1, 0],
      createdAt: new Date("2026-07-01T00:00:00.000Z")
    });
    await memory.write({ id: "new", task: "new", actor: "user-1", text: "new", embedding: [1, 0] });

    expect(memory.purgeExpired()).toBe(1);
    expect((await memory.search({ embedding: [1, 0], topK: 10 })).map((entry) => entry.id)).toEqual(["new"]);
  });
});

describe("EpisodicMemory", () => {
  test("searches by session, date, task, actor, and text with namespace isolation", async () => {
    const dbPath = join(await mkdtemp(join(tmpdir(), "archon-episodic-")), "memory.db");
    const memory = await EpisodicMemory.create({
      dbPath,
      namespace: "project-a",
      retentionDays: 30,
      policy: { canWrite: () => true, canReadNamespace: (namespace) => namespace === "project-a" }
    });

    await memory.write({
      id: "event-1",
      sessionId: "sess_1",
      task: "plan",
      actor: "alice",
      text: "created phase plan",
      occurredAt: new Date("2026-07-05T10:00:00.000Z")
    });
    await memory.write({
      id: "event-2",
      sessionId: "sess_2",
      task: "verify",
      actor: "bob",
      text: "ran tests",
      occurredAt: new Date("2026-07-06T10:00:00.000Z")
    });

    expect(await memory.search({ sessionId: "sess_1", query: "phase" })).toHaveLength(1);
    expect(await memory.search({ task: "verify", actor: "bob", from: new Date("2026-07-06T00:00:00.000Z") })).toHaveLength(1);
    await expect(memory.search({ namespace: "project-b", query: "phase" })).rejects.toBeInstanceOf(MemoryPolicyDeniedError);
  });
});
