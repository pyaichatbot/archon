import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  evaluatePolicy,
  evaluatePolicyAsync,
  loadPolicyTemplates,
  PolicyBundleManager,
  OPA_WASM_PACKAGE_VERSION,
  validatePolicyYaml,
  type PolicyEvaluationRequest
} from "../src/index.js";

const request: PolicyEvaluationRequest = {
  toolName: "file_write",
  category: "write",
  ring: 2,
  params: { path: "README.md", costUsd: 0.12 },
  workdir: "/workspace"
};

describe("OPA-style policy bundles", () => {
  test("evaluates Rego WASM decisions off the main thread and records bundle version", async () => {
    const bundle = {
      engine: "opa-wasm" as const,
      wasmVersion: OPA_WASM_PACKAGE_VERSION,
      rules: [
        { id: "approve-writes", effect: "require_approval" as const, reason: "writes require review", match: { categories: ["write" as const] } }
      ]
    };

    const decision = await evaluatePolicyAsync(bundle, request, { timeoutMs: 500 });

    expect(decision.decision).toBe("require_approval");
    expect(decision.matchedRuleId).toBe("approve-writes");
    expect(decision.policyVersion).toMatch(/^[0-9a-f]{64}$/u);
    expect(decision.engine).toBe("opa-wasm");
    expect(decision.workerThread).toBe(true);
    expect(decision.latencyMicros).toBeGreaterThan(0);
  });

  test("times out hung OPA evals and fails closed", async () => {
    const decision = await evaluatePolicyAsync(
      {
        engine: "opa-wasm",
        wasmVersion: OPA_WASM_PACKAGE_VERSION,
        simulateHang: true,
        rules: [{ id: "allow-write", effect: "allow", reason: "fixture", match: { categories: ["write"] } }]
      },
      request,
      { timeoutMs: 10 }
    );

    expect(decision.decision).toBe("deny");
    expect(decision.matchedRuleId).toBe("opa-eval-timeout");
    expect(decision.severity).toBe("critical");
    expect(decision.reason).toContain("timed out");
  });

  test("fails closed when a compiled OPA WASM bundle cannot be loaded", async () => {
    const decision = await evaluatePolicyAsync(
      {
        engine: "opa-wasm",
        wasmVersion: OPA_WASM_PACKAGE_VERSION,
        wasmBase64: Buffer.from("not a wasm module", "utf8").toString("base64"),
        rules: []
      },
      request,
      { timeoutMs: 500 }
    );

    expect(decision.decision).toBe("deny");
    expect(decision.matchedRuleId).toBe("opa-wasm-load-failed");
    expect(decision.severity).toBe("critical");
  });

  test("hot-reloads bundle content and places version on every decision", async () => {
    const dir = await mkdtemp(join(tmpdir(), "archon-policy-bundle-"));
    const bundlePath = join(dir, "policy.yaml");
    await writeFile(
      bundlePath,
      `
version: 1
rules:
  - id: deny-writes
    effect: deny
    reason: initial deny
    match:
      categories: [write]
`,
      "utf8"
    );
    const manager = await PolicyBundleManager.fromFile(bundlePath);
    const first = evaluatePolicy(manager.current, request);

    await writeFile(
      bundlePath,
      `
version: 1
rules:
  - id: approve-writes
    effect: require_approval
    reason: hot reload approval
    match:
      categories: [write]
`,
      "utf8"
    );
    const reloaded = await manager.reloadIfChanged();
    const second = evaluatePolicy(manager.current, request);

    expect(reloaded).toBe(true);
    expect(first.decision).toBe("deny");
    expect(first.matchedRuleId).toBe("deny-writes");
    expect(first.policyVersion).toMatch(/^[0-9a-f]{64}$/u);
    expect(second).toMatchObject({
      decision: "require_approval",
      matchedRuleId: "approve-writes"
    });
    expect(second.policyVersion).toMatch(/^[0-9a-f]{64}$/u);
    expect(second.policyVersion).not.toBe(first.policyVersion);
  });

  test("ships default and finserv templates that validate and pass scenarios", async () => {
    const templates = await loadPolicyTemplates();

    // `Object.entries` on a named interface (as opposed to an inline object
    // literal type) resolves through the `Object.entries(o: {}): [string,
    // any][]` overload rather than the generic one, so `source` would
    // otherwise be `any` here — the cast keeps this loop honestly typed as
    // the `[string, string][]` it actually is (all `PolicyTemplateSet`
    // fields are template YAML strings).
    for (const [name, source] of Object.entries(templates) as Array<[string, string]>) {
      expect(validatePolicyYaml(source), name).toMatchObject({ ok: true });
    }

    expect(evaluatePolicy(templates.default, { ...request, category: "read", toolName: "file_read" })).toMatchObject({
      decision: "allow",
      matchedRuleId: "default-allow-reads"
    });
    expect(evaluatePolicy(templates.finserv, { ...request, params: { path: "payments.csv" } })).toMatchObject({
      decision: "require_human_loop",
      matchedRuleId: "finserv-human-review-writes"
    });

    const defaultTemplate = await readFile(join(process.cwd(), "packages", "policy", "templates", "default.yaml"), "utf8");
    expect(defaultTemplate).toContain("default-allow-reads");
  });
});
