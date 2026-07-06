import { describe, expect, test } from "vitest";
import { runCli } from "../src/index.js";

/**
 * `archon extension list` (W19-review-fix): closes a code-review finding
 * that `@archon/sdk` and its 11 first-party extensions were reachable only
 * from the SDK package's own tests/examples, never from any real end-user
 * surface. This is intentionally a small, read-only command — it lists the
 * built-in first-party extensions via `@archon/sdk`'s `FIRST_PARTY_EXTENSIONS`
 * for real, so the CLI is a genuine consumer of the SDK, not just its test
 * suite.
 */
describe("archon extension list", () => {
  test("lists at least 10 first-party extensions as JSON with name and minAllowedRing", async () => {
    const writes: string[] = [];

    const exitCode = await runCli(["extension", "list"], { stdout: (line) => writes.push(line), stderr: () => undefined });

    expect(exitCode).toBe(0);
    const extensions = JSON.parse(writes.join("\n")) as Array<{ name: string; minAllowedRing: number }>;
    expect(extensions.length).toBeGreaterThanOrEqual(10);
    expect(extensions.map((entry) => entry.name)).toContain("github");
    expect(extensions.map((entry) => entry.name)).toContain("pagerduty");
    for (const entry of extensions) {
      expect(typeof entry.name).toBe("string");
      expect(typeof entry.minAllowedRing).toBe("number");
    }
  });

  test("the list is sorted by name for stable, diffable output", async () => {
    const writes: string[] = [];

    await runCli(["extension", "list"], { stdout: (line) => writes.push(line), stderr: () => undefined });

    const extensions = JSON.parse(writes.join("\n")) as Array<{ name: string }>;
    const names = extensions.map((entry) => entry.name);
    expect(names).toEqual([...names].sort());
  });
});
