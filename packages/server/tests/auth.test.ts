import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SQLiteAuditStore } from "@archon/audit";
import { FakeOidcClient, SessionTokenIssuer } from "@archon/identity";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildServer } from "../src/index.js";

describe("@archon/server SSO auth routes (W13-1)", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "archon-server-auth-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("returns 501 when SSO is not configured (fail-closed, not silently permissive)", async () => {
    const auditStore = await SQLiteAuditStore.create(join(dir, "audit.db"));
    const app = buildServer({ auditStore });
    const response = await app.inject({ method: "GET", url: "/auth/login" });
    expect(response.statusCode).toBe(501);
    await app.close();
  });

  it("completes an SSO login and yields a scoped session bound to the SSO identity (P1-4)", async () => {
    const auditStore = await SQLiteAuditStore.create(join(dir, "audit.db"));
    const oidcClient = new FakeOidcClient({ "auth-code-1": { sub: "user-42", email: "user-42@example.com", groups: ["archon-admins"] } });
    const tokenIssuer = new SessionTokenIssuer({ secret: "test-secret" });
    const app = buildServer(
      {
        auditStore,
        auth: {
          oidcClient,
          tokenIssuer,
          mapIdentityToRole: (identity) => (identity.groups?.includes("archon-admins") ? "admin" : "readonly")
        }
      },
      {}
    );

    const login = await app.inject({ method: "GET", url: "/auth/login" });
    expect(login.statusCode).toBe(200);
    const { authorizationUrl, state } = login.json<{ authorizationUrl: string; state: string }>();
    expect(authorizationUrl).toContain(state);

    const callback = await app.inject({ method: "GET", url: `/auth/callback?code=auth-code-1&state=${state}` });
    expect(callback.statusCode).toBe(200);
    const session = callback.json<{ accessToken: string; refreshToken: string; sub: string; role: string }>();
    expect(session.sub).toBe("user-42");
    expect(session.role).toBe("admin");

    const verified = tokenIssuer.verifyAccessToken(session.accessToken);
    expect(verified.ok).toBe(true);
    await app.close();
  });

  it("rejects a callback state that was never issued by this server (CSRF)", async () => {
    const auditStore = await SQLiteAuditStore.create(join(dir, "audit.db"));
    const oidcClient = new FakeOidcClient({ "auth-code-1": { sub: "user-1" } });
    const tokenIssuer = new SessionTokenIssuer({ secret: "test-secret" });
    const app = buildServer(
      { auditStore, auth: { oidcClient, tokenIssuer, mapIdentityToRole: () => "readonly" } },
      {}
    );

    const callback = await app.inject({ method: "GET", url: "/auth/callback?code=auth-code-1&state=forged-state" });
    expect(callback.statusCode).toBe(400);
    await app.close();
  });

  it("refreshes a session without widening its role, and rejects the old refresh token afterward", async () => {
    const auditStore = await SQLiteAuditStore.create(join(dir, "audit.db"));
    const tokenIssuer = new SessionTokenIssuer({ secret: "test-secret" });
    const issued = tokenIssuer.issue({ sub: "user-1", role: "readonly" });
    const app = buildServer(
      { auditStore, auth: { oidcClient: new FakeOidcClient({}), tokenIssuer, mapIdentityToRole: () => "readonly" } },
      {}
    );

    const refreshed = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      payload: { refreshToken: issued.refreshToken }
    });
    expect(refreshed.statusCode).toBe(200);
    const body = refreshed.json<{ accessToken: string; role: string }>();
    expect(body.role).toBe("readonly");

    const replay = await app.inject({ method: "POST", url: "/auth/refresh", payload: { refreshToken: issued.refreshToken } });
    expect(replay.statusCode).toBe(401);
    await app.close();
  });
});
