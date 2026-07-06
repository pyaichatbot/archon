import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { runCli } from "../src/index.js";

describe("archon setup", () => {
  test("creates the config directory and a starter policy.yaml when neither exists", async () => {
    const dir = join(await mkdtemp(join(tmpdir(), "archon-setup-")), "archon-config");
    const writes: string[] = [];

    const exitCode = await runCli(["setup", "--dir", dir], { stdout: (line) => writes.push(line), stderr: () => undefined });

    expect(exitCode).toBe(0);
    const policyContent = await readFile(join(dir, "policy.yaml"), "utf8");
    expect(policyContent).toContain("version");
    expect(writes.join("\n")).toContain(dir);
    expect(writes.join("\n")).toContain("policy.yaml");
  });

  test("is idempotent — never overwrites an existing policy.yaml", async () => {
    const dir = await mkdtemp(join(tmpdir(), "archon-setup-"));
    await writeFile(join(dir, "policy.yaml"), "# a hand-edited policy, do not clobber\nversion: 1\nrules: []\n", "utf8");
    const writes: string[] = [];

    const exitCode = await runCli(["setup", "--dir", dir], { stdout: (line) => writes.push(line), stderr: () => undefined });

    expect(exitCode).toBe(0);
    const policyContent = await readFile(join(dir, "policy.yaml"), "utf8");
    expect(policyContent).toContain("hand-edited");
    expect(writes.join("\n")).toContain("already exists");
  });
});

describe("archon doctor", () => {
  test("reports a healthy environment as all-ok and exits 0", async () => {
    const dir = await mkdtemp(join(tmpdir(), "archon-doctor-"));
    const policyPath = join(dir, "policy.yaml");
    await writeFile(policyPath, "version: 1\nrules: []\n", "utf8");
    const writes: string[] = [];

    const exitCode = await runCli(["doctor", "--dir", dir, "--policy", policyPath], {
      stdout: (line) => writes.push(line),
      stderr: () => undefined
    });

    expect(exitCode).toBe(0);
    const output = writes.join("\n");
    expect(output).toContain("Node.js");
    expect(output).toContain("[ok]");
    expect(output).not.toContain("[fail]");
  });

  test("flags an invalid policy file and exits 1", async () => {
    const dir = await mkdtemp(join(tmpdir(), "archon-doctor-"));
    const policyPath = join(dir, "policy.yaml");
    await writeFile(policyPath, "not: [valid, policy, shape", "utf8");
    const writes: string[] = [];

    const exitCode = await runCli(["doctor", "--dir", dir, "--policy", policyPath], {
      stdout: (line) => writes.push(line),
      stderr: () => undefined
    });

    expect(exitCode).toBe(1);
    expect(writes.join("\n")).toContain("[fail]");
  });

  test("warns (without failing) when no policy file is configured yet", async () => {
    const dir = await mkdtemp(join(tmpdir(), "archon-doctor-"));
    const writes: string[] = [];

    const exitCode = await runCli(["doctor", "--dir", dir], { stdout: (line) => writes.push(line), stderr: () => undefined });

    expect(exitCode).toBe(0);
    expect(writes.join("\n")).toContain("[warn]");
  });
});

describe("archon model list", () => {
  test("lists models from the configured gateway's /models endpoint, sorted by id", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const writes: string[] = [];

    const exitCode = await runCli(
      ["model", "list", "--gateway-endpoint", "https://llm.example.com/v1", "--gateway-api-key", "real-key"],
      { stdout: (line) => writes.push(line), stderr: () => undefined },
      {
        fetch: ((url: string, init: RequestInit) => {
          calls.push({ url, init });
          return Promise.resolve(
            new Response(JSON.stringify({ data: [{ id: "gpt-4o" }, { id: "claude-3" }] }), { status: 200 })
          );
        }) as typeof fetch
      }
    );

    expect(exitCode).toBe(0);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://llm.example.com/v1/models");
    expect((calls[0]?.init.headers as Record<string, string>).Authorization).toBe("Bearer real-key");
    const models = JSON.parse(writes.join("\n")) as Array<{ id: string }>;
    expect(models.map((m) => m.id)).toEqual(["claude-3", "gpt-4o"]);
  });

  test("requires --gateway-endpoint and --gateway-api-key", async () => {
    const writes: string[] = [];

    const exitCode = await runCli(["model", "list"], { stdout: () => undefined, stderr: (line) => writes.push(line) });

    expect(exitCode).toBe(2);
    expect(writes.join("\n")).toContain("--gateway-endpoint");
  });

  test("surfaces a clear error when the gateway responds with a non-2xx status", async () => {
    const writes: string[] = [];

    const exitCode = await runCli(
      ["model", "list", "--gateway-endpoint", "https://llm.example.com/v1", "--gateway-api-key", "bad-key"],
      { stdout: () => undefined, stderr: (line) => writes.push(line) },
      { fetch: () => Promise.resolve(new Response("unauthorized", { status: 401 })) }
    );

    expect(exitCode).toBe(1);
    expect(writes.join("\n")).toContain("401");
  });
});
