import { mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { describe, expect, test } from "vitest";
import { SQLiteAuditStore } from "@archon/audit";
import { runCli } from "../src/index.js";

async function freshHome(): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), "archon-cli-server-home-"));
  await mkdir(join(home, ".archon"), { recursive: true });
  return home;
}

describe("archon server start (W12-5)", () => {
  test("starts a Fastify server bound to an ephemeral port and reports readiness", async () => {
    const home = await freshHome();
    const auditDb = join(home, ".archon", "audit.db");
    const writes: string[] = [];
    let captured: FastifyInstance | undefined;

    const exitCode = await runCli(["server", "start", "--port", "0", "--host", "127.0.0.1", "--audit-db", auditDb], {
      stdout: (line) => writes.push(line),
      stderr: (line) => writes.push(`ERR:${line}`)
    }, {
      onServerReady: async (app) => {
        captured = app;
        const health = await app.inject({ method: "GET", url: "/healthz" });
        expect(health.statusCode).toBe(200);
        const ready = await app.inject({ method: "GET", url: "/readyz" });
        expect(ready.statusCode).toBe(200);
        await app.close();
      }
    });

    expect(exitCode).toBe(0);
    expect(captured).toBeDefined();
    expect(writes.join("\n")).toContain("server: listening");
    expect(writes.join("\n")).toContain("tls: disabled");
  });

  test("rejects a partial TLS configuration rather than silently running plaintext", async () => {
    const home = await freshHome();
    const auditDb = join(home, ".archon", "audit.db");
    const writes: string[] = [];

    const exitCode = await runCli(
      ["server", "start", "--port", "0", "--audit-db", auditDb, "--tls-key", "/tmp/only-key.pem"],
      { stdout: (line) => writes.push(line), stderr: (line) => writes.push(`ERR:${line}`) },
      {}
    );

    expect(exitCode).toBe(2);
    expect(writes.join("\n")).toContain("--tls-key, --tls-cert, and --tls-ca");
  });

  test("uses DATABASE_URL-backed Postgres audit store selection for Helm deployments", async () => {
    const home = await freshHome();
    const writes: string[] = [];
    let captured: FastifyInstance | undefined;
    const exitCode = await runCli(
      ["server", "start", "--port", "0", "--host", "127.0.0.1"],
      { stdout: (line) => writes.push(line), stderr: (line) => writes.push(`ERR:${line}`) },
      {
        createServerAuditStore: async () => ({ kind: "postgres", store: await SQLiteAuditStore.create(join(home, ".archon", "postgres-test.db")) }),
        env: { DATABASE_URL: "pglite://memory" },
        onServerReady: async (app) => {
          captured = app;
          const ready = await app.inject({ method: "GET", url: "/readyz" });
          expect(ready.statusCode).toBe(200);
          await app.close();
        }
      }
    );

    expect(exitCode).toBe(0);
    expect(captured).toBeDefined();
    expect(writes.join("\n")).toContain("audit-store: postgres");
  });

  test("rejects test-only embedded database URLs in production server startup", async () => {
    const writes: string[] = [];

    const exitCode = await runCli(
      ["server", "start", "--port", "0", "--host", "127.0.0.1"],
      { stdout: (line) => writes.push(line), stderr: (line) => writes.push(`ERR:${line}`) },
      { env: { DATABASE_URL: "pglite://memory" } }
    );

    expect(exitCode).toBe(1);
    expect(writes.join("\n")).toContain("pglite://memory is test-only");
  });
});
