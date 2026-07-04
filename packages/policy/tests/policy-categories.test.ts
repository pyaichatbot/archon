import { describe, expect, test } from "vitest";
import { evaluatePolicy, parsePolicyYaml, validatePolicyYaml, type PolicyBundle, type PolicyEvaluationRequest } from "../src/index.js";

const adminRequest: PolicyEvaluationRequest = {
  toolName: "kill_switch",
  category: "admin",
  ring: 0,
  params: {},
  workdir: "/workspace"
};

describe("policy category allow/blocklist", () => {
  test("denies the admin category by default even with no explicit rules", () => {
    const bundle: PolicyBundle = { version: 1, rules: [] };

    expect(evaluatePolicy(bundle, adminRequest)).toMatchObject({
      decision: "deny",
      matchedRuleId: "category-blocklist",
      severity: "critical"
    });
  });

  test("default admin block takes precedence over a matching allow rule", () => {
    const bundle: PolicyBundle = {
      version: 1,
      rules: [{ id: "allow-admin", effect: "allow", reason: "attempt to allow admin", match: { categories: ["admin"] } }]
    };

    expect(evaluatePolicy(bundle, adminRequest)).toMatchObject({
      decision: "deny",
      matchedRuleId: "category-blocklist"
    });
  });

  test("a policy file can explicitly re-enable a blocked category (policy change, not a flag)", () => {
    const bundle: PolicyBundle = {
      version: 1,
      categories: { block: [] },
      rules: [{ id: "allow-admin", effect: "allow", reason: "explicitly opted in", match: { categories: ["admin"] } }]
    };

    expect(evaluatePolicy(bundle, adminRequest)).toMatchObject({
      decision: "allow",
      matchedRuleId: "allow-admin"
    });
  });

  test("an explicit categories.allow list denies any category not listed", () => {
    const bundle: PolicyBundle = {
      version: 1,
      categories: { allow: ["read"] },
      rules: [{ id: "allow-write", effect: "allow", reason: "would otherwise allow", match: { categories: ["write"] } }]
    };

    expect(
      evaluatePolicy(bundle, { toolName: "file_write", category: "write", ring: 2, params: {}, workdir: "/workspace" })
    ).toMatchObject({
      decision: "deny",
      matchedRuleId: "category-allowlist"
    });
  });

  test("parses categories from policy YAML", () => {
    const bundle = parsePolicyYaml(`
version: 1
categories:
  block: []
  allow: [read, write, exec, admin]
rules:
  - id: allow-admin
    effect: allow
    reason: yaml opt-in
    match:
      categories: [admin]
`);

    expect(bundle.categories).toEqual({ block: [], allow: ["read", "write", "exec", "admin"] });
    expect(evaluatePolicy(bundle, adminRequest)).toMatchObject({ decision: "allow", matchedRuleId: "allow-admin" });
  });

  test("rejects malformed categories in policy YAML", () => {
    const result = validatePolicyYaml(`
version: 1
categories:
  block: [not-a-category]
rules:
  - id: allow-read
    effect: allow
    reason: fixture
    match:
      tools: [file_read]
`);

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error("malformed categories unexpectedly validated");
    }
    expect(result.errors.join("\n")).toMatch(/categories\.block/i);
  });
});
