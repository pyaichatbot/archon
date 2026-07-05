import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SQLiteAuditStore } from "@archon/audit";
import { FakeOidcClient, SessionTokenIssuer } from "@archon/identity";
import type { PolicyBundle } from "@archon/policy";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildServer } from "../src/index.js";

/**
 * W13-2/W13-3: server-side RBAC. The Week 13 exit checklist requires
 * "readonly cannot write/exec (test)" and "enforced server-side" — these
 * tests exercise that guarantee through the actual REST route
 * (`POST /api/v1/policy/eval`), not just the isolated `@archon/identity`
 * unit tests, since `@archon/server` is the primary package this task names.
 */
describe("@archon/server RBAC enforcement (W13-2/W13-3)", () => {
  let dir: string;
  const permissiveAllowAllPolicy: PolicyBundle = {
    version: 1,
    rules: [{ id: "allow-everything", effect: "allow", reason: "test policy allows all categories", match: {} }]
  };

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "archon-server-rbac-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("a readonly caller is denied a write-category action even when the policy bundle would otherwise allow it (AR-03)", async () => {
    const auditStore = await SQLiteAuditStore.create(join(dir, "audit.db"));
    const tokenIssuer = new SessionTokenIssuer({ secret: "test-secret" });
    const { accessToken } = tokenIssuer.issue({ sub: "user-readonly", role: "readonly" });
    const app = buildServer({
      auditStore,
      policy: permissiveAllowAllPolicy,
      auth: { oidcClient: new FakeOidcClient({}), tokenIssuer, mapIdentityToRole: () => "readonly" }
    });

    const response = await app.inject({
      method: "POST",
      url: "/api/v1/policy/eval",
      headers: { authorization: `Bearer ${accessToken}` },
      payload: { toolName: "file_write", category: "write", ring: 2, params: {}, workdir: dir }
    });

    expect(response.statusCode).toBe(200);
    const decision = response.json<{ decision: string; reason: string }>();
    expect(decision.decision).toBe("deny");
    expect(decision.reason).toMatch(/role/i);
    await app.close();
  });

  it("an admin caller with the same permissive policy is allowed the write-category action (role gate only narrows, never widens)", async () => {
    const auditStore = await SQLiteAuditStore.create(join(dir, "audit.db"));
    const tokenIssuer = new SessionTokenIssuer({ secret: "test-secret" });
    const { accessToken } = tokenIssuer.issue({ sub: "user-admin", role: "admin" });
    const app = buildServer({
      auditStore,
      policy: permissiveAllowAllPolicy,
      auth: { oidcClient: new FakeOidcClient({}), tokenIssuer, mapIdentityToRole: () => "admin" }
    });

    const response = await app.inject({
      method: "POST",
      url: "/api/v1/policy/eval",
      headers: { authorization: `Bearer ${accessToken}` },
      payload: { toolName: "file_write", category: "write", ring: 2, params: {}, workdir: dir }
    });

    expect(response.json<{ decision: string }>().decision).toBe("allow");
    await app.close();
  });

  it("rejects a request with no bearer token (401) when auth is configured for the server", async () => {
    const auditStore = await SQLiteAuditStore.create(join(dir, "audit.db"));
    const tokenIssuer = new SessionTokenIssuer({ secret: "test-secret" });
    const app = buildServer({
      auditStore,
      policy: permissiveAllowAllPolicy,
      auth: { oidcClient: new FakeOidcClient({}), tokenIssuer, mapIdentityToRole: () => "readonly" }
    });

    const response = await app.inject({
      method: "POST",
      url: "/api/v1/policy/eval",
      payload: { toolName: "file_write", category: "write", ring: 2, params: {}, workdir: dir }
    });

    expect(response.statusCode).toBe(401);
    await app.close();
  });

  it("rejects an expired or invalid bearer token (401) when auth is configured", async () => {
    const auditStore = await SQLiteAuditStore.create(join(dir, "audit.db"));
    const tokenIssuer = new SessionTokenIssuer({ secret: "test-secret" });
    const app = buildServer({
      auditStore,
      policy: permissiveAllowAllPolicy,
      auth: { oidcClient: new FakeOidcClient({}), tokenIssuer, mapIdentityToRole: () => "readonly" }
    });

    const response = await app.inject({
      method: "POST",
      url: "/api/v1/policy/eval",
      headers: { authorization: "Bearer not-a-real-token" },
      payload: { toolName: "file_write", category: "write", ring: 2, params: {}, workdir: dir }
    });

    expect(response.statusCode).toBe(401);
    await app.close();
  });

  it("does not require a bearer token when the server has no auth configured (dev/unconfigured mode, backward compatible)", async () => {
    const auditStore = await SQLiteAuditStore.create(join(dir, "audit.db"));
    const app = buildServer({ auditStore, policy: permissiveAllowAllPolicy });

    const response = await app.inject({
      method: "POST",
      url: "/api/v1/policy/eval",
      payload: { toolName: "file_write", category: "write", ring: 2, params: {}, workdir: dir }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json<{ decision: string }>().decision).toBe("allow");
    await app.close();
  });
});
