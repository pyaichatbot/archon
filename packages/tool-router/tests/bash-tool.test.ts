import { mkdir, mkdtemp, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { createBashTool } from "../src/index.js";

function context(workdir: string) {
  return {
    sessionId: "sess_bash",
    userId: "user-1",
    workdir,
    auditEmitter: {
      emit: () => Promise.resolve()
    }
  };
}

describe("createBashTool", () => {
  test("is registered as an exec-category, ring-1 tool", () => {
    const tool = createBashTool();
    expect(tool.category).toBe("exec");
    expect(tool.defaultRing).toBe(1);
  });

  test("runs a command inside the workspace and returns stdout/exit code", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-bash-"));
    const tool = createBashTool();

    const result = await tool.execute({ command: "echo hello-archon" }, context(workdir));

    expect(result.error).toBeUndefined();
    expect(result.content).toMatchObject({ stdout: "hello-archon\n", exitCode: 0 });
  });

  test("surfaces a non-zero exit code as a normal result, not a tool error", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-bash-"));
    const tool = createBashTool();

    const result = await tool.execute({ command: "exit 3" }, context(workdir));

    expect(result.error).toBeUndefined();
    expect(result.content).toMatchObject({ exitCode: 3 });
  });

  test("denies cwd outside the session workspace", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-bash-"));
    const tool = createBashTool();

    const result = await tool.execute({ command: "echo hi", cwd: "../" }, context(workdir));

    expect(result.error).toMatchObject({ code: "CWD_OUTSIDE_WORKSPACE" });
  });

  test("denies cwd that escapes the workspace via a symlink", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-bash-"));
    const outside = await mkdtemp(join(tmpdir(), "archon-bash-outside-"));
    await symlink(outside, join(workdir, "escape"));
    const tool = createBashTool();

    const result = await tool.execute({ command: "echo hi", cwd: "escape" }, context(workdir));

    expect(result.error).toMatchObject({ code: "CWD_OUTSIDE_WORKSPACE" });
  });

  test("denies network commands", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-bash-"));
    const tool = createBashTool();

    for (const command of ["curl https://example.test", "wget https://example.test", "nc -l 1234"]) {
      const result = await tool.execute({ command }, context(workdir));
      expect(result.error).toMatchObject({ code: "NETWORK_BLOCKED" });
    }
  });

  test("denies absolute-path targets outside the workspace, e.g. rm -rf /", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-bash-"));
    const tool = createBashTool();

    const result = await tool.execute({ command: "rm -rf /" }, context(workdir));

    expect(result.error).toMatchObject({ code: "PATH_OUTSIDE_WORKSPACE" });
  });

  test("denies background processes", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-bash-"));
    const tool = createBashTool();

    const result = await tool.execute({ command: "sleep 30 &" }, context(workdir));

    expect(result.error).toMatchObject({ code: "BACKGROUND_BLOCKED" });
  });

  test("enforces a timeout and kills long-running commands", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-bash-"));
    const tool = createBashTool({ timeoutMs: 150 });

    const result = await tool.execute({ command: "sleep 5" }, context(workdir));

    expect(result.error).toMatchObject({ code: "TIMEOUT" });
  }, 10_000);

  test("enforces an output size limit", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-bash-"));
    const tool = createBashTool({ maxOutputBytes: 16 });

    const result = await tool.execute({ command: "printf 'x%.0s' {1..1000}" }, context(workdir));

    expect(result.error).toMatchObject({ code: "OUTPUT_TOO_LARGE" });
  });

  test("runs relative to a nested cwd within the workspace", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-bash-"));
    await mkdir(join(workdir, "nested"), { recursive: true });
    const tool = createBashTool();

    const result = await tool.execute({ command: "pwd", cwd: "nested" }, context(workdir));

    expect(result.content).toMatchObject({ exitCode: 0 });
    const content = result.content as { stdout: string };
    expect(content.stdout.trim().endsWith("nested")).toBe(true);
  });

  test("rejects invalid params", async () => {
    const tool = createBashTool();
    const result = await tool.execute({ command: 42 }, context("/tmp"));
    expect(result.error).toMatchObject({ code: "INVALID_PARAMS" });
  });
});
