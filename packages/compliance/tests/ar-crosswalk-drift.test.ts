import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { parseCrosswalkEvidence, verifyCrosswalkEvidence } from "../src/index.js";

const DOC_PATH = join(process.cwd(), "docs", "compliance", "owasp-ar-crosswalk.md");

describe("parseCrosswalkEvidence (W18-1)", () => {
  test("extracts arId, file, and test-name substring from Evidence lines", () => {
    const markdown = [
      "### AR-02 — Tool Misuse",
      "- Evidence: `packages/tool-router/tests/bash-tool.test.ts` — \"cannot invoke networking commands\""
    ].join("\n");
    expect(parseCrosswalkEvidence(markdown)).toEqual([
      {
        arId: "AR-02",
        file: "packages/tool-router/tests/bash-tool.test.ts",
        testNameContains: "cannot invoke networking commands"
      }
    ]);
  });

  test("ignores prose lines that are not Evidence references", () => {
    const markdown = "### AR-01\nSome narrative text.\n- Evidence: `packages/foo/tests/bar.test.ts` — \"does the thing\"";
    expect(parseCrosswalkEvidence(markdown)).toHaveLength(1);
  });

  test("ignores Evidence-shaped lines inside fenced code blocks (documentation examples, not real claims)", () => {
    const markdown = [
      "### AR-01",
      "```",
      '- Evidence: `packages/<pkg>/tests/<file>.test.ts` — "<substring>"',
      "```",
      '- Evidence: `packages/foo/tests/bar.test.ts` — "a real claim"'
    ].join("\n");
    expect(parseCrosswalkEvidence(markdown)).toEqual([
      { arId: "AR-01", file: "packages/foo/tests/bar.test.ts", testNameContains: "a real claim" }
    ]);
  });
});

describe("verifyCrosswalkEvidence (doc-vs-code drift check, W18-1 probe)", () => {
  test("flags a missing evidence file", async () => {
    const markdown = '### AR-99\n- Evidence: `packages/does-not-exist/tests/nope.test.ts` — "anything"';
    const result = await verifyCrosswalkEvidence(markdown, { rootDir: process.cwd() });
    expect(result.ok).toBe(false);
    expect(result.errors[0]).toMatch(/AR-99/);
  });

  test("flags a test-name substring that does not appear in an existing evidence file", async () => {
    const markdown =
      '### AR-06\n- Evidence: `packages/tool-router/tests/bash-tool.test.ts` — "this exact string is not in the file"';
    const result = await verifyCrosswalkEvidence(markdown, { rootDir: process.cwd() });
    expect(result.ok).toBe(false);
    expect(result.errors[0]).toMatch(/AR-06/);
  });

  test("passes when every referenced evidence file+substring exists", async () => {
    const markdown = '### AR-06\n- Evidence: `packages/tool-router/tests/bash-tool.test.ts` — "denies network commands"';
    const result = await verifyCrosswalkEvidence(markdown, { rootDir: process.cwd() });
    expect(result).toMatchObject({ ok: true, checked: 1, errors: [] });
  });

  test("the shipped AR-01..AR-10 crosswalk doc has zero drift between its claims and the test suite", async () => {
    const markdown = await readFile(DOC_PATH, "utf8");
    const result = await verifyCrosswalkEvidence(markdown, { rootDir: process.cwd() });
    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
    // At least one evidence reference per AR-01..AR-10 category.
    expect(result.checked).toBeGreaterThanOrEqual(10);
  });
});
