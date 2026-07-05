import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import * as https from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SQLiteAuditStore } from "@archon/audit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildServer } from "../src/index.js";

interface Certs {
  ca: string;
  serverKey: string;
  serverCert: string;
  clientKey: string;
  clientCert: string;
  rogueKey: string;
  rogueCert: string;
}

async function generateCerts(dir: string): Promise<Certs> {
  const run = (args: string[]): void => {
    execFileSync("openssl", args, { cwd: dir, stdio: "pipe" });
  };
  // CA
  run(["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "ca.key", "-out", "ca.crt", "-days", "1", "-subj", "/CN=archon-test-ca"]);
  // Server cert signed by CA, with a SAN entry for 127.0.0.1 (Node requires SAN, not just CN, for IP hostname checks)
  await writeFile(join(dir, "server-ext.cnf"), "subjectAltName=IP:127.0.0.1\n");
  run(["req", "-newkey", "rsa:2048", "-nodes", "-keyout", "server.key", "-out", "server.csr", "-subj", "/CN=localhost"]);
  run([
    "x509",
    "-req",
    "-in",
    "server.csr",
    "-CA",
    "ca.crt",
    "-CAkey",
    "ca.key",
    "-CAcreateserial",
    "-out",
    "server.crt",
    "-days",
    "1",
    "-extfile",
    "server-ext.cnf"
  ]);
  // Client cert signed by the same CA (trusted)
  run(["req", "-newkey", "rsa:2048", "-nodes", "-keyout", "client.key", "-out", "client.csr", "-subj", "/CN=archon-cli"]);
  run(["x509", "-req", "-in", "client.csr", "-CA", "ca.crt", "-CAkey", "ca.key", "-CAcreateserial", "-out", "client.crt", "-days", "1"]);
  // Rogue self-signed client cert (NOT signed by the CA) to prove non-mTLS/untrusted clients are rejected
  run(["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "rogue.key", "-out", "rogue.crt", "-days", "1", "-subj", "/CN=rogue-client"]);

  const read = (name: string): Promise<string> => readFile(join(dir, name), "utf8");
  return {
    ca: await read("ca.crt"),
    serverKey: await read("server.key"),
    serverCert: await read("server.crt"),
    clientKey: await read("client.key"),
    clientCert: await read("client.crt"),
    rogueKey: await read("rogue.key"),
    rogueCert: await read("rogue.crt")
  };
}

describe("@archon/server mTLS enforcement (W12-3)", () => {
  let dir: string;
  let certs: Certs;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "archon-mtls-"));
    certs = await generateCerts(dir);
  }, 20_000);

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("accepts a client presenting a certificate signed by the trusted CA", async () => {
    const auditStore = await SQLiteAuditStore.create(join(dir, "audit-ok.db"));
    const app = buildServer({ auditStore }, { tls: { key: certs.serverKey, cert: certs.serverCert, ca: certs.ca } });
    await app.listen({ port: 0, host: "127.0.0.1" });
    const address = app.server.address();
    if (address === null || typeof address === "string") {
      throw new Error("expected TCP address");
    }

    const status = await new Promise<number>((resolve, reject) => {
      const req = https.request(
        {
          host: "127.0.0.1",
          port: address.port,
          path: "/healthz",
          method: "GET",
          key: certs.clientKey,
          cert: certs.clientCert,
          ca: certs.ca,
          rejectUnauthorized: true
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        }
      );
      req.on("error", reject);
      req.end();
    });

    expect(status).toBe(200);
    await app.close();
  });

  it("rejects a client with no certificate at all", async () => {
    const auditStore = await SQLiteAuditStore.create(join(dir, "audit-nocert.db"));
    const app = buildServer({ auditStore }, { tls: { key: certs.serverKey, cert: certs.serverCert, ca: certs.ca } });
    await app.listen({ port: 0, host: "127.0.0.1" });
    const address = app.server.address();
    if (address === null || typeof address === "string") {
      throw new Error("expected TCP address");
    }

    await expect(
      new Promise<number>((resolve, reject) => {
        const req = https.request(
          { host: "127.0.0.1", port: address.port, path: "/healthz", method: "GET", ca: certs.ca, rejectUnauthorized: true },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          }
        );
        req.on("error", reject);
        req.end();
      })
    ).rejects.toThrow();

    await app.close();
  });

  it("rejects a client certificate not signed by the trusted CA", async () => {
    const auditStore = await SQLiteAuditStore.create(join(dir, "audit-rogue.db"));
    const app = buildServer({ auditStore }, { tls: { key: certs.serverKey, cert: certs.serverCert, ca: certs.ca } });
    await app.listen({ port: 0, host: "127.0.0.1" });
    const address = app.server.address();
    if (address === null || typeof address === "string") {
      throw new Error("expected TCP address");
    }

    await expect(
      new Promise<number>((resolve, reject) => {
        const req = https.request(
          {
            host: "127.0.0.1",
            port: address.port,
            path: "/healthz",
            method: "GET",
            key: certs.rogueKey,
            cert: certs.rogueCert,
            ca: certs.ca,
            rejectUnauthorized: true
          },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          }
        );
        req.on("error", reject);
        req.end();
      })
    ).rejects.toThrow();

    await app.close();
  });

  it("serves plain HTTP (no mTLS config) when tls options are omitted", async () => {
    const auditStore = await SQLiteAuditStore.create(join(dir, "audit-plain.db"));
    const app = buildServer({ auditStore });
    const response = await app.inject({ method: "GET", url: "/healthz" });
    expect(response.statusCode).toBe(200);
    await app.close();
  });
});
