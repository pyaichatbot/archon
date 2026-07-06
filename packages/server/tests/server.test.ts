import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SQLiteAuditStore } from "@archon/audit";
import type { AuditStore } from "@archon/core";
import { RedisPolicyCache, type PolicyBundle, type PolicyCacheClient } from "@archon/policy";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildServer, QueuedApprovalGate, SessionEventBus } from "../src/index.js";

describe("@archon/server REST API (W12-1)", () => {
  let dir: string;
  let auditDb: string;
  let auditStore: AuditStore;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "archon-server-"));
    auditDb = join(dir, "audit.db");
    auditStore = await SQLiteAuditStore.create(auditDb);
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("reports liveness on /healthz", async () => {
    const app = buildServer({ auditStore });
    const response = await app.inject({ method: "GET", url: "/healthz" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "ok" });
    await app.close();
  });

  it("reports readiness as ok when the audit store is reachable", async () => {
    const app = buildServer({ auditStore });
    const response = await app.inject({ method: "GET", url: "/readyz" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "ready", checks: { auditStore: "ok" } });
    await app.close();
  });

  it("fails closed on /readyz when a dependency is unreachable (W12-5)", async () => {
    const brokenStore: AuditStore = {
      append: auditStore.append.bind(auditStore),
      query: () => Promise.reject(new Error("connection refused")),
      verify: auditStore.verify.bind(auditStore)
    };
    const app = buildServer({ auditStore: brokenStore });
    const response = await app.inject({ method: "GET", url: "/readyz" });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ status: "not_ready", checks: { auditStore: "unreachable" } });
    await app.close();
  });

  it("publishes an OpenAPI document (W12-1)", async () => {
    const app = buildServer({ auditStore });
    const response = await app.inject({ method: "GET", url: "/api/v1/openapi.json" });
    expect(response.statusCode).toBe(200);
    const doc = response.json<{ openapi: string; paths: Record<string, unknown> }>();
    expect(doc.openapi).toBe("3.0.3");
    expect(doc.paths["/api/v1/sessions"]).toBeDefined();
    expect(doc.paths["/api/v1/audit"]).toBeDefined();
    expect(doc.paths["/api/v1/approvals"]).toBeDefined();
    expect(doc.paths["/api/v1/policy/eval"]).toBeDefined();
    await app.close();
  });

  it("reports Redis policy cache health when a cache is configured (W16-3)", async () => {
    const values = new Map<string, string>();
    const client: PolicyCacheClient = {
      get: async (key) => {
        await Promise.resolve();
        return values.get(key) ?? null;
      },
      set: async (key, value) => {
        await Promise.resolve();
        values.set(key, value);
        return "OK";
      }
    };
    const app = buildServer({ auditStore, policyCache: new RedisPolicyCache(client, 60) });

    const response = await app.inject({ method: "GET", url: "/api/v1/policy/cache/health" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "ok" });
    await app.close();
  });

  it("fails closed on policy cache health when Redis cache is not configured (W16-3)", async () => {
    const app = buildServer({ auditStore });

    const response = await app.inject({ method: "GET", url: "/api/v1/policy/cache/health" });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ status: "disabled" });
    await app.close();
  });

  it("creates and fetches a session via REST", async () => {
    const app = buildServer({ auditStore });
    const created = await app.inject({
      method: "POST",
      url: "/api/v1/sessions",
      payload: {
        agentId: "coding-v1",
        userId: "user-1",
        workdir: dir,
        model: { gateway: "litellm", provider: "anthropic", model: "test-model", maxTokens: 100, temperature: 0, contextBudgetFraction: 0.5 },
        tools: { allowed: ["file_read"] },
        approvals: { mode: "manual" }
      }
    });
    expect(created.statusCode).toBe(201);
    const session = created.json<{ id: string; status: string }>();
    expect(session.status).toBe("created");

    const fetched = await app.inject({ method: "GET", url: `/api/v1/sessions/${session.id}` });
    expect(fetched.statusCode).toBe(200);
    expect(fetched.json<{ id: string }>().id).toBe(session.id);

    const auditEvents = await app.inject({ method: "GET", url: `/api/v1/audit?sessionId=${session.id}` });
    expect(auditEvents.statusCode).toBe(200);
    const events = auditEvents.json<Array<{ eventType: string; payload: { agentId?: string } }>>();
    expect(events.some((event) => event.eventType === "session_start")).toBe(true);
    // W13-5: every audit record should be able to show both user and agent
    // identity — session_start already has the agentId available from the
    // incoming SessionConfig, so it must not be silently dropped.
    const sessionStart = events.find((event) => event.eventType === "session_start");
    expect(sessionStart?.payload.agentId).toBe("coding-v1");
    await app.close();
  });

  it("returns 404 for an unknown session", async () => {
    const app = buildServer({ auditStore });
    const response = await app.inject({ method: "GET", url: "/api/v1/sessions/nope" });
    expect(response.statusCode).toBe(404);
    await app.close();
  });

  it("verifies audit chain integrity over REST", async () => {
    await auditStore.append({ sessionId: "sess_x", eventType: "session_start", actorId: "user-1", payload: {}, timestamp: new Date() });
    const app = buildServer({ auditStore });
    const response = await app.inject({ method: "GET", url: "/api/v1/audit/sess_x/verify" });
    expect(response.statusCode).toBe(200);
    expect(response.json<{ ok: boolean }>().ok).toBe(true);
    await app.close();
  });

  it("evaluates policy over REST (fail-closed default deny)", async () => {
    const policy: PolicyBundle = { version: 1, rules: [{ id: "allow-read", effect: "allow", reason: "reads ok", match: { categories: ["read"] } }] };
    const app = buildServer({ auditStore, policy });
    const allowed = await app.inject({
      method: "POST",
      url: "/api/v1/policy/eval",
      payload: { toolName: "file_read", category: "read", ring: 3, params: {}, workdir: dir }
    });
    expect(allowed.json<{ decision: string }>().decision).toBe("allow");

    const denied = await app.inject({
      method: "POST",
      url: "/api/v1/policy/eval",
      payload: { toolName: "bash", category: "exec", ring: 1, params: {}, workdir: dir }
    });
    expect(denied.json<{ decision: string }>().decision).not.toBe("allow");
    await app.close();
  });

  it("lists and decides pending approvals over REST (P0-4)", async () => {
    const approvalGate = new QueuedApprovalGate();
    const app = buildServer({ auditStore, approvalGate });

    const pending = approvalGate.request({
      sessionId: "sess_1",
      actionId: "action_1",
      toolName: "file_write",
      description: "Write foo.txt",
      diff: "--- a\n+++ b\n",
      policyDecisionId: "pd_1"
    });

    const list = await app.inject({ method: "GET", url: "/api/v1/approvals" });
    expect(list.statusCode).toBe(200);
    const items = list.json<Array<{ actionId: string }>>();
    expect(items.map((entry) => entry.actionId)).toContain("action_1");

    const decide = await app.inject({
      method: "POST",
      url: "/api/v1/approvals/action_1/decision",
      payload: { decision: "approve", approverId: "lead-1" }
    });
    expect(decide.statusCode).toBe(200);

    const result = await pending;
    expect(result.status).toBe("approved");
    expect(result.approverId).toBe("lead-1");
    await app.close();
  });

  it("404s when deciding an unknown approval action", async () => {
    const app = buildServer({ auditStore });
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/approvals/unknown-action/decision",
      payload: { decision: "approve", approverId: "lead-1" }
    });
    expect(response.statusCode).toBe(404);
    await app.close();
  });
});

describe("@archon/server SSE streaming (W12-2)", () => {
  it("streams session events to the client in append order", async () => {
    const dir = await mkdtemp(join(tmpdir(), "archon-server-sse-"));
    const auditStore = await SQLiteAuditStore.create(join(dir, "audit.db"));
    const eventBus = new SessionEventBus();
    const app = buildServer({ auditStore, eventBus });
    await app.listen({ port: 0, host: "127.0.0.1" });
    const address = app.server.address();
    if (address === null || typeof address === "string") {
      throw new Error("expected a bound TCP address");
    }

    const controller = new AbortController();
    const response = await fetch(`http://127.0.0.1:${String(address.port)}/api/v1/sessions/sess_sse/events`, {
      signal: controller.signal
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");

    const reader = response.body?.getReader();
    if (!reader) {
      throw new Error("expected a readable body");
    }
    const decoder = new TextDecoder();
    const received: unknown[] = [];

    const readLoop = (async () => {
      let buffer = "";
      while (received.length < 3) {
        const { value, done } = await reader.read();
        if (done) {
          break;
        }
        buffer += decoder.decode(value, { stream: true });
        let boundary = buffer.indexOf("\n\n");
        while (boundary !== -1) {
          const chunk = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          const dataLine = chunk.split("\n").find((line) => line.startsWith("data: "));
          if (dataLine) {
            received.push(JSON.parse(dataLine.slice("data: ".length)));
          }
          boundary = buffer.indexOf("\n\n");
        }
      }
    })();

    eventBus.publish("sess_sse", { seq: 1, eventType: "session_start", actorId: "user-1", payload: {}, timestamp: new Date().toISOString() });
    eventBus.publish("sess_sse", { seq: 2, eventType: "policy_decision", actorId: "user-1", payload: {}, timestamp: new Date().toISOString() });
    eventBus.publish("other-session", { seq: 1, eventType: "session_start", actorId: "someone-else", payload: {}, timestamp: new Date().toISOString() });
    eventBus.publish("sess_sse", { seq: 3, eventType: "session_end", actorId: "user-1", payload: {}, timestamp: new Date().toISOString() });

    await readLoop;
    controller.abort();
    await app.close();

    expect(received.map((event) => (event as { seq: number }).seq)).toEqual([1, 2, 3]);
  });
});
