import type { PolicyDecisionStub } from "@archon/core";
import type { PolicyEvaluationRequest } from "@archon/policy";

export type Role = "admin" | "lead" | "developer" | "curator" | "readonly";

export type ToolCategory = "read" | "write" | "exec" | "network" | "integration" | "admin";

export interface PolicyEvaluator {
  evaluate(request: PolicyEvaluationRequest): PolicyDecisionStub;
}

/**
 * Role -> allowed tool-category mapping (W13-2/W13-3). This is the single
 * source of truth for both policy gating (`createRoleGatedPolicyEvaluator`)
 * and tool-visibility filtering (`filterToolsForRole`), so a role's allowlist
 * cannot drift between "what it can call" and "what it can see".
 */
export const ROLE_ALLOWED_CATEGORIES: Record<Role, readonly ToolCategory[]> = {
  admin: ["read", "write", "exec", "network", "integration", "admin"],
  lead: ["read", "write", "exec", "network", "integration"],
  developer: ["read", "write", "exec", "network"],
  curator: ["read", "integration"],
  readonly: ["read"]
};

const ROLE_ORDER: readonly Role[] = ["readonly", "curator", "developer", "lead", "admin"];

export function isRole(value: unknown): value is Role {
  return typeof value === "string" && (ROLE_ORDER as readonly string[]).includes(value);
}

function roleDeniedDecision(role: Role, request: PolicyEvaluationRequest): PolicyDecisionStub {
  return {
    id: "pd_role_denied",
    decision: "deny",
    matchedRuleId: `role-gate-${role}`,
    reason: `Role '${role}' is not permitted to invoke '${request.category}' category tools (server-enforced RBAC, independent of policy.yaml).`,
    severity: "critical",
    latencyMicros: 1
  };
}

/**
 * Wraps an existing PolicyEvaluator (e.g. the YAML/OPA engine from
 * @archon/policy or @archon/tool-router) with a role gate that runs first.
 * This guarantees a `readonly` user cannot reach write/exec even if the
 * underlying policy bundle would otherwise allow it (AR-03) — the role gate
 * can only narrow, never widen, what the inner policy allows.
 */
export function createRoleGatedPolicyEvaluator(role: Role, inner: PolicyEvaluator): PolicyEvaluator {
  const allowed = new Set<ToolCategory>(ROLE_ALLOWED_CATEGORIES[role]);
  return {
    evaluate(request: PolicyEvaluationRequest): PolicyDecisionStub {
      if (!allowed.has(request.category)) {
        return roleDeniedDecision(role, request);
      }
      return inner.evaluate(request);
    }
  };
}

export interface CategorizedTool {
  name: string;
  category: ToolCategory;
}

/**
 * Filters a tool list down to what a role may even see (W13-3): tool
 * visibility, not just execution, differs by role so a readonly user's
 * agent isn't offered write/exec tools it will only be denied for.
 */
export function filterToolsForRole<T extends CategorizedTool>(role: Role, tools: readonly T[]): T[] {
  const allowed = new Set<ToolCategory>(ROLE_ALLOWED_CATEGORIES[role]);
  return tools.filter((tool) => allowed.has(tool.category));
}
