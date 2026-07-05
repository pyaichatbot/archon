import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SQLiteAuditStore } from "@archon/audit";
import { InMemoryAgentSessionRuntime } from "@archon/core";
import { ScopedCredentialBroker, startCredentialSweep, type IntegrationTokenProvider } from "@archon/secrets";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildServer } from "../src/index.js";

function fakeProvider(): IntegrationTokenProvider {
  let calls = 0;
  return {
    mint: (namespace, sessionId) => {
      calls += 1;
      return Promise.resolve({ value: `token-${namespace}-${sessionId}-${String(calls)}`, ttlSeconds: 300 });
    }
  };
}

/**
 * W14-4 (risk register 3.3): "a crashed session may leak a live token";
 * `revokeSession`/`sweepExpired` must not be dead code — they must actually
 * run when a session ends and on a reconciliation timer.
 */
describe("@archon/server credential lifecycle wiring (W14-4)", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "archon-server-creds-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("revokes a session's minted credentials when the session is terminated via the API", async () => {
    const auditStore = await SQLiteAuditStore.create(join(dir, "audit.db"));
    const sessionRuntime = new InMemoryAgentSessionRuntime();
    const credentialBroker = new ScopedCredentialBroker(fakeProvider());
    const app = buildServer({ auditStore, sessionRuntime, credentialBroker });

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
    const session = created.json<{ id: string }>();

    const mintedGithub = await credentialBroker.mint("github", { sessionId: session.id });
    await credentialBroker.mint("slack", { sessionId: session.id });

    const terminated = await app.inject({ method: "POST", url: `/api/v1/sessions/${session.id}/terminate` });
    expect(terminated.statusCode).toBe(200);
    const body = terminated.json<{ revokedCredentials: number }>();
    expect(body.revokedCredentials).toBe(2);

    // The specific credential minted for the now-terminated session must be unresolvable.
    await expect(credentialBroker.injectInto(mintedGithub.handle, { sessionId: session.id }, {})).rejects.toMatchObject({
      code: "SECRET_NOT_FOUND"
    });

    const auditEvents = await app.inject({ method: "GET", url: `/api/v1/audit?sessionId=${session.id}` });
    const events = auditEvents.json<{ eventType: string; payload: { revokedCredentials?: number } }[]>();
    const sessionEnd = events.find((event) => event.eventType === "session_end");
    expect(sessionEnd?.payload.revokedCredentials).toBe(2);

    await app.close();
  });

  it("revokes credentials even when the session's status transition is invalid (crash/never-activated case)", async () => {
    const auditStore = await SQLiteAuditStore.create(join(dir, "audit.db"));
    const credentialBroker = new ScopedCredentialBroker(fakeProvider());
    const app = buildServer({ auditStore, credentialBroker });

    // Never created via /api/v1/sessions, so sessionRuntime.terminate() will
    // throw SessionNotFoundError — revocation must still happen.
    await credentialBroker.mint("github", { sessionId: "orphan-session" });
    const terminated = await app.inject({ method: "POST", url: "/api/v1/sessions/orphan-session/terminate" });

    expect(terminated.statusCode).toBe(200);
    expect(terminated.json<{ revokedCredentials: number }>().revokedCredentials).toBe(1);
    await app.close();
  });

  it("returns 0 revokedCredentials (not an error) when no credentialBroker is configured", async () => {
    const auditStore = await SQLiteAuditStore.create(join(dir, "audit.db"));
    const app = buildServer({ auditStore });

    const terminated = await app.inject({ method: "POST", url: "/api/v1/sessions/whatever/terminate" });

    expect(terminated.statusCode).toBe(200);
    expect(terminated.json<{ revokedCredentials: number }>().revokedCredentials).toBe(0);
    await app.close();
  });

  it("starts a credential reconciliation sweep when a credentialBroker is configured, and stops it on app.close()", async () => {
    const auditStore = await SQLiteAuditStore.create(join(dir, "audit.db"));
    const credentialBroker = new ScopedCredentialBroker(fakeProvider());
    let scheduledCallback: (() => void) | undefined;
    let stopped = false;
    const fakeSetInterval = ((callback: () => void) => {
      scheduledCallback = callback;
      return "fake-handle" as unknown as ReturnType<typeof setInterval>;
    }) as typeof setInterval;
    const fakeClearInterval = (() => {
      stopped = true;
    }) as typeof clearInterval;

    const app = buildServer(
      { auditStore, credentialBroker },
      { credentialSweep: { intervalMs: 1000, setIntervalFn: fakeSetInterval, clearIntervalFn: fakeClearInterval } }
    );

    expect(typeof scheduledCallback).toBe("function");
    await app.close();
    expect(stopped).toBe(true);
  });
});

// Sanity: startCredentialSweep itself is re-exported and usable standalone
// (e.g. from `archon server start` outside of buildServer, if ever needed).
describe("startCredentialSweep re-export smoke test", () => {
  it("is callable", () => {
    const broker = new ScopedCredentialBroker(fakeProvider());
    const handle = startCredentialSweep(broker, { intervalMs: 60_000 });
    handle.stop();
  });
});
