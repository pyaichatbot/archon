import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { runCli } from "../src/index.js";

const packageJsonPath = join(dirname(fileURLToPath(import.meta.url)), "..", "package.json");

describe("archon --version / archon version (W18-5 release readiness)", () => {
  test("--version prints the CLI's own package.json version and exits 0", async () => {
    const pkg = JSON.parse(await readFile(packageJsonPath, "utf8")) as { version: string };
    const writes: string[] = [];

    const exitCode = await runCli(["--version"], { stdout: (line) => writes.push(line), stderr: () => undefined });

    expect(exitCode).toBe(0);
    expect(writes).toEqual([`archon ${pkg.version}`]);
  });

  test("the `version` subcommand behaves identically to --version", async () => {
    const pkg = JSON.parse(await readFile(packageJsonPath, "utf8")) as { version: string };
    const writes: string[] = [];

    const exitCode = await runCli(["version"], { stdout: (line) => writes.push(line), stderr: () => undefined });

    expect(exitCode).toBe(0);
    expect(writes).toEqual([`archon ${pkg.version}`]);
  });

  test("-v is a short alias for --version", async () => {
    const writes: string[] = [];
    const exitCode = await runCli(["-v"], { stdout: (line) => writes.push(line), stderr: () => undefined });
    expect(exitCode).toBe(0);
    expect(writes[0]).toMatch(/^archon \d+\.\d+\.\d+/u);
  });
});
