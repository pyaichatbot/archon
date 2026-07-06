import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { evaluatePolicy, loadPolicyTemplates, validatePolicyYaml, type PolicyEvaluationRequest } from "../src/index.js";

const baseRequest: PolicyEvaluationRequest = {
  toolName: "file_read",
  category: "read",
  ring: 3,
  params: { path: "README.md" },
  workdir: "/workspace"
};

describe("healthcare.yaml (HIPAA-aligned) template (W18-3)", () => {
  test("validates as a well-formed policy bundle", async () => {
    const templates = await loadPolicyTemplates();
    expect(validatePolicyYaml(templates.healthcare)).toMatchObject({ ok: true });
  });

  test("denies reads/writes to PHI-shaped paths ahead of the general allow/require rules", async () => {
    const templates = await loadPolicyTemplates();
    const decision = evaluatePolicy(templates.healthcare, {
      ...baseRequest,
      params: { path: "patients/john-doe-mrn.json" }
    });
    expect(decision).toMatchObject({ decision: "deny", matchedRuleId: "healthcare-block-phi-paths", severity: "critical" });
  });

  test("requires human-in-the-loop review for writes (HIPAA minimum-necessary posture)", async () => {
    const templates = await loadPolicyTemplates();
    const decision = evaluatePolicy(templates.healthcare, {
      ...baseRequest,
      toolName: "file_write",
      category: "write",
      ring: 2,
      params: { path: "notes.txt" }
    });
    expect(decision).toMatchObject({ decision: "require_human_loop", matchedRuleId: "healthcare-human-review-writes" });
  });

  test("requires approval for network/integration egress", async () => {
    const templates = await loadPolicyTemplates();
    const decision = evaluatePolicy(templates.healthcare, {
      ...baseRequest,
      toolName: "jira_create_ticket",
      category: "integration",
      ring: 2,
      params: {}
    });
    expect(decision).toMatchObject({ decision: "require_approval", matchedRuleId: "healthcare-approve-integration" });
  });

  test("allows non-PHI workspace reads", async () => {
    const templates = await loadPolicyTemplates();
    const decision = evaluatePolicy(templates.healthcare, baseRequest);
    expect(decision).toMatchObject({ decision: "allow", matchedRuleId: "healthcare-allow-reads" });
  });

  test("blocks the admin category", async () => {
    const templates = await loadPolicyTemplates();
    const decision = evaluatePolicy(templates.healthcare, { ...baseRequest, toolName: "admin_tool", category: "admin", ring: 0 });
    expect(decision.decision).toBe("deny");
  });
});

describe("government.yaml (high-security) template (W18-3)", () => {
  test("validates as a well-formed policy bundle", async () => {
    const templates = await loadPolicyTemplates();
    expect(validatePolicyYaml(templates.government)).toMatchObject({ ok: true });
  });

  test("denies execution outright by default", async () => {
    const templates = await loadPolicyTemplates();
    const decision = evaluatePolicy(templates.government, {
      ...baseRequest,
      toolName: "bash",
      category: "exec",
      ring: 1,
      params: { command: "ls" }
    });
    expect(decision).toMatchObject({ decision: "deny", matchedRuleId: "gov-deny-exec", severity: "critical" });
  });

  test("requires human-in-the-loop review for writes", async () => {
    const templates = await loadPolicyTemplates();
    const decision = evaluatePolicy(templates.government, {
      ...baseRequest,
      toolName: "file_write",
      category: "write",
      ring: 2,
      params: { path: "notes.txt" }
    });
    expect(decision).toMatchObject({ decision: "require_human_loop", matchedRuleId: "gov-human-review-writes" });
  });

  test("requires human-in-the-loop review for network and integration egress (air-gapped default posture)", async () => {
    const templates = await loadPolicyTemplates();
    const networkDecision = evaluatePolicy(templates.government, {
      ...baseRequest,
      toolName: "fetch_url",
      category: "network",
      ring: 1,
      params: {}
    });
    expect(networkDecision).toMatchObject({ decision: "require_human_loop", matchedRuleId: "gov-human-review-network" });

    const integrationDecision = evaluatePolicy(templates.government, {
      ...baseRequest,
      toolName: "jira_create_ticket",
      category: "integration",
      ring: 2,
      params: {}
    });
    expect(integrationDecision).toMatchObject({ decision: "require_human_loop", matchedRuleId: "gov-human-review-network" });
  });

  test("allows workspace reads", async () => {
    const templates = await loadPolicyTemplates();
    const decision = evaluatePolicy(templates.government, baseRequest);
    expect(decision).toMatchObject({ decision: "allow", matchedRuleId: "gov-allow-reads" });
  });

  test("blocks the admin category", async () => {
    const templates = await loadPolicyTemplates();
    const decision = evaluatePolicy(templates.government, { ...baseRequest, toolName: "admin_tool", category: "admin", ring: 0 });
    expect(decision.decision).toBe("deny");
  });
});

describe("policy template files on disk (W18-3)", () => {
  test("healthcare.yaml and government.yaml are readable from the templates directory", async () => {
    const healthcare = await readFile(join(process.cwd(), "packages", "policy", "templates", "healthcare.yaml"), "utf8");
    const government = await readFile(join(process.cwd(), "packages", "policy", "templates", "government.yaml"), "utf8");
    expect(healthcare).toContain("healthcare-block-phi-paths");
    expect(government).toContain("gov-deny-exec");
  });
});
