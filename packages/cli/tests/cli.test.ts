import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { SQLiteAuditStore } from "@archon/audit";
import { runCli } from "../src/index.js";

describe("archon session start", () => {
  test("reads a file through policy evaluation and writes linked audit events", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-cli-work-"));
    const home = await mkdtemp(join(tmpdir(), "archon-cli-home-"));
    await writeFile(join(workdir, "README.md"), "hello from cli", "utf8");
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
      pathRegex: "^README\\\\.md$"
`,
      "utf8"
    );
    await mkdir(join(home, ".archon"), { recursive: true });

    const writes: string[] = [];
    const auditDb = join(home, ".archon", "audit.db");
    const exitCode = await runCli(
      ["session", "start", "--workdir", workdir, "--path", "README.md", "--policy", policyPath, "--audit-db", auditDb],
      { stdout: (line) => writes.push(line), stderr: (line) => writes.push(`ERR:${line}`) }
    );

    expect(exitCode).toBe(0);
    expect(writes.join("\n")).toContain("hello from cli");

    const marker = await readFile(join(workdir, "README.md"), "utf8");
    expect(marker).toBe("hello from cli");

    const audit = new SQLiteAuditStore(auditDb);
    const sessions = await audit.query({});
    expect(sessions.map((event) => event.eventType)).toEqual([
      "session_start",
      "policy_decision",
      "tool_call_completed",
      "session_end"
    ]);
    expect(sessions[2]?.payload).toMatchObject({
      policyDecision: { decision: "allow", matchedRuleId: "allow-readme" }
    });
  });

  test("denies reads when no policy rule explicitly allows them", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-cli-work-"));
    const home = await mkdtemp(join(tmpdir(), "archon-cli-home-"));
    await writeFile(join(workdir, "README.md"), "hello from cli", "utf8");
    await mkdir(join(home, ".archon"), { recursive: true });

    const writes: string[] = [];
    const auditDb = join(home, ".archon", "audit.db");
    const exitCode = await runCli(
      ["session", "start", "--workdir", workdir, "--path", "README.md", "--audit-db", auditDb],
      { stdout: (line) => writes.push(line), stderr: (line) => writes.push(`ERR:${line}`) }
    );

    expect(exitCode).toBe(1);
    expect(writes.join("\n")).toContain("POLICY_DENIED");

    const audit = new SQLiteAuditStore(auditDb);
    const sessions = await audit.query({});
    expect(sessions.map((event) => event.eventType)).toEqual(["session_start", "policy_decision", "tool_call_denied"]);
    expect(sessions[1]?.payload).toMatchObject({
      decision: { decision: "deny", matchedRuleId: null }
    });
  });

  test("routes a user message through LiteLLM gateway before file_read", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-cli-work-"));
    const home = await mkdtemp(join(tmpdir(), "archon-cli-home-"));
    await writeFile(join(workdir, "README.md"), "hello through gateway", "utf8");
    const policyPath = join(workdir, "policy.yaml");
    await writeFile(
      policyPath,
      `
version: 1
rules:
  - id: allow-readme
    effect: allow
    reason: gateway fixture read
    match:
      tools: [file_read]
      pathRegex: "^README\\\\.md$"
`,
      "utf8"
    );
    await mkdir(join(home, ".archon"), { recursive: true });
    const requests: Array<{ url: string; init: RequestInit }> = [];

    const writes: string[] = [];
    const auditDb = join(home, ".archon", "audit.db");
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
        auditDb
      ],
      { stdout: (line) => writes.push(line), stderr: (line) => writes.push(`ERR:${line}`) },
      {
        fetch: (url, init) => {
          requests.push({ url: typeof url === "string" ? url : url instanceof URL ? url.href : url.url, init: init ?? {} });
          return Promise.resolve(
            new Response('data: {"choices":[{"delta":{"content":"{\\"tool\\":\\"file_read\\",\\"params\\":{\\"path\\":\\"README.md\\"}}"}}]}\n\ndata: [DONE]\n\n', {
              status: 200
            })
          );
        }
      }
    );

    expect(exitCode).toBe(0);
    expect(writes.join("\n")).toContain("hello through gateway");
    expect(requests).toHaveLength(1);

    const audit = new SQLiteAuditStore(auditDb);
    const sessions = await audit.query({});
    expect(sessions.map((event) => event.eventType)).toEqual([
      "session_start",
      "llm_request",
      "llm_response",
      "policy_decision",
      "tool_call_completed",
      "session_end"
    ]);
    expect(sessions[4]?.payload).toMatchObject({
      tool: "file_read",
      policyDecision: { decision: "allow", matchedRuleId: "allow-readme" }
    });
  });

  test("routes gateway-planned file_write through approval", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-cli-work-"));
    const home = await mkdtemp(join(tmpdir(), "archon-cli-home-"));
    const policyPath = join(workdir, "policy.yaml");
    await writeFile(
      policyPath,
      `
version: 1
rules:
  - id: approve-writes
    effect: require_approval
    reason: gateway fixture write
    match:
      tools: [file_write]
`,
      "utf8"
    );
    await mkdir(join(home, ".archon"), { recursive: true });
    const writes: string[] = [];

    const exitCode = await runCli(
      [
        "session",
        "start",
        "--workdir",
        workdir,
        "--message",
        "write readme",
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
      { stdout: (line) => writes.push(line), stderr: (line) => writes.push(`ERR:${line}`) },
      {
        fetch: () =>
          Promise.resolve(
            new Response('data: {"choices":[{"delta":{"content":"{\\"tool\\":\\"file_write\\",\\"params\\":{\\"path\\":\\"README.md\\",\\"content\\":\\"from gateway\\\\n\\"}}"}}]}\n\ndata: [DONE]\n\n', {
              status: 200
            })
          )
      }
    );

    expect(exitCode).toBe(0);
    expect(await readFile(join(workdir, "README.md"), "utf8")).toBe("from gateway\n");
  });

  test("routes gateway-planned file_edit through approval", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-cli-work-"));
    const home = await mkdtemp(join(tmpdir(), "archon-cli-home-"));
    await writeFile(join(workdir, "README.md"), "before\n", "utf8");
    const policyPath = join(workdir, "policy.yaml");
    await writeFile(
      policyPath,
      `
version: 1
rules:
  - id: approve-edits
    effect: require_approval
    reason: gateway fixture edit
    match:
      tools: [file_edit]
`,
      "utf8"
    );
    await mkdir(join(home, ".archon"), { recursive: true });

    const exitCode = await runCli(
      [
        "session",
        "start",
        "--workdir",
        workdir,
        "--message",
        "edit readme",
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
            new Response('data: {"choices":[{"delta":{"content":"{\\"tool\\":\\"file_edit\\",\\"params\\":{\\"path\\":\\"README.md\\",\\"search\\":\\"before\\",\\"replace\\":\\"after\\"}}"}}]}\n\ndata: [DONE]\n\n', {
              status: 200
            })
          )
      }
    );

    expect(exitCode).toBe(0);
    expect(await readFile(join(workdir, "README.md"), "utf8")).toBe("after\n");
  });

  test("writes through CLI inline approval and records approval audit entries", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-cli-work-"));
    const home = await mkdtemp(join(tmpdir(), "archon-cli-home-"));
    const policyPath = join(workdir, "policy.yaml");
    await writeFile(
      policyPath,
      `
version: 1
rules:
  - id: approve-writes
    effect: require_approval
    reason: CLI fixture write approval
    match:
      tools: [file_write]
`,
      "utf8"
    );
    await mkdir(join(home, ".archon"), { recursive: true });

    const writes: string[] = [];
    const auditDb = join(home, ".archon", "audit.db");
    const exitCode = await runCli(
      [
        "session",
        "start",
        "--workdir",
        workdir,
        "--write-path",
        "README.md",
        "--content",
        "approved\n",
        "--policy",
        policyPath,
        "--audit-db",
        auditDb,
        "--approval",
        "approve",
        "--approver",
        "alice@example.test"
      ],
      { stdout: (line) => writes.push(line), stderr: (line) => writes.push(`ERR:${line}`) }
    );

    expect(exitCode).toBe(0);
    expect(writes.join("\n")).toContain("--- /dev/null");
    expect(writes.join("\n")).toContain("+approved");
    expect(await readFile(join(workdir, "README.md"), "utf8")).toBe("approved\n");

    const audit = new SQLiteAuditStore(auditDb);
    const sessions = await audit.query({});
    expect(sessions.map((event) => event.eventType)).toEqual([
      "session_start",
      "policy_decision",
      "approval_requested",
      "approval_granted",
      "tool_call_completed",
      "session_end"
    ]);
    expect(sessions[3]?.payload).toMatchObject({ approverId: "alice@example.test" });
    expect(sessions[4]?.payload).toMatchObject({
      tool: "file_write",
      policyDecision: { decision: "require_approval", matchedRuleId: "approve-writes" }
    });
  });

  test("blocks write execution until the CLI approval prompt resolves", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-cli-work-"));
    const home = await mkdtemp(join(tmpdir(), "archon-cli-home-"));
    const policyPath = join(workdir, "policy.yaml");
    await writeFile(
      policyPath,
      `
version: 1
rules:
  - id: approve-writes
    effect: require_approval
    reason: CLI fixture write approval
    match:
      tools: [file_write]
`,
      "utf8"
    );
    await mkdir(join(home, ".archon"), { recursive: true });
    let approve!: (decision: "approve") => void;
    let markApprovalStarted!: () => void;
    const approvalStarted = new Promise<void>((resolve) => {
      markApprovalStarted = resolve;
    });
    const approvalDecision = new Promise<"approve">((resolve) => {
      approve = resolve;
    });

    const pending = runCli(
      [
        "session",
        "start",
        "--workdir",
        workdir,
        "--write-path",
        "README.md",
        "--content",
        "approved later\n",
        "--policy",
        policyPath,
        "--audit-db",
        join(home, ".archon", "audit.db")
      ],
      { stdout: () => undefined, stderr: () => undefined },
      {
        approvalPrompt: async () => {
          markApprovalStarted();
          return await approvalDecision;
        }
      }
    );
    await approvalStarted;

    await expect(readFile(join(workdir, "README.md"), "utf8")).rejects.toThrow();
    approve("approve");

    await expect(pending).resolves.toBe(0);
    await expect(readFile(join(workdir, "README.md"), "utf8")).resolves.toBe("approved later\n");
  });

  test("rejected CLI approval does not write and leaves the session ready to re-plan", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-cli-work-"));
    const home = await mkdtemp(join(tmpdir(), "archon-cli-home-"));
    const policyPath = join(workdir, "policy.yaml");
    await writeFile(
      policyPath,
      `
version: 1
rules:
  - id: approve-writes
    effect: require_approval
    reason: CLI fixture write approval
    match:
      tools: [file_write]
`,
      "utf8"
    );
    await mkdir(join(home, ".archon"), { recursive: true });

    const writes: string[] = [];
    const auditDb = join(home, ".archon", "audit.db");
    const exitCode = await runCli(
      [
        "session",
        "start",
        "--workdir",
        workdir,
        "--write-path",
        "README.md",
        "--content",
        "rejected\n",
        "--policy",
        policyPath,
        "--audit-db",
        auditDb,
        "--approval",
        "reject"
      ],
      { stdout: (line) => writes.push(line), stderr: (line) => writes.push(`ERR:${line}`) }
    );

    expect(exitCode).toBe(1);
    expect(writes.join("\n")).toContain("APPROVAL_REJECTED");
    await expect(readFile(join(workdir, "README.md"), "utf8")).rejects.toThrow();

    const audit = new SQLiteAuditStore(auditDb);
    const sessions = await audit.query({});
    expect(sessions.map((event) => event.eventType)).toEqual([
      "session_start",
      "policy_decision",
      "approval_requested",
      "approval_rejected",
      "tool_call_denied"
    ]);
  });
});

describe("archon audit events", () => {
  test("lists events for a session in sequence order with event types", async () => {
    const home = await mkdtemp(join(tmpdir(), "archon-cli-home-"));
    await mkdir(join(home, ".archon"), { recursive: true });
    const auditDb = join(home, ".archon", "audit.db");
    const audit = new SQLiteAuditStore(auditDb);
    await audit.append({
      sessionId: "sess_cli",
      eventType: "session_start",
      actorId: "user-1",
      payload: {},
      timestamp: new Date("2026-07-04T10:00:00.000Z")
    });
    await audit.append({
      sessionId: "sess_cli",
      eventType: "approval_granted",
      actorId: "user-1",
      payload: { actionId: "act_1", diffHash: "abc" },
      timestamp: new Date("2026-07-04T10:00:01.000Z")
    });
    const writes: string[] = [];

    const exitCode = await runCli(["audit", "events", "--session", "sess_cli", "--audit-db", auditDb], {
      stdout: (line) => writes.push(line),
      stderr: (line) => writes.push(`ERR:${line}`)
    });

    expect(exitCode).toBe(0);
    expect(writes).toEqual([
      "1 2026-07-04T10:00:00.000Z session_start user-1",
      "2 2026-07-04T10:00:01.000Z approval_granted user-1"
    ]);
  });
});

describe("archon policy validate", () => {
  test("exits zero for valid YAML policy", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-cli-policy-"));
    const policyPath = join(workdir, "policy.yaml");
    await writeFile(
      policyPath,
      `
version: 1
rules:
  - id: allow-read
    effect: allow
    reason: explicit test allow
    match:
      tools: [file_read]
`,
      "utf8"
    );
    const writes: string[] = [];

    const exitCode = await runCli(["policy", "validate", policyPath], {
      stdout: (line) => writes.push(line),
      stderr: (line) => writes.push(`ERR:${line}`)
    });

    expect(exitCode).toBe(0);
    expect(writes.join("\n")).toContain("Policy valid");
  });

  test("exits non-zero with offending rule for malformed YAML policy", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-cli-policy-"));
    const policyPath = join(workdir, "bad-policy.yaml");
    await writeFile(
      policyPath,
      `
version: 1
rules:
  - id: bad-regex
    effect: allow
    reason: broken fixture
    match:
      pathRegex: "["
`,
      "utf8"
    );
    const writes: string[] = [];

    const exitCode = await runCli(["policy", "validate", policyPath], {
      stdout: (line) => writes.push(line),
      stderr: (line) => writes.push(`ERR:${line}`)
    });

    expect(exitCode).toBe(1);
    expect(writes.join("\n")).toMatch(/bad-regex.*pathRegex/i);
  });

  test("prints usage for missing policy path and unknown commands", async () => {
    const writes: string[] = [];
    await expect(
      runCli(["policy", "validate"], {
        stdout: (line) => writes.push(line),
        stderr: (line) => writes.push(`ERR:${line}`)
      })
    ).resolves.toBe(2);
    await expect(
      runCli(["bogus"], {
        stdout: (line) => writes.push(line),
        stderr: (line) => writes.push(`ERR:${line}`)
      })
    ).resolves.toBe(2);
    expect(writes.join("\n")).toContain("Usage:");
  });

  test("reports invalid session start arguments", async () => {
    const writes: string[] = [];

    const exitCode = await runCli(["session", "start", "--workdir"], {
      stdout: (line) => writes.push(line),
      stderr: (line) => writes.push(`ERR:${line}`)
    });

    expect(exitCode).toBe(1);
    expect(writes.join("\n")).toContain("Invalid argument near --workdir");
  });

  test("reports invalid write and approval arguments", async () => {
    const writes: string[] = [];

    await expect(
      runCli(["session", "start", "--workdir", "/tmp/work", "--write-path", "README.md"], {
        stdout: (line) => writes.push(line),
        stderr: (line) => writes.push(`ERR:${line}`)
      })
    ).resolves.toBe(1);
    await expect(
      runCli(
        [
          "session",
          "start",
          "--workdir",
          "/tmp/work",
          "--write-path",
          "README.md",
          "--content",
          "x",
          "--approval",
          "maybe"
        ],
        {
          stdout: (line) => writes.push(line),
          stderr: (line) => writes.push(`ERR:${line}`)
        }
      )
    ).resolves.toBe(1);
    expect(writes.join("\n")).toContain("--content is required");
    expect(writes.join("\n")).toContain("--approval must be approve or reject");
  });
});
