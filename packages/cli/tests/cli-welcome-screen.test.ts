import { describe, expect, test } from "vitest";
import { renderAsciiBanner, renderWelcomeScreen, runCli } from "../src/index.js";

/**
 * CLI UX pass (post-review): running `archon` with no arguments used to dump
 * the full usage reference to stderr and exit 2 — styled and behaving like
 * an error, even though "just run archon" isn't a mistake. This replaces
 * that with a welcoming home screen (real ASCII-art banner, a curated
 * command overview, a hint to `archon --help` for the full reference) that
 * exits 0. `archon --help`/`-h`/`help` now show the full reference
 * explicitly, and an unrecognized command gets a short, specific error
 * instead of the same full dump.
 */
describe("archon (no arguments): welcome screen", () => {
  test("exits 0 and prints an ASCII-art banner, not an error", async () => {
    const writes: string[] = [];
    const errs: string[] = [];

    const exitCode = await runCli([], { stdout: (line) => writes.push(line), stderr: (line) => errs.push(line) });

    expect(exitCode).toBe(0);
    expect(errs).toEqual([]);
    const output = writes.join("\n");
    expect(output).toContain("ARCHON");
    // The banner is genuine multi-line block-letter ASCII art, not just the
    // plain colorized wordmark `renderLaunchIntro` produces elsewhere.
    expect(output.split("\n").filter((line) => line.includes("█")).length).toBeGreaterThan(3);
  });

  test("shows a curated command overview and points to --help for the full reference", async () => {
    const writes: string[] = [];

    await runCli([], { stdout: (line) => writes.push(line), stderr: () => undefined });

    const output = writes.join("\n");
    expect(output).toContain("chat");
    expect(output).toContain("extension list");
    expect(output).toMatch(/archon --help/u);
  });

  test("renderAsciiBanner is genuine multi-line block-letter art with and without color", () => {
    const colored = renderAsciiBanner({ color: true });
    const plain = renderAsciiBanner({ color: false });

    expect(colored).toContain("[");
    expect(plain).not.toContain("[");
    const bannerLines = plain.split("\n");
    expect(bannerLines.length).toBeGreaterThanOrEqual(6);
    for (const line of bannerLines) {
      expect(line.length).toBeGreaterThan(10);
    }
  });

  test("renderWelcomeScreen includes the banner and the curated command list", () => {
    const screen = renderWelcomeScreen({ color: false });

    expect(screen).toContain(renderAsciiBanner({ color: false }));
    expect(screen).toContain("archon chat");
    expect(screen).toContain("archon --help");
  });
});

describe("archon --help / -h / help", () => {
  test("--help prints the full usage reference and exits 0", async () => {
    const writes: string[] = [];

    const exitCode = await runCli(["--help"], { stdout: (line) => writes.push(line), stderr: () => undefined });

    expect(exitCode).toBe(0);
    const output = writes.join("\n");
    expect(output).toContain("archon session start");
    expect(output).toContain("archon extension list");
  });

  test("-h and help behave identically to --help", async () => {
    for (const arg of ["-h", "help"]) {
      const writes: string[] = [];
      const exitCode = await runCli([arg], { stdout: (line) => writes.push(line), stderr: () => undefined });
      expect(exitCode, arg).toBe(0);
      expect(writes.join("\n"), arg).toContain("archon session start");
    }
  });
});

describe("archon <unknown command>", () => {
  test("prints a short, specific error and hints at --help, instead of dumping the full usage reference", async () => {
    const writes: string[] = [];
    const errs: string[] = [];

    const exitCode = await runCli(["frobnicate"], { stdout: (line) => writes.push(line), stderr: (line) => errs.push(line) });

    expect(exitCode).toBe(2);
    const errOutput = errs.join("\n");
    expect(errOutput).toContain("Unknown command");
    expect(errOutput).toContain("frobnicate");
    expect(errOutput).toMatch(/archon --help/u);
    // The old behavior dumped every usage line for any bad invocation; this
    // asserts that regression doesn't come back.
    expect(errOutput).not.toContain("archon session start");
  });
});
