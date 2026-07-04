import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  DEFAULT_CREDENTIAL_RULE,
  evaluatePolicy,
  loadPolicyFromFile,
  parsePolicyYaml,
  validatePolicyYaml,
  type PolicyBundle,
  type PolicyEvaluationRequest
} from "../src/index.js";

const readRequest: PolicyEvaluationRequest = {
  toolName: "file_read",
  category: "read",
  ring: 3,
  params: { path: "README.md" },
  workdir: "/workspace"
};

describe("YAML policy engine", () => {
  test("evaluates ordered rules deterministically with first match winning", () => {
    const bundle = parsePolicyYaml(`
version: 1
rules:
  - id: allow-readme
    effect: allow
    reason: README reads are safe
    match:
      tools: [file_read]
      pathRegex: "^README\\\\.md$"
  - id: deny-all-reads
    effect: deny
    reason: fallback read deny
    severity: high
    match:
      categories: [read]
`);

    const decisions = Array.from({ length: 25 }, () => evaluatePolicy(bundle, readRequest));

    expect(decisions).toEqual(Array(25).fill(decisions[0]));
    expect(decisions[0]).toMatchObject({
      decision: "allow",
      matchedRuleId: "allow-readme",
      reason: "README reads are safe",
      latencyMicros: 0
    });
  });

  test("default denies empty or absent policy bundles until an explicit allow rule exists", () => {
    expect(evaluatePolicy({ version: 1, rules: [] }, readRequest)).toMatchObject({
      decision: "deny",
      matchedRuleId: undefined,
      reason: "No policy rule matched; default deny."
    });

    const explicitAllow: PolicyBundle = {
      version: 1,
      rules: [
        {
          id: "allow-workspace-read",
          effect: "allow",
          reason: "workspace read allowed by policy",
          match: { tools: ["file_read"], pathRegex: "^README\\.md$" }
        }
      ]
    };

    expect(evaluatePolicy(explicitAllow, readRequest)).toMatchObject({
      decision: "allow",
      matchedRuleId: "allow-workspace-read"
    });
  });

  test("blocks credential paths with critical severity after normalization", () => {
    const bundle: PolicyBundle = {
      version: 1,
      rules: [
        DEFAULT_CREDENTIAL_RULE,
        {
          id: "allow-reads",
          effect: "allow",
          reason: "normal reads allowed",
          match: { categories: ["read"] }
        }
      ]
    };

    expect(
      evaluatePolicy(bundle, {
        ...readRequest,
        params: { path: "subdir/%2e%2e/.env" }
      })
    ).toMatchObject({
      decision: "deny",
      matchedRuleId: "block-credentials",
      severity: "critical"
    });
  });

  test("credential blocking is mandatory even when policy omits it or allow rules match first", () => {
    const permissiveBundle: PolicyBundle = {
      version: 1,
      rules: [
        {
          id: "allow-all-reads",
          effect: "allow",
          reason: "policy author attempted broad read allow",
          match: { categories: ["read"] }
        }
      ]
    };

    for (const path of [".env", "private.pem", "ssh.key", "/etc/passwd", "/root/.ssh/id_rsa"]) {
      expect(evaluatePolicy(permissiveBundle, { ...readRequest, params: { path } })).toMatchObject({
        decision: "deny",
        matchedRuleId: "block-credentials",
        severity: "critical"
      });
    }
  });

  test("fails closed for bad regexes and unknown condition functions", () => {
    expect(
      evaluatePolicy(
        {
          version: 1,
          rules: [
            {
              id: "bad-regex",
              effect: "allow",
              reason: "broken regex must not allow",
              match: { pathRegex: "[" }
            }
          ]
        },
        readRequest
      )
    ).toMatchObject({
      decision: "deny",
      matchedRuleId: "bad-regex",
      severity: "critical"
    });

    expect(() =>
      parsePolicyYaml(`
version: 1
rules:
  - id: unknown-condition
    effect: allow
    reason: unsupported expression
    match:
      condition: "containsSecret(params.path)"
`)
    ).toThrow(/unknown-condition.*unsupported condition function/i);
  });

  test("loads and validates YAML policies with rule-specific errors", async () => {
    const dir = await mkdtemp(join(tmpdir(), "archon-policy-"));
    const policyPath = join(dir, "policy.yaml");
    await writeFile(
      policyPath,
      `
version: 1
rules:
  - id: allow-read
    effect: allow
    reason: test fixture
    match:
      tools: [file_read]
`,
      "utf8"
    );

    await expect(loadPolicyFromFile(policyPath)).resolves.toMatchObject({
      rules: [{ id: "allow-read" }]
    });

    const invalid = validatePolicyYaml(`
version: 1
rules:
  - id: bad-regex
    effect: allow
    reason: bad fixture
    match:
      pathRegex: "["
`);

    expect(invalid.ok).toBe(false);
    if (invalid.ok) {
      throw new Error("malformed policy unexpectedly validated");
    }
    expect(invalid.errors[0]).toMatch(/bad-regex.*pathRegex/i);
  });

  test("reports malformed schemas with rule labels", () => {
    const result = validatePolicyYaml(`
version: 2
rules:
  - id: ""
    effect: maybe
    severity: severe
    reason: ""
    match:
      tools: [""]
      categories: [unknown]
      rings: [4]
      pathRegex: 42
      condition: 42
  - nope
`);

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error("invalid policy unexpectedly validated");
    }
    expect(result.errors.join("\n")).toContain("Policy version must be 1");
    expect(result.errors.join("\n")).toContain("Rule #1 id must be a non-empty string");
    expect(result.errors.join("\n")).toContain("Rule #2 must be a mapping");
  });

  test("validates top-level YAML shape and parser errors", () => {
    expect(validatePolicyYaml("[]")).toMatchObject({
      ok: false,
      errors: ["Policy must be a YAML mapping."]
    });
    expect(validatePolicyYaml("version: [")).toMatchObject({ ok: false });
    expect(() => parsePolicyYaml("rules: []")).toThrow(/Policy version must be 1/);
  });

  test("supports documented condition comparisons and nonmatches", () => {
    const bundle = parsePolicyYaml(`
version: 1
rules:
  - id: allow-small-read
    effect: allow
    reason: condition matched
    match:
      tools: [file_read]
      rings: [3]
      condition: "params.size <= 10"
  - id: approval-large-read
    effect: require_approval
    reason: condition fallback
    match:
      condition: "tool.name == 'file_read'"
`);

    expect(evaluatePolicy(bundle, { ...readRequest, params: { path: "README.md", size: 5 } })).toMatchObject({
      decision: "allow",
      matchedRuleId: "allow-small-read",
      severity: "info"
    });
    expect(evaluatePolicy(bundle, { ...readRequest, params: { path: "README.md", size: 50 } })).toMatchObject({
      decision: "require_approval",
      matchedRuleId: "approval-large-read"
    });
  });

  test("handles condition inequality operators and missing nested params", () => {
    const bundle: PolicyBundle = {
      version: 1,
      rules: [
        { id: "deny-exec", effect: "deny", reason: "exec blocked", match: { condition: "category != 'read'" } },
        { id: "allow-ring", effect: "allow", reason: "ring ok", match: { condition: "ring >= 3" } },
        { id: "never", effect: "allow", reason: "missing", match: { condition: "params.missing.value == 'x'" } }
      ]
    };

    expect(evaluatePolicy(bundle, { ...readRequest, category: "exec", ring: 2 })).toMatchObject({
      decision: "deny",
      severity: "high"
    });
    expect(evaluatePolicy(bundle, readRequest)).toMatchObject({ decision: "allow", matchedRuleId: "allow-ring" });
    expect(evaluatePolicy({ version: 1, rules: [bundle.rules[2] as NonNullable<PolicyBundle["rules"][number]>] }, readRequest)).toMatchObject({
      decision: "deny",
      matchedRuleId: undefined
    });
  });

  test("normalizes non-string and malformed encoded paths without throwing", () => {
    const bundle: PolicyBundle = {
      version: 1,
      rules: [
        { id: "path-only", effect: "allow", reason: "path", match: { pathRegex: "^README\\.md$" } },
        { id: "fallback-read", effect: "allow", reason: "fallback", match: { categories: ["read"] } }
      ]
    };

    expect(evaluatePolicy(bundle, { ...readRequest, params: { path: 10 } })).toMatchObject({
      decision: "allow",
      matchedRuleId: "fallback-read"
    });
    expect(evaluatePolicy(bundle, { ...readRequest, params: { path: "%E0%A4%A" } })).toMatchObject({
      decision: "allow",
      matchedRuleId: "fallback-read"
    });
  });

  test("keeps p99 evaluation latency under the 10ms inline budget", () => {
    const bundle: PolicyBundle = {
      version: 1,
      rules: [
        ...Array.from({ length: 400 }, (_, index) => ({
          id: `nonmatch-${String(index)}`,
          effect: "allow" as const,
          reason: "nonmatching load rule",
          match: { tools: [`tool_${String(index)}`] }
        })),
        {
          id: "allow-read",
          effect: "allow",
          reason: "matched after realistic bundle scan",
          match: { tools: ["file_read"], pathRegex: "^README\\.md$" }
        }
      ]
    };

    const latencies = Array.from({ length: 250 }, () => evaluatePolicy(bundle, readRequest).latencyMicros).sort(
      (left, right) => left - right
    );
    const p99 = latencies[Math.floor(latencies.length * 0.99)] ?? Number.POSITIVE_INFINITY;

    expect(p99).toBeLessThan(10_000);
  });
});
