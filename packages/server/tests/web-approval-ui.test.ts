import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SQLiteAuditStore } from "@archon/audit";
import { FakeOidcClient, SessionTokenIssuer } from "@archon/identity";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { InMemoryApprovalRequestStore, JsonFileApprovalRequestStore, QueuedApprovalGate, buildServer } from "../src/index.js";

describe("web approval UI API (W15)", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "archon-web-approval-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("lists only RBAC-scoped pending approvals for the authenticated approver", async () => {
    const auditStore = await SQLiteAuditStore.create(join(dir, "audit.db"));
    const approvalGate = new QueuedApprovalGate(30_000, new InMemoryApprovalRequestStore());
    const tokenIssuer = new SessionTokenIssuer({ secret: "test-secret" });
    const { accessToken } = tokenIssuer.issue({ sub: "approver-readonly", role: "readonly" });
    const app = buildServer({
      auditStore,
      approvalGate,
      auth: { oidcClient: new FakeOidcClient({}), tokenIssuer, mapIdentityToRole: () => "readonly" }
    });

    void approvalGate.request({
      actionId: "read-action",
      sessionId: "sess_web",
      toolName: "repo_search",
      description: "Search repository",
      diff: "read only",
      policyDecisionId: "pd_read",
      requiredRole: "readonly"
    });
    void approvalGate.request({
      actionId: "admin-action",
      sessionId: "sess_web",
      toolName: "file_write",
      description: "Write file",
      diff: "diff --git a/a b/a",
      policyDecisionId: "pd_admin",
      requiredRole: "admin"
    });

    const response = await app.inject({
      method: "GET",
      url: "/api/v1/approvals",
      headers: { authorization: `Bearer ${accessToken}` }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json<Array<{ actionId: string }>>().map((entry) => entry.actionId)).toEqual(["read-action"]);
    await app.close();
  });

  it("requires CSRF token, verifies the browser-shown diff hash, and audits approver identity on decision", async () => {
    const auditStore = await SQLiteAuditStore.create(join(dir, "audit.db"));
    const approvalGate = new QueuedApprovalGate(30_000, new InMemoryApprovalRequestStore());
    const tokenIssuer = new SessionTokenIssuer({ secret: "test-secret" });
    const { accessToken } = tokenIssuer.issue({ sub: "admin-approver", role: "admin" });
    const app = buildServer({
      auditStore,
      approvalGate,
      auth: { oidcClient: new FakeOidcClient({}), tokenIssuer, mapIdentityToRole: () => "admin" }
    });
    const pending = approvalGate.request({
      actionId: "write-action",
      sessionId: "sess_web",
      toolName: "file_write",
      description: "Write file",
      diff: "diff --git a/a.txt b/a.txt\n+safe",
      policyDecisionId: "pd_write",
      requiredRole: "admin"
    });
    const approvals = approvalGate.list();
    expect(approvals).toHaveLength(1);
    const approval = approvals[0];
    expect(approval).toBeDefined();
    const diffHash = approval.diffHash;

    const missingCsrf = await app.inject({
      method: "POST",
      url: "/api/v1/approvals/write-action/decision",
      headers: { authorization: `Bearer ${accessToken}` },
      payload: { decision: "approve", shownDiffHash: diffHash }
    });
    expect(missingCsrf.statusCode).toBe(403);

    const staleHash = await app.inject({
      method: "POST",
      url: "/api/v1/approvals/write-action/decision",
      headers: { authorization: `Bearer ${accessToken}`, "x-archon-csrf": "1" },
      payload: { decision: "approve", shownDiffHash: "0".repeat(64), reason: "looks good" }
    });
    expect(staleHash.statusCode).toBe(409);

    const approved = await app.inject({
      method: "POST",
      url: "/api/v1/approvals/write-action/decision",
      headers: { authorization: `Bearer ${accessToken}`, "x-archon-csrf": "1" },
      payload: { decision: "approve", approverId: "spoofed-user", shownDiffHash: diffHash, reason: "looks good" }
    });
    expect(approved.statusCode).toBe(200);
    await expect(pending).resolves.toMatchObject({ status: "approved", approverId: "admin-approver", reason: "looks good" });

    const events = await auditStore.query({ sessionId: "sess_web" });
    const approvalEvent = events.find((event) => event.eventType === "approval_granted");
    expect(approvalEvent?.actorId).toBe("admin-approver");
    expect(approvalEvent?.payload.actionId).toBe("write-action");
    expect(approvalEvent?.payload.diffHash).toBe(diffHash);
    expect(approvalEvent?.payload.reason).toBe("looks good");
    await app.close();
  });

  it("preserves pending approval metadata through a replacement approval gate using shared durable state", () => {
    const sharedStore = new InMemoryApprovalRequestStore();
    const firstReplica = new QueuedApprovalGate(30_000, sharedStore);
    void firstReplica.request({
      actionId: "durable-action",
      sessionId: "sess_ha",
      toolName: "file_write",
      description: "Write file",
      diff: "diff --git a/a b/a\n+ha",
      policyDecisionId: "pd_ha",
      requiredRole: "admin"
    });

    const replacementReplica = new QueuedApprovalGate(30_000, sharedStore);

    expect(replacementReplica.list()).toEqual(
      expect.arrayContaining([expect.objectContaining({ actionId: "durable-action", sessionId: "sess_ha" })])
    );
    expect(replacementReplica.decide("durable-action", "approve", "admin-1")).toBe(true);
    expect(replacementReplica.get("durable-action")).toBeUndefined();
  });

  it("persists pending approvals in the file-backed store used by server defaults", async () => {
    const storePath = join(dir, "approvals", "pending.json");
    const store = new JsonFileApprovalRequestStore(storePath);
    store.set("file-backed", {
      requestedAt: new Date("2026-07-05T00:00:00.000Z"),
      request: {
        actionId: "file-backed",
        sessionId: "sess_file",
        toolName: "file_write",
        description: "Write file",
        diff: "diff",
        policyDecisionId: "pd_file"
      }
    });

    const reloaded = new JsonFileApprovalRequestStore(storePath);

    expect(reloaded.get("file-backed")?.request.sessionId).toBe("sess_file");
    expect(reloaded.list()).toHaveLength(1);
    expect(await readFile(storePath, "utf8")).toContain("file-backed");
    expect(reloaded.delete("file-backed")).toBe(true);
    expect(reloaded.delete("file-backed")).toBe(false);
  });

  it("rejects out-of-scope approval detail and malformed browser decisions fail closed", async () => {
    const auditStore = await SQLiteAuditStore.create(join(dir, "audit.db"));
    const approvalGate = new QueuedApprovalGate(30_000, new InMemoryApprovalRequestStore());
    const tokenIssuer = new SessionTokenIssuer({ secret: "test-secret" });
    const { accessToken } = tokenIssuer.issue({ sub: "readonly-user", role: "readonly" });
    const app = buildServer({
      auditStore,
      approvalGate,
      auth: { oidcClient: new FakeOidcClient({}), tokenIssuer, mapIdentityToRole: () => "readonly" }
    });
    void approvalGate.request({
      actionId: "admin-only",
      sessionId: "sess_web_denied",
      toolName: "file_write",
      description: "Write file",
      diff: "diff --git a/a b/a\n+unsafe",
      policyDecisionId: "pd_admin",
      requiredRole: "admin"
    });

    const detail = await app.inject({
      method: "GET",
      url: "/api/v1/approvals/admin-only",
      headers: { authorization: `Bearer ${accessToken}` }
    });
    expect(detail.statusCode).toBe(404);

    const malformed = await app.inject({
      method: "POST",
      url: "/api/v1/approvals/admin-only/decision",
      headers: { authorization: `Bearer ${accessToken}`, "x-archon-csrf": "1" },
      payload: { decision: "maybe", shownDiffHash: "0".repeat(64) }
    });
    expect(malformed.statusCode).toBe(400);

    const missing = await app.inject({
      method: "GET",
      url: "/api/v1/approvals/missing",
      headers: { authorization: `Bearer ${accessToken}` }
    });
    expect(missing.statusCode).toBe(404);
    await app.close();
  });

  it("times out queued approvals fail-closed when no browser decision arrives", async () => {
    const approvalGate = new QueuedApprovalGate(1, new InMemoryApprovalRequestStore());
    const result = await approvalGate.request({
      actionId: "timeout-action",
      sessionId: "sess_timeout",
      toolName: "file_write",
      description: "Write file",
      diff: "diff",
      policyDecisionId: "pd_timeout"
    });

    expect(result.status).toBe("timeout");
    expect(result.approverId).toBe("system");
    expect(approvalGate.get("timeout-action")).toBeUndefined();
  });

  it("resolves queued rejections with approver reason", async () => {
    const approvalGate = new QueuedApprovalGate(30_000, new InMemoryApprovalRequestStore());
    const pending = approvalGate.request({
      actionId: "reject-action",
      sessionId: "sess_reject",
      toolName: "file_write",
      description: "Write file",
      diff: "diff",
      policyDecisionId: "pd_reject"
    });

    expect(approvalGate.decide("reject-action", "reject", "lead-1", "not safe")).toBe(true);

    await expect(pending).resolves.toMatchObject({ status: "rejected", approverId: "lead-1", reason: "not safe" });
  });

  it("serves signed replay as read-only HTML and rejects mutation attempts", async () => {
    const auditStore = await SQLiteAuditStore.create(join(dir, "audit.db"));
    await auditStore.append({
      sessionId: "sess_replay",
      eventType: "session_start",
      actorId: "user-1",
      payload: { workdir: dir },
      timestamp: new Date("2026-07-05T00:00:00.000Z")
    });
    const app = buildServer({ auditStore });

    const replay = await app.inject({ method: "GET", url: "/api/v1/replay/sess_replay" });
    expect(replay.statusCode).toBe(200);
    expect(replay.headers["content-security-policy"]).toContain("default-src 'none'");
    expect(replay.body).toContain("Archon Session Replay");
    expect(replay.body).not.toContain("<form");

    const mutation = await app.inject({ method: "POST", url: "/api/v1/replay/sess_replay", payload: {} });
    expect(mutation.statusCode).toBe(405);
    await app.close();
  });
});
