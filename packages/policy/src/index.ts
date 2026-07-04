import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { normalize, sep } from "node:path";
import { load as loadYaml } from "js-yaml";
import type { ExecutionRing } from "@archon/core";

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

export function evaluatePolicy(bundle: PolicyBundle | undefined, request: PolicyEvaluationRequest): PolicyDecision {
  const rules = bundle?.rules ?? [];
  const credentialMatch = ruleMatches(DEFAULT_CREDENTIAL_RULE, request);
  if (credentialMatch === "invalid" || credentialMatch) {
    return decision({
      decision: "deny",
      matchedRuleId: DEFAULT_CREDENTIAL_RULE.id,
      reason: DEFAULT_CREDENTIAL_RULE.reason,
      severity: "critical"
    });
  }

  const categoryGate = evaluateCategoryGate(bundle?.categories, request.category);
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
        severity: "critical"
      });
    }
    if (match) {
      return decision({
        decision: rule.effect,
        matchedRuleId: rule.id,
        reason: rule.reason,
        severity: rule.severity ?? (rule.effect === "deny" ? "high" : "info")
      });
    }
  }

  return decision({
    decision: "deny",
    reason: "No policy rule matched; default deny.",
    severity: "high"
  });
}

function evaluateCategoryGate(
  categories: PolicyCategoryConfig | undefined,
  category: PolicyToolCategory
): PolicyDecision | undefined {
  const allow = categories?.allow;
  if (allow && !allow.includes(category)) {
    return decision({
      decision: "deny",
      matchedRuleId: "category-allowlist",
      reason: `Category '${category}' is not in the policy allowlist.`,
      severity: "critical"
    });
  }

  const block = categories?.block ?? DEFAULT_BLOCKED_CATEGORIES;
  if (block.includes(category)) {
    return decision({
      decision: "deny",
      matchedRuleId: "category-blocklist",
      reason: `Category '${category}' is blocked by policy category configuration.`,
      severity: "critical"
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
  return { ok: true, bundle: { version: 1, rules, ...(categories ? { categories } : {}) } };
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

function decision(fields: Omit<PolicyDecision, "id" | "latencyMicros" | "matchedRuleId"> & { matchedRuleId?: string }): PolicyDecision {
  const stableFields = {
    decision: fields.decision,
    matchedRuleId: fields.matchedRuleId ?? null,
    reason: fields.reason,
    severity: fields.severity
  };
  return {
    id: `pd_${createHash("sha256").update(canonicalize(stableFields)).digest("hex").slice(0, 16)}`,
    latencyMicros: 0,
    matchedRuleId: fields.matchedRuleId,
    ...fields
  };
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
