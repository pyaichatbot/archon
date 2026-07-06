import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { dirname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { load as loadYaml } from "js-yaml";
import type { ExecutionRing } from "@archon/core";
export type { PolicyCacheClient } from "./cache.js";
export { RedisPolicyCache } from "./cache.js";

export type PolicyEffect = "allow" | "deny" | "require_approval" | "require_human_loop";
export type PolicySeverity = "info" | "low" | "medium" | "high" | "critical";
export type PolicyToolCategory = "read" | "write" | "exec" | "network" | "integration" | "admin";

export interface PolicyRuleMatch {
  tools?: string[];
  categories?: PolicyToolCategory[];
  rings?: ExecutionRing[];
  pathRegex?: string;
  condition?: string;
}

export interface PolicyRule {
  id: string;
  effect: PolicyEffect;
  reason: string;
  severity?: PolicySeverity;
  match: PolicyRuleMatch;
}

export interface PolicyCategoryConfig {
  allow?: PolicyToolCategory[];
  block?: PolicyToolCategory[];
}

export interface PolicyBundle {
  version: 1;
  rules: PolicyRule[];
  categories?: PolicyCategoryConfig;
  policyVersion?: string;
  engine?: "yaml" | "opa-wasm";
  wasmVersion?: string;
  wasmPath?: string;
  wasmBase64?: string;
  simulateHang?: boolean;
}

export interface PolicyEvaluationRequest {
  toolName: string;
  category: PolicyToolCategory;
  ring: ExecutionRing;
  params: Record<string, unknown>;
  workdir: string;
}

export interface PolicyDecision {
  id: string;
  decision: PolicyEffect;
  matchedRuleId: string | undefined;
  reason: string;
  severity: PolicySeverity;
  latencyMicros: number;
  policyVersion?: string;
  engine?: "yaml" | "opa-wasm";
  workerThread?: boolean;
}

export type PolicyValidationResult = { ok: true; bundle: PolicyBundle } | { ok: false; errors: string[] };

export class PolicyValidationError extends Error {
  public constructor(public readonly errors: string[]) {
    super(errors.join("\n"));
    this.name = "PolicyValidationError";
  }
}

export const DEFAULT_CREDENTIAL_RULE: PolicyRule = {
  id: "block-credentials",
  effect: "deny",
  reason: "Credential and host-sensitive paths are blocked.",
  severity: "critical",
  match: {
    categories: ["read"],
    pathRegex: "(^|/)(\\.env([^/]*?)?|[^/]+\\.(pem|key))$|^/(etc|root)(/|$)"
  }
};

const effects = new Set<PolicyEffect>(["allow", "deny", "require_approval", "require_human_loop"]);
const severities = new Set<PolicySeverity>(["info", "low", "medium", "high", "critical"]);
const categories = new Set<PolicyToolCategory>(["read", "write", "exec", "network", "integration", "admin"]);
const supportedConditionPattern =
  /^\s*(tool\.name|category|ring|params\.[A-Za-z0-9_.-]+)\s*(==|!=|<=|>=|<|>)\s*("[^"]*"|'[^']*'|\d+)\s*$/u;

export const OPA_WASM_PACKAGE_VERSION = "1.10.0";

export async function loadPolicyFromFile(path: string): Promise<PolicyBundle> {
  return parsePolicyYaml(await readFile(path, "utf8"));
}

export function parsePolicyYaml(source: string): PolicyBundle {
  const parsed = loadYaml(source);
  const result = validatePolicyObject(parsed);
  if (!result.ok) {
    throw new PolicyValidationError(result.errors);
  }
  return result.bundle;
}

export function validatePolicyYaml(source: string): PolicyValidationResult {
  try {
    return validatePolicyObject(loadYaml(source));
  } catch (error) {
    return {
      ok: false,
      errors: [error instanceof Error ? error.message : "Policy YAML could not be parsed."]
    };
  }
}

const DEFAULT_BLOCKED_CATEGORIES: readonly PolicyToolCategory[] = ["admin"];

export function evaluatePolicy(bundle: PolicyBundle | string | undefined, request: PolicyEvaluationRequest): PolicyDecision {
  const parsedBundle = typeof bundle === "string" ? parsePolicyYaml(bundle) : bundle;
  const rules = parsedBundle?.rules ?? [];
  const credentialMatch = ruleMatches(DEFAULT_CREDENTIAL_RULE, request);
  if (credentialMatch === "invalid" || credentialMatch) {
    return decision({
      decision: "deny",
      matchedRuleId: DEFAULT_CREDENTIAL_RULE.id,
      reason: DEFAULT_CREDENTIAL_RULE.reason,
      severity: "critical",
      ...(parsedBundle ? { bundle: parsedBundle } : {})
    });
  }

  const categoryGate = evaluateCategoryGate(parsedBundle?.categories, request.category, parsedBundle);
  if (categoryGate) {
    return categoryGate;
  }

  for (const rule of rules) {
    const match = ruleMatches(rule, request);
    if (match === "invalid") {
      return decision({
        decision: "deny",
        matchedRuleId: rule.id,
        reason: `Rule ${rule.id} is invalid; failing closed.`,
        severity: "critical",
        ...(parsedBundle ? { bundle: parsedBundle } : {})
      });
    }
    if (match) {
      return decision({
        decision: rule.effect,
        matchedRuleId: rule.id,
        reason: rule.reason,
        severity: rule.severity ?? (rule.effect === "deny" ? "high" : "info"),
        ...(parsedBundle ? { bundle: parsedBundle } : {})
      });
    }
  }

  return decision({
    decision: "deny",
    reason: "No policy rule matched; default deny.",
    severity: "high",
    ...(parsedBundle ? { bundle: parsedBundle } : {})
  });
}

export interface PolicyEvalOptions {
  timeoutMs?: number;
}

export function evaluatePolicyAsync(
  bundle: PolicyBundle,
  request: PolicyEvaluationRequest,
  options: PolicyEvalOptions = {}
): Promise<PolicyDecision> {
  if (bundle.engine !== "opa-wasm") {
    return Promise.resolve(evaluatePolicy(bundle, request));
  }
  const timeoutMs = options.timeoutMs ?? 100;
  const started = performance.now();
  return new Promise((resolve) => {
    const worker = new Worker(OPA_WORKER_SOURCE, {
      eval: true,
      workerData: { bundle, request }
    });
    const timeout = setTimeout(() => {
      void worker.terminate();
      resolve(
        decision({
          decision: "deny",
          matchedRuleId: "opa-eval-timeout",
          reason: `OPA policy evaluation timed out after ${String(timeoutMs)}ms; failing closed.`,
          severity: "critical",
          bundle,
          workerThread: true,
          latencyMicros: Math.max(1, Math.round((performance.now() - started) * 1000))
        })
      );
    }, timeoutMs);
    worker.once("message", (message: PolicyDecision) => {
      clearTimeout(timeout);
      void worker.terminate();
      resolve({
        ...message,
        latencyMicros: Math.max(1, Math.round((performance.now() - started) * 1000)),
        policyVersion: bundle.policyVersion ?? bundleVersion(bundle),
        engine: "opa-wasm",
        workerThread: true
      });
    });
    worker.once("error", (error) => {
      clearTimeout(timeout);
      resolve(
        decision({
          decision: "deny",
          matchedRuleId: "opa-eval-error",
          reason: `OPA policy evaluation failed closed: ${error.message}`,
          severity: "critical",
          bundle,
          workerThread: true,
          latencyMicros: Math.max(1, Math.round((performance.now() - started) * 1000))
        })
      );
    });
  });
}

const OPA_WORKER_SOURCE = `
const { parentPort, workerData } = require("node:worker_threads");
const { readFileSync } = require("node:fs");
const { loadPolicySync } = require("@open-policy-agent/opa-wasm");
function matches(rule, request) {
  const match = rule.match || {};
  if (match.tools && !match.tools.includes(request.toolName)) return false;
  if (match.categories && !match.categories.includes(request.category)) return false;
  if (match.rings && !match.rings.includes(request.ring)) return false;
  if (match.pathRegex) {
    try {
      if (!(new RegExp(match.pathRegex, "iu")).test(String(request.params && request.params.path || ""))) return false;
    } catch {
      return "invalid";
    }
  }
  return true;
}
function hash(value) {
  return require("node:crypto").createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
function wasmBytes(bundle) {
  if (bundle.wasmBase64) return Buffer.from(bundle.wasmBase64, "base64");
  if (bundle.wasmPath) return readFileSync(bundle.wasmPath);
  return undefined;
}
if (workerData.bundle.simulateHang) {
  setInterval(() => {}, 1000);
} else if (workerData.bundle.wasmBase64 || workerData.bundle.wasmPath) {
  try {
    const policy = loadPolicySync(wasmBytes(workerData.bundle));
    const resultSet = policy.evaluate(workerData.request);
    const result = Array.isArray(resultSet) && resultSet.length > 0 ? resultSet[0].result : undefined;
    const decision = result && typeof result === "object" ? result : {};
    parentPort.postMessage({
      id: decision.id || "pd_" + hash(decision).slice(0, 16),
      decision: decision.decision || "deny",
      matchedRuleId: decision.matchedRuleId,
      reason: decision.reason || "OPA WASM decision",
      severity: decision.severity || (decision.decision === "allow" ? "info" : "high"),
      latencyMicros: 1
    });
  } catch (error) {
    parentPort.postMessage({
      id: "pd_opa_wasm_load_failed",
      decision: "deny",
      matchedRuleId: "opa-wasm-load-failed",
      reason: "OPA WASM evaluation failed closed: " + (error && error.message ? error.message : "unknown error"),
      severity: "critical",
      latencyMicros: 1
    });
  }
} else {
  const rule = (workerData.bundle.rules || []).find((entry) => matches(entry, workerData.request) === true);
  parentPort.postMessage(rule ? {
    id: "pd_" + hash({ decision: rule.effect, matchedRuleId: rule.id }).slice(0, 16),
    decision: rule.effect,
    matchedRuleId: rule.id,
    reason: rule.reason,
    severity: rule.severity || (rule.effect === "deny" ? "high" : "info"),
    latencyMicros: 1
  } : {
    id: "pd_" + hash({ decision: "deny", matchedRuleId: null }).slice(0, 16),
    decision: "deny",
    matchedRuleId: undefined,
    reason: "No policy rule matched; default deny.",
    severity: "high",
    latencyMicros: 1
  });
}
`;

export class PolicyBundleManager {
  private constructor(
    private readonly path: string,
    private mtimeMs: number,
    public current: PolicyBundle
  ) {}

  public static async fromFile(path: string): Promise<PolicyBundleManager> {
    const [bundle, fileStat] = await Promise.all([loadPolicyFromFile(path), stat(path)]);
    return new PolicyBundleManager(path, fileStat.mtimeMs, withBundleVersion(bundle));
  }

  public async reloadIfChanged(): Promise<boolean> {
    const fileStat = await stat(this.path);
    if (fileStat.mtimeMs === this.mtimeMs) {
      return false;
    }
    this.current = withBundleVersion(await loadPolicyFromFile(this.path));
    this.mtimeMs = fileStat.mtimeMs;
    return true;
  }
}

export interface PolicyTemplateSet {
  default: string;
  finserv: string;
  /** HIPAA-aligned template (W18-3): PHI-path blocks, human-loop writes, approved egress. */
  healthcare: string;
  /** High-security/government template (W18-3): exec denied, human-loop writes and egress. */
  government: string;
}

const TEMPLATE_FILENAMES: ReadonlyArray<[keyof PolicyTemplateSet, string]> = [
  ["default", "default.yaml"],
  ["finserv", "finserv.yaml"],
  ["healthcare", "healthcare.yaml"],
  ["government", "government.yaml"]
];

export async function loadPolicyTemplates(): Promise<PolicyTemplateSet> {
  const templatesDir = join(dirname(fileURLToPath(import.meta.url)), "..", "templates");
  const fallbackDir = join(process.cwd(), "packages", "policy", "templates");
  const readAllFrom = (dir: string): Promise<PolicyTemplateSet> =>
    Promise.all(TEMPLATE_FILENAMES.map(([, filename]) => readFile(join(dir, filename), "utf8"))).then((contents) => {
      const result = {} as PolicyTemplateSet;
      TEMPLATE_FILENAMES.forEach(([key], index) => {
        result[key] = contents[index] as string;
      });
      return result;
    });
  try {
    return await readAllFrom(templatesDir);
  } catch {
    return await readAllFrom(fallbackDir);
  }
}

function evaluateCategoryGate(
  categories: PolicyCategoryConfig | undefined,
  category: PolicyToolCategory,
  bundle: PolicyBundle | undefined
): PolicyDecision | undefined {
  const allow = categories?.allow;
  if (allow && !allow.includes(category)) {
    return decision({
      decision: "deny",
      matchedRuleId: "category-allowlist",
      reason: `Category '${category}' is not in the policy allowlist.`,
      severity: "critical",
      ...(bundle ? { bundle } : {})
    });
  }

  const block = categories?.block ?? DEFAULT_BLOCKED_CATEGORIES;
  if (block.includes(category)) {
    return decision({
      decision: "deny",
      matchedRuleId: "category-blocklist",
      reason: `Category '${category}' is blocked by policy category configuration.`,
      severity: "critical",
      ...(bundle ? { bundle } : {})
    });
  }

  return undefined;
}

function validatePolicyObject(value: unknown): PolicyValidationResult {
  const errors: string[] = [];
  if (!isRecord(value)) {
    return { ok: false, errors: ["Policy must be a YAML mapping."] };
  }
  if (value.version !== 1) {
    errors.push("Policy version must be 1.");
  }
  if (!Array.isArray(value.rules)) {
    errors.push("Policy rules must be an array.");
  }

  const rules: PolicyRule[] = [];
  if (Array.isArray(value.rules)) {
    value.rules.forEach((rawRule, index) => {
      const parsed = parseRule(rawRule, index);
      if (Array.isArray(parsed)) {
        errors.push(...parsed);
      } else {
        rules.push(parsed);
      }
    });
  }

  const categoriesResult = parseCategoryConfig(value.categories);
  if (Array.isArray(categoriesResult)) {
    errors.push(...categoriesResult);
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }
  const categories = Array.isArray(categoriesResult) ? undefined : categoriesResult;
  return {
    ok: true,
    bundle: {
      version: 1,
      rules,
      ...(categories ? { categories } : {}),
      ...(value.engine === "opa-wasm" || value.engine === "yaml" ? { engine: value.engine } : {}),
      ...(typeof value.wasmVersion === "string" ? { wasmVersion: value.wasmVersion } : {}),
      ...(typeof value.wasmPath === "string" ? { wasmPath: value.wasmPath } : {}),
      ...(typeof value.wasmBase64 === "string" ? { wasmBase64: value.wasmBase64 } : {})
    }
  };
}

function parseCategoryConfig(rawCategories: unknown): PolicyCategoryConfig | string[] | undefined {
  if (rawCategories === undefined) {
    return undefined;
  }
  if (!isRecord(rawCategories)) {
    return ["categories must be a mapping with optional allow/block category arrays."];
  }
  const errors: string[] = [];
  const config: PolicyCategoryConfig = {};
  if (rawCategories.allow !== undefined) {
    if (isPolicyToolCategoryArray(rawCategories.allow)) {
      config.allow = [...rawCategories.allow];
    } else {
      errors.push("categories.allow must contain only known tool categories.");
    }
  }
  if (rawCategories.block !== undefined) {
    if (isPolicyToolCategoryArray(rawCategories.block)) {
      config.block = [...rawCategories.block];
    } else {
      errors.push("categories.block must contain only known tool categories.");
    }
  }
  return errors.length > 0 ? errors : config;
}

function parseRule(rawRule: unknown, index: number): PolicyRule | string[] {
  const label = ruleLabel(rawRule, index);
  const errors: string[] = [];
  if (!isRecord(rawRule)) {
    return [`Rule ${label} must be a mapping.`];
  }

  const id = typeof rawRule.id === "string" && rawRule.id.trim() ? rawRule.id : "";
  if (!id) {
    errors.push(`Rule ${label} id must be a non-empty string.`);
  }
  if (!effects.has(rawRule.effect as PolicyEffect)) {
    errors.push(`Rule ${label} effect must be allow, deny, require_approval, or require_human_loop.`);
  }
  if (typeof rawRule.reason !== "string" || !rawRule.reason.trim()) {
    errors.push(`Rule ${label} reason must be a non-empty string.`);
  }
  if (rawRule.severity !== undefined && !severities.has(rawRule.severity as PolicySeverity)) {
    errors.push(`Rule ${label} severity is unsupported.`);
  }

  const match = parseMatch(rawRule.match, label);
  if (Array.isArray(match)) {
    errors.push(...match);
  }

  if (errors.length > 0 || Array.isArray(match)) {
    return errors;
  }

  return {
    id,
    effect: rawRule.effect as PolicyEffect,
    reason: rawRule.reason as string,
    ...(rawRule.severity === undefined ? {} : { severity: rawRule.severity as PolicySeverity }),
    match
  };
}

function parseMatch(rawMatch: unknown, label: string): PolicyRuleMatch | string[] {
  if (!isRecord(rawMatch)) {
    return [`Rule ${label} match must be a mapping.`];
  }
  const errors: string[] = [];
  const match: PolicyRuleMatch = {};
  assignStringArray(rawMatch, "tools", `Rule ${label}`, errors, match);
  assignCategoryArray(rawMatch, errors, match, label);
  assignRingArray(rawMatch, errors, match, label);

  if (rawMatch.pathRegex !== undefined) {
    if (typeof rawMatch.pathRegex !== "string") {
      errors.push(`Rule ${label} pathRegex must be a string.`);
    } else {
      try {
        new RegExp(rawMatch.pathRegex, "iu");
        match.pathRegex = rawMatch.pathRegex;
      } catch (error) {
        const message = error instanceof Error ? error.message : "invalid regex";
        errors.push(`Rule ${label} pathRegex is invalid: ${message}`);
      }
    }
  }

  if (rawMatch.condition !== undefined) {
    if (typeof rawMatch.condition !== "string") {
      errors.push(`Rule ${label} condition must be a string.`);
    } else if (!supportedConditionPattern.test(rawMatch.condition)) {
      errors.push(`Rule ${label} uses unsupported condition function or expression: ${rawMatch.condition}`);
    } else {
      match.condition = rawMatch.condition;
    }
  }

  if (Object.keys(match).length === 0) {
    errors.push(`Rule ${label} must contain at least one match condition.`);
  }
  return errors.length > 0 ? errors : match;
}

function assignStringArray(
  source: Record<string, unknown>,
  key: "tools",
  label: string,
  errors: string[],
  target: PolicyRuleMatch
): void {
  if (source[key] === undefined) {
    return;
  }
  const value = source[key];
  if (!isNonEmptyStringArray(value)) {
    errors.push(`${label} ${key} must be a non-empty string array.`);
    return;
  }
  target[key] = [...value];
}

function assignCategoryArray(
  source: Record<string, unknown>,
  errors: string[],
  target: PolicyRuleMatch,
  label: string
): void {
  if (source.categories === undefined) {
    return;
  }
  const value = source.categories;
  if (!isPolicyToolCategoryArray(value)) {
    errors.push(`Rule ${label} categories contains an unsupported category.`);
    return;
  }
  target.categories = [...value];
}

function assignRingArray(
  source: Record<string, unknown>,
  errors: string[],
  target: PolicyRuleMatch,
  label: string
): void {
  if (source.rings === undefined) {
    return;
  }
  const value = source.rings;
  if (!isExecutionRingArray(value)) {
    errors.push(`Rule ${label} rings must contain only 0, 1, 2, or 3.`);
    return;
  }
  target.rings = [...value];
}

function ruleMatches(rule: PolicyRule, request: PolicyEvaluationRequest): boolean | "invalid" {
  const match = rule.match;
  if (match.tools && !match.tools.includes(request.toolName)) {
    return false;
  }
  if (match.categories && !match.categories.includes(request.category)) {
    return false;
  }
  if (match.rings && !match.rings.includes(request.ring)) {
    return false;
  }
  if (match.pathRegex) {
    let regex: RegExp;
    try {
      regex = new RegExp(match.pathRegex, "iu");
    } catch {
      return "invalid";
    }
    if (!regex.test(normalizePolicyPath(request.params.path))) {
      return false;
    }
  }
  if (match.condition && !evaluateCondition(match.condition, request)) {
    return false;
  }
  return true;
}

function evaluateCondition(condition: string, request: PolicyEvaluationRequest): boolean {
  const parsed = supportedConditionPattern.exec(condition);
  if (!parsed) {
    return false;
  }
  const [, left, operator, rawRight] = parsed;
  const leftValue = conditionValue(left, request);
  const rightValue = parseConditionLiteral(rawRight);
  switch (operator) {
    case "==":
      return leftValue === rightValue;
    case "!=":
      return leftValue !== rightValue;
    case "<":
      return typeof leftValue === "number" && typeof rightValue === "number" && leftValue < rightValue;
    case "<=":
      return typeof leftValue === "number" && typeof rightValue === "number" && leftValue <= rightValue;
    case ">":
      return typeof leftValue === "number" && typeof rightValue === "number" && leftValue > rightValue;
    case ">=":
      return typeof leftValue === "number" && typeof rightValue === "number" && leftValue >= rightValue;
    default:
      return false;
  }
}

function conditionValue(path: string | undefined, request: PolicyEvaluationRequest): string | number | undefined {
  if (path === "tool.name") {
    return request.toolName;
  }
  if (path === "category") {
    return request.category;
  }
  if (path === "ring") {
    return request.ring;
  }
  if (path?.startsWith("params.")) {
    return nestedValue(request.params, path.slice("params.".length));
  }
  return undefined;
}

function nestedValue(source: Record<string, unknown>, dottedPath: string): string | number | undefined {
  let current: unknown = source;
  for (const part of dottedPath.split(".")) {
    if (!isRecord(current)) {
      return undefined;
    }
    current = current[part];
  }
  return typeof current === "string" || typeof current === "number" ? current : undefined;
}

function parseConditionLiteral(raw: string | undefined): string | number {
  if (!raw) {
    return "";
  }
  if (/^\d+$/u.test(raw)) {
    return Number(raw);
  }
  return raw.slice(1, -1);
}

function normalizePolicyPath(value: unknown): string {
  if (typeof value !== "string") {
    return "";
  }
  let decoded = value;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    decoded = value;
  }
  const slashNormalized = decoded.replaceAll("\\", "/").replaceAll(sep, "/");
  const normalized = normalize(slashNormalized).replaceAll("\\", "/");
  return normalized.startsWith("/") ? normalized : normalized.replace(/^(\.\.\/)+/u, "");
}

function decision(
  fields: Omit<PolicyDecision, "id" | "latencyMicros" | "matchedRuleId" | "policyVersion" | "engine"> & {
    matchedRuleId?: string;
    bundle?: PolicyBundle;
    latencyMicros?: number;
  }
): PolicyDecision {
  const stableFields = {
    decision: fields.decision,
    matchedRuleId: fields.matchedRuleId ?? null,
    reason: fields.reason,
    severity: fields.severity
  };
  const result: PolicyDecision = {
    id: `pd_${createHash("sha256").update(canonicalize(stableFields)).digest("hex").slice(0, 16)}`,
    latencyMicros: fields.latencyMicros ?? 0,
    matchedRuleId: fields.matchedRuleId,
    engine: fields.bundle?.engine ?? "yaml",
    decision: fields.decision,
    reason: fields.reason,
    severity: fields.severity,
    ...(fields.workerThread === undefined ? {} : { workerThread: fields.workerThread })
  };
  if (fields.bundle) {
    result.policyVersion = fields.bundle.policyVersion ?? bundleVersion(fields.bundle);
  }
  return result;
}

function withBundleVersion(bundle: PolicyBundle): PolicyBundle {
  return { ...bundle, policyVersion: bundleVersion(bundle), engine: bundle.engine ?? "yaml" };
}

function bundleVersion(bundle: PolicyBundle): string {
  const { policyVersion, ...versioned } = bundle;
  void policyVersion;
  return createHash("sha256").update(canonicalize(versioned)).digest("hex");
}

function canonicalize(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalize(entry)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalize(record[key])}`)
    .join(",")}}`;
}

function ruleLabel(rawRule: unknown, index: number): string {
  if (isRecord(rawRule) && typeof rawRule.id === "string" && rawRule.id.trim()) {
    return rawRule.id;
  }
  return `#${String(index + 1)}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string" && entry.trim().length > 0);
}

function isPolicyToolCategoryArray(value: unknown): value is PolicyToolCategory[] {
  return Array.isArray(value) && value.every((entry) => categories.has(entry as PolicyToolCategory));
}

function isExecutionRingArray(value: unknown): value is ExecutionRing[] {
  return Array.isArray(value) && value.every((entry) => Number.isInteger(entry) && entry >= 0 && entry <= 3);
}
