import type { PolicyDecisionStub } from "@archon/core";
import type { PolicyEvaluationRequest } from "@archon/policy";
import { describe, expect, test } from "vitest";
import { createRoleGatedPolicyEvaluator, filterToolsForRole, ROLE_ALLOWED_CATEGORIES } from "../src/roles.js";

const allowAllPolicy = {
  evaluate: (): PolicyDecisionStub => ({
    id: "pd_allow",
    decision: "allow",
    matchedRuleId: "allow-everything-test-fixture",
    reason: "underlying policy allows everything",
    severity: "info",
    latencyMicros: 1
  })
};

function request(overrides: Partial<PolicyEvaluationRequest> = {}): PolicyEvaluationRequest {
  return { toolName: "bash", category: "exec", ring: 1, params: {}, workdir: "/tmp", ...overrides };
}

describe("RBAC role -> policy mapping (W13-2)", () => {
  test("readonly cannot trigger write/exec even when the underlying policy would allow it", () => {
    const gated = createRoleGatedPolicyEvaluator("readonly", allowAllPolicy);

    const execDecision = gated.evaluate(request({ category: "exec", toolName: "bash" }));
    expect(execDecision.decision).not.toBe("allow");
    expect(execDecision.severity).toBe("critical");

    const writeDecision = gated.evaluate(request({ category: "write", toolName: "file_write" }));
    expect(writeDecision.decision).not.toBe("allow");
  });

  test("readonly can still read", () => {
    const gated = createRoleGatedPolicyEvaluator("readonly", allowAllPolicy);
    const decision = gated.evaluate(request({ category: "read", toolName: "file_read" }));
    expect(decision.decision).toBe("allow");
  });

  test("developer may write/exec but not admin-only actions", () => {
    const gated = createRoleGatedPolicyEvaluator("developer", allowAllPolicy);
    expect(gated.evaluate(request({ category: "write" })).decision).toBe("allow");
    expect(gated.evaluate(request({ category: "exec" })).decision).toBe("allow");
    expect(gated.evaluate(request({ category: "admin" })).decision).not.toBe("allow");
  });

  test("admin role passes every category through to the underlying policy", () => {
    const gated = createRoleGatedPolicyEvaluator("admin", allowAllPolicy);
    for (const category of ROLE_ALLOWED_CATEGORIES.admin) {
      expect(gated.evaluate(request({ category })).decision).toBe("allow");
    }
  });

  test("still defers to the underlying (potentially denying) policy when the role permits the category", () => {
    const denyPolicy = {
      evaluate: (): PolicyDecisionStub => ({
        id: "pd_deny",
        decision: "deny",
        matchedRuleId: "deny-test-fixture",
        reason: "underlying policy denies this specific tool",
        severity: "high",
        latencyMicros: 1
      })
    };
    const gated = createRoleGatedPolicyEvaluator("admin", denyPolicy);
    expect(gated.evaluate(request({ category: "read" })).decision).toBe("deny");
  });

  test("curator can approve/curate (integration + read) but not write/exec", () => {
    const gated = createRoleGatedPolicyEvaluator("curator", allowAllPolicy);
    expect(gated.evaluate(request({ category: "read" })).decision).toBe("allow");
    expect(gated.evaluate(request({ category: "integration" })).decision).toBe("allow");
    expect(gated.evaluate(request({ category: "write" })).decision).not.toBe("allow");
    expect(gated.evaluate(request({ category: "exec" })).decision).not.toBe("allow");
  });
});

describe("Role-based tool allowlist / visibility (W13-3)", () => {
  const tools = [
    { name: "file_read", category: "read" as const },
    { name: "file_write", category: "write" as const },
    { name: "bash", category: "exec" as const },
    { name: "admin_panel", category: "admin" as const }
  ];

  test("readonly only sees read tools", () => {
    const visible = filterToolsForRole("readonly", tools);
    expect(visible.map((tool) => tool.name)).toEqual(["file_read"]);
  });

  test("admin sees every tool", () => {
    const visible = filterToolsForRole("admin", tools);
    expect(visible.map((tool) => tool.name)).toEqual(["file_read", "file_write", "bash", "admin_panel"]);
  });

  test("developer sees read/write/exec/network but not admin", () => {
    const visible = filterToolsForRole("developer", tools);
    expect(visible.map((tool) => tool.name)).toEqual(["file_read", "file_write", "bash"]);
  });
});
