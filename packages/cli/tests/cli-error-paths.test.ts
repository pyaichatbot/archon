import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import { describe, expect, test, vi } from "vitest";
import { runCli } from "../src/index.js";

async function freshHome(): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), "archon-cli-home-"));
  await mkdir(join(home, ".archon"), { recursive: true });
  return home;
}

describe("archon CLI — default io and error paths", () => {
  test("uses the real console-backed io by default for stdout and stderr", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-cli-policy-"));
    const policyPath = join(workdir, "policy.yaml");
    await writeFile(
      policyPath,
      `
version: 1
rules:
  - id: allow-read
    effect: allow
    reason: default io fixture
    match:
      tools: [file_read]
`,
      "utf8"
    );
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    try {
      const okExit = await runCli(["policy", "validate", policyPath]);
      expect(okExit).toBe(0);
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("Policy valid"));

      // Post CLI-UX-pass behavior: an unrecognized command gets a short,
      // specific error pointing at `archon --help`, not a full usage dump.
      const badExit = await runCli(["bogus"]);
      expect(badExit).toBe(2);
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("Unknown command: bogus"));
    } finally {
      logSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });

  test("requires --workdir", async () => {
    const writes: string[] = [];
    const exitCode = await runCli(["session", "start", "--path", "README.md"], {
      stdout: (line) => writes.push(line),
      stderr: (line) => writes.push(`ERR:${line}`)
    });
    expect(exitCode).toBe(1);
    expect(writes.join("\n")).toContain("--workdir is required");
  });

  test("requires one of the supported action flags", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-cli-work-"));
    const writes: string[] = [];
    const exitCode = await runCli(["session", "start", "--workdir", workdir], {
      stdout: (line) => writes.push(line),
      stderr: (line) => writes.push(`ERR:${line}`)
    });
    expect(exitCode).toBe(1);
    expect(writes.join("\n")).toContain("is required");
  });

  test("rejects a non-numeric --rate-limit-per-minute", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-cli-work-"));
    const writes: string[] = [];
    const exitCode = await runCli(
      ["session", "start", "--workdir", workdir, "--path", "README.md", "--rate-limit-per-minute", "not-a-number"],
      { stdout: (line) => writes.push(line), stderr: (line) => writes.push(`ERR:${line}`) }
    );
    expect(exitCode).toBe(1);
    expect(writes.join("\n")).toContain("--rate-limit-per-minute must be a number");
  });

  test("requires --gateway-endpoint and --gateway-api-key when --message is used", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-cli-work-"));
    const writes: string[] = [];
    const exitCode = await runCli(["session", "start", "--workdir", workdir, "--message", "hi"], {
      stdout: (line) => writes.push(line),
      stderr: (line) => writes.push(`ERR:${line}`)
    });
    expect(exitCode).toBe(1);
    expect(writes.join("\n")).toContain("--gateway-endpoint and --gateway-api-key are required");
  });

  test("fails closed when --secrets-file does not contain a flat string map", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-cli-work-"));
    const home = await freshHome();
    const secretsPath = join(home, "bad-secrets.json");
    await writeFile(secretsPath, JSON.stringify({ "secret://github/token": 12345 }), "utf8");
    const policyPath = join(workdir, "policy.yaml");
    await writeFile(
      policyPath,
      `
version: 1
rules:
  - id: allow-bash
    effect: allow
    reason: bad secrets file fixture
    match:
      tools: [bash]
`,
      "utf8"
    );
    const writes: string[] = [];

    const exitCode = await runCli(
      [
        "session",
        "start",
        "--workdir",
        workdir,
        "--bash",
        "echo hi",
        "--secrets-file",
        secretsPath,
        "--policy",
        policyPath,
        "--audit-db",
        join(home, ".archon", "audit.db")
      ],
      { stdout: (line) => writes.push(line), stderr: (line) => writes.push(`ERR:${line}`) }
    );

    expect(exitCode).toBe(1);
    expect(writes.join("\n")).toContain("--secrets-file must contain a JSON object mapping");
  });

  test("archon audit replay requires --session", async () => {
    const home = await freshHome();
    const writes: string[] = [];
    const exitCode = await runCli(["audit", "replay", "--audit-db", join(home, ".archon", "audit.db")], {
      stdout: (line) => writes.push(line),
      stderr: (line) => writes.push(`ERR:${line}`)
    });
    expect(exitCode).toBe(2);
    expect(writes.join("\n")).toContain("Usage: archon audit replay --session");
  });

  test("archon audit events requires --session", async () => {
    const home = await freshHome();
    const writes: string[] = [];
    const exitCode = await runCli(["audit", "events", "--audit-db", join(home, ".archon", "audit.db")], {
      stdout: (line) => writes.push(line),
      stderr: (line) => writes.push(`ERR:${line}`)
    });
    expect(exitCode).toBe(2);
    expect(writes.join("\n")).toContain("Usage: archon audit events --session");
  });

  test("prompts interactively for approval via injected stdin/stdout when no --approval or approvalPrompt is given", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-cli-work-"));
    const home = await freshHome();
    const policyPath = join(workdir, "policy.yaml");
    await writeFile(
      policyPath,
      `
version: 1
rules:
  - id: approve-writes
    effect: require_approval
    reason: interactive approval fixture
    match:
      tools: [file_write]
`,
      "utf8"
    );
    const input = Readable.from(["approve\n"]);
    const outputChunks: string[] = [];
    const output = new Writable({
      write(chunk, _encoding, callback) {
        outputChunks.push(String(chunk));
        callback();
      }
    });
    const writes: string[] = [];

    const exitCode = await runCli(
      [
        "session",
        "start",
        "--workdir",
        workdir,
        "--write-path",
        "README.md",
        "--content",
        "interactive\n",
        "--policy",
        policyPath,
        "--audit-db",
        join(home, ".archon", "audit.db")
      ],
      { stdout: (line) => writes.push(line), stderr: (line) => writes.push(`ERR:${line}`) },
      { stdin: input, stdout: output }
    );

    expect(exitCode).toBe(0);
    expect(outputChunks.join("")).toContain("Approve");
  });
});
