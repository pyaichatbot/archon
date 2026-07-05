import { readFile } from "node:fs/promises";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SQLiteAuditStore } from "@archon/audit";
import { FakeOidcClient, SessionTokenIssuer } from "@archon/identity";
import { buildServer } from "@archon/server";
import { describe, expect, test } from "vitest";
import { runCli } from "../src/index.js";

describe("archon login (W13-1)", () => {
  test("completes SSO login against a running Archon server and persists a scoped session", async () => {
    const dir = await mkdtemp(join(tmpdir(), "archon-login-"));
    const auditStore = await SQLiteAuditStore.create(join(dir, "audit.db"));
    const oidcClient = new FakeOidcClient({ "manual-code-1": { sub: "user-9", groups: ["archon-admins"] } });
    const tokenIssuer = new SessionTokenIssuer({ secret: "test-secret" });
    const app = buildServer(
      { auditStore, auth: { oidcClient, tokenIssuer, mapIdentityToRole: (identity) => (identity.groups?.includes("archon-admins") ? "admin" : "readonly") } },
      {}
    );
    await app.listen({ port: 0, host: "127.0.0.1" });
    const address = app.server.address();
    if (address === null || typeof address === "string") {
      throw new Error("expected a bound TCP address");
    }

    const sessionFile = join(dir, "session.json");
    const writes: string[] = [];
    const exitCode = await runCli(
      ["login", "--server", `http://127.0.0.1:${String(address.port)}`, "--session-file", sessionFile],
      { stdout: (line) => writes.push(line), stderr: (line) => writes.push(`ERR:${line}`) },
      { loginCodePrompt: () => Promise.resolve("manual-code-1") }
    );

    expect(exitCode).toBe(0);
    expect(writes.join("\n")).toContain("user-9");
    expect(writes.join("\n")).toContain("admin");

    const saved = JSON.parse(await readFile(sessionFile, "utf8")) as { sub: string; role: string; accessToken: string };
    expect(saved.sub).toBe("user-9");
    expect(saved.role).toBe("admin");

    const verified = tokenIssuer.verifyAccessToken(saved.accessToken);
    expect(verified.ok).toBe(true);

    await app.close();
  });

  test("fails clearly when the pasted code is rejected by the server", async () => {
    const dir = await mkdtemp(join(tmpdir(), "archon-login-bad-"));
    const auditStore = await SQLiteAuditStore.create(join(dir, "audit.db"));
    const app = buildServer(
      { auditStore, auth: { oidcClient: new FakeOidcClient({}), tokenIssuer: new SessionTokenIssuer({ secret: "s" }), mapIdentityToRole: () => "readonly" } },
      {}
    );
    await app.listen({ port: 0, host: "127.0.0.1" });
    const address = app.server.address();
    if (address === null || typeof address === "string") {
      throw new Error("expected a bound TCP address");
    }

    const writes: string[] = [];
    const exitCode = await runCli(
      ["login", "--server", `http://127.0.0.1:${String(address.port)}`, "--session-file", join(dir, "session.json")],
      { stdout: (line) => writes.push(line), stderr: (line) => writes.push(`ERR:${line}`) },
      { loginCodePrompt: () => Promise.resolve("not-a-real-code") }
    );

    expect(exitCode).toBe(1);
    expect(writes.join("\n")).toContain("ERR:");
    await app.close();
  });
});
