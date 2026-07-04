import { execFile } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { ToolResult } from "@archon/core";
import { describe, expect, test } from "vitest";
import {
  createGitCommitTool,
  createGitDiffTool,
  createGitStatusTool,
  createRepoSearchTool,
  type ApprovalPreparation
} from "../src/index.js";

const execFileAsync = promisify(execFile);

function requirePrepared(prepared: ApprovalPreparation | ToolResult): ApprovalPreparation {
  if ("error" in prepared) {
    throw new Error("prepareApproval unexpectedly failed");
  }
  return prepared;
}

function context(workdir: string) {
  return {
    sessionId: "sess_git",
    userId: "user-1",
    workdir,
    auditEmitter: {
      emit: () => Promise.resolve()
    }
  };
}

async function initGitRepo(workdir: string): Promise<void> {
  await execFileAsync("git", ["init", "--quiet"], { cwd: workdir });
  await execFileAsync("git", ["-c", "user.email=archon@example.test", "-c", "user.name=Archon Agent", "commit", "--allow-empty", "-m", "init"], {
    cwd: workdir
  });
}

describe("createRepoSearchTool", () => {
  test("is a read-category, ring-3 tool", () => {
    const tool = createRepoSearchTool();
    expect(tool.category).toBe("read");
    expect(tool.defaultRing).toBe(3);
  });

  test("ranks files by match count, descending", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-search-"));
    await writeFile(join(workdir, "a.txt"), "needle one\nnot it\nneedle two\n", "utf8");
    await writeFile(join(workdir, "b.txt"), "needle only once\n", "utf8");
    const tool = createRepoSearchTool();

    const result = await tool.execute({ pattern: "needle" }, context(workdir));

    expect(result.error).toBeUndefined();
    const content = result.content as { matches: Array<{ path: string; lineNumber: number; line: string }> };
    expect(content.matches).toHaveLength(3);
    expect(content.matches[0]?.path).toContain("a.txt");
    expect(content.matches[1]?.path).toContain("a.txt");
    expect(content.matches[2]?.path).toContain("b.txt");
  });

  test("returns no matches without error when the pattern is absent", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-search-"));
    await writeFile(join(workdir, "a.txt"), "nothing here\n", "utf8");
    const tool = createRepoSearchTool();

    const result = await tool.execute({ pattern: "no-such-pattern" }, context(workdir));

    expect(result.error).toBeUndefined();
    expect(result.content).toMatchObject({ matches: [] });
  });

  test("rejects a search path outside the workspace", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-search-"));
    const tool = createRepoSearchTool();

    const result = await tool.execute({ pattern: "x", path: "../" }, context(workdir));

    expect(result.error).toMatchObject({ code: "PATH_OUTSIDE_WORKDIR" });
  });
});

describe("createGitStatusTool", () => {
  test("reports untracked and modified files", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-git-"));
    await initGitRepo(workdir);
    await writeFile(join(workdir, "new.txt"), "new file\n", "utf8");
    const tool = createGitStatusTool();

    const result = await tool.execute({}, context(workdir));

    expect(result.error).toBeUndefined();
    const content = result.content as { entries: Array<{ path: string; status: string }> };
    expect(content.entries).toContainEqual({ path: "new.txt", status: "??" });
  });
});

describe("createGitDiffTool", () => {
  test("shows unstaged changes", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-git-"));
    await initGitRepo(workdir);
    await writeFile(join(workdir, "tracked.txt"), "line one\n", "utf8");
    await execFileAsync("git", ["add", "tracked.txt"], { cwd: workdir });
    await execFileAsync(
      "git",
      ["-c", "user.email=archon@example.test", "-c", "user.name=Archon Agent", "commit", "-m", "add tracked"],
      { cwd: workdir }
    );
    await writeFile(join(workdir, "tracked.txt"), "line one\nline two\n", "utf8");
    const tool = createGitDiffTool();

    const result = await tool.execute({}, context(workdir));

    expect(result.error).toBeUndefined();
    const diffOutput: string = typeof result.content === "string" ? result.content : "";
    expect(diffOutput).toContain("+line two");
  });
});

describe("createGitCommitTool", () => {
  test("commits only after approval, gated like file_write", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-git-"));
    await initGitRepo(workdir);
    await writeFile(join(workdir, "staged.txt"), "content\n", "utf8");
    await execFileAsync("git", ["add", "staged.txt"], { cwd: workdir });
    const tool = createGitCommitTool();

    const prepared = requirePrepared(await tool.prepareApproval({ message: "add staged file" }, context(workdir)));
    expect(prepared.diff).toContain("+content");
    expect(prepared.description).toContain("add staged file");

    const result = await tool.execute(
      { ...prepared.applyParams, approvedDiffHash: prepared.diffHash },
      context(workdir)
    );

    expect(result.error).toBeUndefined();
    const { stdout } = await execFileAsync("git", ["log", "--oneline", "-1"], { cwd: workdir });
    expect(stdout).toContain("add staged file");
  });

  test("refuses to commit when nothing is staged", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-git-"));
    await initGitRepo(workdir);
    const tool = createGitCommitTool();

    const prepared = await tool.prepareApproval({ message: "nothing to commit" }, context(workdir));

    if (!("error" in prepared)) {
      throw new Error("expected NOTHING_STAGED failure");
    }
    expect(prepared.error.code).toBe("NOTHING_STAGED");
  });

  test("rejects a stale approval when staged content changed after approval", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-git-"));
    await initGitRepo(workdir);
    await writeFile(join(workdir, "staged.txt"), "content\n", "utf8");
    await execFileAsync("git", ["add", "staged.txt"], { cwd: workdir });
    const tool = createGitCommitTool();
    const prepared = requirePrepared(await tool.prepareApproval({ message: "add staged file" }, context(workdir)));

    await writeFile(join(workdir, "staged.txt"), "different content\n", "utf8");
    await execFileAsync("git", ["add", "staged.txt"], { cwd: workdir });

    const result = await tool.execute(
      { ...prepared.applyParams, approvedDiffHash: prepared.diffHash },
      context(workdir)
    );

    expect(result.error).toMatchObject({ code: "APPROVAL_STALE" });
  });
});
