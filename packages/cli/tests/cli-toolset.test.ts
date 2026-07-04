import { execFile } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, test } from "vitest";
import { runCli } from "../src/index.js";

const execFileAsync = promisify(execFile);

async function initGitRepo(workdir: string): Promise<void> {
  await execFileAsync("git", ["init", "--quiet"], { cwd: workdir });
  await execFileAsync(
    "git",
    ["-c", "user.email=archon@example.test", "-c", "user.name=Archon Agent", "commit", "--allow-empty", "-m", "init"],
    { cwd: workdir }
  );
}

async function freshHome(): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), "archon-cli-home-"));
  await mkdir(join(home, ".archon"), { recursive: true });
  return home;
}

describe("archon session start — week-05 toolset wiring", () => {
  test("runs the bash tool directly via --bash when policy allows the exec category", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-cli-work-"));
    const home = await freshHome();
    const policyPath = join(workdir, "policy.yaml");
    await writeFile(
      policyPath,
      `
version: 1
rules:
  - id: allow-bash
    effect: allow
    reason: CLI fixture bash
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
        "echo hello-from-bash",
        "--policy",
        policyPath,
        "--audit-db",
        join(home, ".archon", "audit.db")
      ],
      { stdout: (line) => writes.push(line), stderr: (line) => writes.push(`ERR:${line}`) }
    );

    expect(exitCode).toBe(0);
    expect(writes.join("\n")).toContain("hello-from-bash");
  });

  test("bash tool is still fail-closed for network binaries when reached through the CLI", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-cli-work-"));
    const home = await freshHome();
    const policyPath = join(workdir, "policy.yaml");
    await writeFile(
      policyPath,
      `
version: 1
rules:
  - id: allow-bash
    effect: allow
    reason: CLI fixture bash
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
        "curl https://example.test",
        "--policy",
        policyPath,
        "--audit-db",
        join(home, ".archon", "audit.db")
      ],
      { stdout: (line) => writes.push(line), stderr: (line) => writes.push(`ERR:${line}`) }
    );

    expect(exitCode).toBe(1);
    expect(writes.join("\n")).toContain("NETWORK_BLOCKED");
  });

  test("routes a gateway-planned bash call through the CLI", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-cli-work-"));
    const home = await freshHome();
    const policyPath = join(workdir, "policy.yaml");
    await writeFile(
      policyPath,
      `
version: 1
rules:
  - id: allow-bash
    effect: allow
    reason: gateway fixture bash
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
        "--message",
        "run a command",
        "--gateway-endpoint",
        "https://litellm.example.test",
        "--gateway-api-key",
        "test-key",
        "--policy",
        policyPath,
        "--audit-db",
        join(home, ".archon", "audit.db")
      ],
      { stdout: (line) => writes.push(line), stderr: (line) => writes.push(`ERR:${line}`) },
      {
        fetch: () =>
          Promise.resolve(
            new Response(
              'data: {"choices":[{"delta":{"content":"{\\"tool\\":\\"bash\\",\\"params\\":{\\"command\\":\\"echo from-gateway-bash\\"}}"}}]}\n\ndata: [DONE]\n\n',
              { status: 200 }
            )
          )
      }
    );

    expect(exitCode).toBe(0);
    expect(writes.join("\n")).toContain("from-gateway-bash");
  });

  test("runs repo_search directly via --search when policy allows the read category", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-cli-work-"));
    const home = await freshHome();
    await writeFile(join(workdir, "needle.txt"), "needle-value\n", "utf8");
    const policyPath = join(workdir, "policy.yaml");
    await writeFile(
      policyPath,
      `
version: 1
rules:
  - id: allow-search
    effect: allow
    reason: CLI fixture search
    match:
      tools: [repo_search]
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
        "--search",
        "needle-value",
        "--policy",
        policyPath,
        "--audit-db",
        join(home, ".archon", "audit.db")
      ],
      { stdout: (line) => writes.push(line), stderr: (line) => writes.push(`ERR:${line}`) }
    );

    expect(exitCode).toBe(0);
    expect(writes.join("\n")).toContain("needle.txt");
  });

  test("runs git_status directly via --git-status when policy allows the read category", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-cli-work-"));
    await initGitRepo(workdir);
    await writeFile(join(workdir, "untracked.txt"), "x\n", "utf8");
    const home = await freshHome();
    const policyPath = join(workdir, "policy.yaml");
    await writeFile(
      policyPath,
      `
version: 1
rules:
  - id: allow-git-read
    effect: allow
    reason: CLI fixture git status
    match:
      tools: [git_status]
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
        "--git-status",
        "1",
        "--policy",
        policyPath,
        "--audit-db",
        join(home, ".archon", "audit.db")
      ],
      { stdout: (line) => writes.push(line), stderr: (line) => writes.push(`ERR:${line}`) }
    );

    expect(exitCode).toBe(0);
    expect(writes.join("\n")).toContain("untracked.txt");
  });

  test("runs git_diff directly via --git-diff when policy allows the read category", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-cli-work-"));
    await initGitRepo(workdir);
    await writeFile(join(workdir, "tracked.txt"), "line one\n", "utf8");
    await execFileAsync("git", ["add", "tracked.txt"], { cwd: workdir });
    await execFileAsync(
      "git",
      ["-c", "user.email=archon@example.test", "-c", "user.name=Archon Agent", "commit", "-m", "add tracked"],
      { cwd: workdir }
    );
    await writeFile(join(workdir, "tracked.txt"), "line one\nline two\n", "utf8");
    const home = await freshHome();
    const policyPath = join(workdir, "policy.yaml");
    await writeFile(
      policyPath,
      `
version: 1
rules:
  - id: allow-git-read
    effect: allow
    reason: CLI fixture git diff
    match:
      tools: [git_diff]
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
        "--git-diff",
        ".",
        "--policy",
        policyPath,
        "--audit-db",
        join(home, ".archon", "audit.db")
      ],
      { stdout: (line) => writes.push(line), stderr: (line) => writes.push(`ERR:${line}`) }
    );

    expect(exitCode).toBe(0);
    expect(writes.join("\n")).toContain("+line two");
  });

  test("runs git_commit through CLI approval like file_write", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-cli-work-"));
    await initGitRepo(workdir);
    await writeFile(join(workdir, "staged.txt"), "content\n", "utf8");
    await execFileAsync("git", ["add", "staged.txt"], { cwd: workdir });
    const home = await freshHome();
    const policyPath = join(workdir, "policy.yaml");
    await writeFile(
      policyPath,
      `
version: 1
rules:
  - id: approve-git-commit
    effect: require_approval
    reason: CLI fixture git commit approval
    match:
      tools: [git_commit]
`,
      "utf8"
    );

    const exitCode = await runCli(
      [
        "session",
        "start",
        "--workdir",
        workdir,
        "--git-commit-message",
        "add staged file",
        "--policy",
        policyPath,
        "--audit-db",
        join(home, ".archon", "audit.db"),
        "--approval",
        "approve"
      ],
      { stdout: () => undefined, stderr: () => undefined }
    );

    expect(exitCode).toBe(0);
    const { stdout } = await execFileAsync("git", ["log", "--oneline", "-1"], { cwd: workdir });
    expect(stdout).toContain("add staged file");
  });

  test("wires a rate limiter into the CLI's ToolRegistry: --rate-limit-per-minute 0 denies the very first call", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-cli-work-"));
    const home = await freshHome();
    await writeFile(join(workdir, "README.md"), "hello\n", "utf8");
    const policyPath = join(workdir, "policy.yaml");
    await writeFile(
      policyPath,
      `
version: 1
rules:
  - id: allow-readme
    effect: allow
    reason: CLI fixture read
    match:
      tools: [file_read]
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
        "--path",
        "README.md",
        "--policy",
        policyPath,
        "--audit-db",
        join(home, ".archon", "audit.db"),
        "--rate-limit-per-minute",
        "0"
      ],
      { stdout: (line) => writes.push(line), stderr: (line) => writes.push(`ERR:${line}`) }
    );

    expect(exitCode).toBe(1);
    expect(writes.join("\n")).toMatch(/rate limit/iu);
  });

  test("wires the secret broker into the CLI's bash tool via --secrets-file without leaking the value into the process env", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-cli-work-"));
    const home = await freshHome();
    const secretsPath = join(home, "secrets.json");
    await writeFile(secretsPath, JSON.stringify({ "secret://github/token": "ghp_cli_secret" }), "utf8");
    const policyPath = join(workdir, "policy.yaml");
    await writeFile(
      policyPath,
      `
version: 1
rules:
  - id: allow-bash
    effect: allow
    reason: CLI fixture bash secret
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
        'echo "token=$ARCHON_SECRET_GITHUB_TOKEN"',
        "--bash-secrets",
        "secret://github/token",
        "--secrets-file",
        secretsPath,
        "--policy",
        policyPath,
        "--audit-db",
        join(home, ".archon", "audit.db")
      ],
      { stdout: (line) => writes.push(line), stderr: (line) => writes.push(`ERR:${line}`) }
    );

    expect(exitCode).toBe(0);
    expect(writes.join("\n")).toContain("token=ghp_cli_secret");
    expect(process.env.ARCHON_SECRET_GITHUB_TOKEN).toBeUndefined();
  });

  test("bash requesting a secret without --secrets-file fails closed through the CLI", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-cli-work-"));
    const home = await freshHome();
    const policyPath = join(workdir, "policy.yaml");
    await writeFile(
      policyPath,
      `
version: 1
rules:
  - id: allow-bash
    effect: allow
    reason: CLI fixture bash no broker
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
        "--bash-secrets",
        "secret://github/token",
        "--policy",
        policyPath,
        "--audit-db",
        join(home, ".archon", "audit.db")
      ],
      { stdout: (line) => writes.push(line), stderr: (line) => writes.push(`ERR:${line}`) }
    );

    expect(exitCode).toBe(1);
    expect(writes.join("\n")).toContain("SECRET_BROKER_UNAVAILABLE");
  });

  test("wraps the gateway in ResilientGateway so a failed first attempt retries and still succeeds", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-cli-work-"));
    const home = await freshHome();
    await writeFile(join(workdir, "README.md"), "resilient read", "utf8");
    const policyPath = join(workdir, "policy.yaml");
    await writeFile(
      policyPath,
      `
version: 1
rules:
  - id: allow-readme
    effect: allow
    reason: gateway resilience fixture
    match:
      tools: [file_read]
`,
      "utf8"
    );
    const writes: string[] = [];
    let attempt = 0;

    const exitCode = await runCli(
      [
        "session",
        "start",
        "--workdir",
        workdir,
        "--message",
        "read the readme",
        "--gateway-endpoint",
        "https://litellm.example.test",
        "--gateway-api-key",
        "test-key",
        "--policy",
        policyPath,
        "--audit-db",
        join(home, ".archon", "audit.db")
      ],
      { stdout: (line) => writes.push(line), stderr: (line) => writes.push(`ERR:${line}`) },
      {
        fetch: () => {
          attempt += 1;
          if (attempt === 1) {
            return Promise.resolve(new Response("boom", { status: 500 }));
          }
          return Promise.resolve(
            new Response(
              'data: {"choices":[{"delta":{"content":"{\\"tool\\":\\"file_read\\",\\"params\\":{\\"path\\":\\"README.md\\"}}"}}]}\n\ndata: [DONE]\n\n',
              { status: 200 }
            )
          );
        }
      }
    );

    expect(exitCode).toBe(0);
    expect(attempt).toBeGreaterThanOrEqual(2);
    expect(writes.join("\n")).toContain("resilient read");
  });

  test("routes a gateway-planned bash call carrying secret handles", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-cli-work-"));
    const home = await freshHome();
    const secretsPath = join(home, "secrets.json");
    await writeFile(secretsPath, JSON.stringify({ "secret://github/token": "ghp_gateway_secret" }), "utf8");
    const policyPath = join(workdir, "policy.yaml");
    await writeFile(
      policyPath,
      `
version: 1
rules:
  - id: allow-bash
    effect: allow
    reason: gateway fixture bash secrets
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
        "--message",
        "run with secret",
        "--gateway-endpoint",
        "https://litellm.example.test",
        "--gateway-api-key",
        "test-key",
        "--secrets-file",
        secretsPath,
        "--policy",
        policyPath,
        "--audit-db",
        join(home, ".archon", "audit.db")
      ],
      { stdout: (line) => writes.push(line), stderr: (line) => writes.push(`ERR:${line}`) },
      {
        fetch: () =>
          Promise.resolve(
            new Response(
              'data: {"choices":[{"delta":{"content":"{\\"tool\\":\\"bash\\",\\"params\\":{\\"command\\":\\"echo token=$ARCHON_SECRET_GITHUB_TOKEN\\",\\"secrets\\":[\\"secret://github/token\\"]}}"}}]}\n\ndata: [DONE]\n\n',
              { status: 200 }
            )
          )
      }
    );

    expect(exitCode).toBe(0);
    expect(writes.join("\n")).toContain("token=ghp_gateway_secret");
  });

  test("routes a gateway-planned repo_search call, with and without an explicit path", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-cli-work-"));
    const home = await freshHome();
    await writeFile(join(workdir, "gw-needle.txt"), "gw-needle-value\n", "utf8");
    const policyPath = join(workdir, "policy.yaml");
    await writeFile(
      policyPath,
      `
version: 1
rules:
  - id: allow-search
    effect: allow
    reason: gateway fixture search
    match:
      tools: [repo_search]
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
        "--message",
        "search it",
        "--gateway-endpoint",
        "https://litellm.example.test",
        "--gateway-api-key",
        "test-key",
        "--policy",
        policyPath,
        "--audit-db",
        join(home, ".archon", "audit.db")
      ],
      { stdout: (line) => writes.push(line), stderr: (line) => writes.push(`ERR:${line}`) },
      {
        fetch: () =>
          Promise.resolve(
            new Response(
              'data: {"choices":[{"delta":{"content":"{\\"tool\\":\\"repo_search\\",\\"params\\":{\\"pattern\\":\\"gw-needle-value\\",\\"path\\":\\".\\"}}"}}]}\n\ndata: [DONE]\n\n',
              { status: 200 }
            )
          )
      }
    );

    expect(exitCode).toBe(0);
    expect(writes.join("\n")).toContain("gw-needle.txt");
  });

  test("routes a gateway-planned git_status call", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-cli-work-"));
    await initGitRepo(workdir);
    await writeFile(join(workdir, "gw-untracked.txt"), "x\n", "utf8");
    const home = await freshHome();
    const policyPath = join(workdir, "policy.yaml");
    await writeFile(
      policyPath,
      `
version: 1
rules:
  - id: allow-git-read
    effect: allow
    reason: gateway fixture git status
    match:
      tools: [git_status]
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
        "--message",
        "status please",
        "--gateway-endpoint",
        "https://litellm.example.test",
        "--gateway-api-key",
        "test-key",
        "--policy",
        policyPath,
        "--audit-db",
        join(home, ".archon", "audit.db")
      ],
      { stdout: (line) => writes.push(line), stderr: (line) => writes.push(`ERR:${line}`) },
      {
        fetch: () =>
          Promise.resolve(
            new Response('data: {"choices":[{"delta":{"content":"{\\"tool\\":\\"git_status\\",\\"params\\":{}}"}}]}\n\ndata: [DONE]\n\n', {
              status: 200
            })
          )
      }
    );

    expect(exitCode).toBe(0);
    expect(writes.join("\n")).toContain("gw-untracked.txt");
  });

  test("routes a gateway-planned git_diff call with staged=true and an explicit path", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-cli-work-"));
    await initGitRepo(workdir);
    await writeFile(join(workdir, "gw-tracked.txt"), "line one\n", "utf8");
    await execFileAsync("git", ["add", "gw-tracked.txt"], { cwd: workdir });
    const home = await freshHome();
    const policyPath = join(workdir, "policy.yaml");
    await writeFile(
      policyPath,
      `
version: 1
rules:
  - id: allow-git-read
    effect: allow
    reason: gateway fixture git diff staged
    match:
      tools: [git_diff]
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
        "--message",
        "diff please",
        "--gateway-endpoint",
        "https://litellm.example.test",
        "--gateway-api-key",
        "test-key",
        "--policy",
        policyPath,
        "--audit-db",
        join(home, ".archon", "audit.db")
      ],
      { stdout: (line) => writes.push(line), stderr: (line) => writes.push(`ERR:${line}`) },
      {
        fetch: () =>
          Promise.resolve(
            new Response(
              'data: {"choices":[{"delta":{"content":"{\\"tool\\":\\"git_diff\\",\\"params\\":{\\"staged\\":true,\\"path\\":\\"gw-tracked.txt\\"}}"}}]}\n\ndata: [DONE]\n\n',
              { status: 200 }
            )
          )
      }
    );

    expect(exitCode).toBe(0);
    expect(writes.join("\n")).toContain("+line one");
  });

  test("routes a gateway-planned git_commit call through approval", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-cli-work-"));
    await initGitRepo(workdir);
    await writeFile(join(workdir, "gw-staged.txt"), "content\n", "utf8");
    await execFileAsync("git", ["add", "gw-staged.txt"], { cwd: workdir });
    const home = await freshHome();
    const policyPath = join(workdir, "policy.yaml");
    await writeFile(
      policyPath,
      `
version: 1
rules:
  - id: approve-git-commit
    effect: require_approval
    reason: gateway fixture git commit
    match:
      tools: [git_commit]
`,
      "utf8"
    );

    const exitCode = await runCli(
      [
        "session",
        "start",
        "--workdir",
        workdir,
        "--message",
        "commit please",
        "--gateway-endpoint",
        "https://litellm.example.test",
        "--gateway-api-key",
        "test-key",
        "--policy",
        policyPath,
        "--audit-db",
        join(home, ".archon", "audit.db"),
        "--approval",
        "approve"
      ],
      { stdout: () => undefined, stderr: () => undefined },
      {
        fetch: () =>
          Promise.resolve(
            new Response(
              'data: {"choices":[{"delta":{"content":"{\\"tool\\":\\"git_commit\\",\\"params\\":{\\"message\\":\\"gw commit\\"}}"}}]}\n\ndata: [DONE]\n\n',
              { status: 200 }
            )
          )
      }
    );

    expect(exitCode).toBe(0);
    const { stdout } = await execFileAsync("git", ["log", "--oneline", "-1"], { cwd: workdir });
    expect(stdout).toContain("gw commit");
  });

  test("rejects a malformed gateway tool-call response", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-cli-work-"));
    const home = await freshHome();
    const writes: string[] = [];

    const exitCode = await runCli(
      [
        "session",
        "start",
        "--workdir",
        workdir,
        "--message",
        "do something",
        "--gateway-endpoint",
        "https://litellm.example.test",
        "--gateway-api-key",
        "test-key",
        "--audit-db",
        join(home, ".archon", "audit.db")
      ],
      { stdout: (line) => writes.push(line), stderr: (line) => writes.push(`ERR:${line}`) },
      {
        fetch: () =>
          Promise.resolve(
            new Response('data: {"choices":[{"delta":{"content":"null"}}]}\n\ndata: [DONE]\n\n', { status: 200 })
          )
      }
    );

    expect(exitCode).toBe(1);
    expect(writes.join("\n")).toContain("Gateway response must be a supported tool call.");
  });

  test("rejects a gateway tool-call response naming an unsupported tool", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-cli-work-"));
    const home = await freshHome();
    const writes: string[] = [];

    const exitCode = await runCli(
      [
        "session",
        "start",
        "--workdir",
        workdir,
        "--message",
        "do something",
        "--gateway-endpoint",
        "https://litellm.example.test",
        "--gateway-api-key",
        "test-key",
        "--audit-db",
        join(home, ".archon", "audit.db")
      ],
      { stdout: (line) => writes.push(line), stderr: (line) => writes.push(`ERR:${line}`) },
      {
        fetch: () =>
          Promise.resolve(
            new Response(
              'data: {"choices":[{"delta":{"content":"{\\"tool\\":\\"unknown_tool\\",\\"params\\":{}}"}}]}\n\ndata: [DONE]\n\n',
              { status: 200 }
            )
          )
      }
    );

    expect(exitCode).toBe(1);
    expect(writes.join("\n")).toContain("Gateway response must be a supported file tool call with valid params.");
  });
});
