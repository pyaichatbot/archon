import { execFile } from "node:child_process";
import { lstat, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { hashDiff, type ApprovalGatePort, type ApprovalRequestInput } from "@archon/approval";
import type { ExecutionContext, ExecutionRing, PolicyDecisionStub, ToolResult } from "@archon/core";
import type { SecretBroker } from "@archon/secrets";

export { dlpPolicyDecision, scanContent } from "./dlp.js";
export type { DlpFinding, DlpGateOptions, DlpScanResult } from "./dlp.js";
export { createIntegrationTool, fetchIntegrationHttpClient } from "./integrations.js";
export type {
  CreateIntegrationToolOptions,
  IntegrationAdapter,
  IntegrationHttpClient,
  IntegrationHttpRequest,
  IntegrationHttpResponse
} from "./integrations.js";
export { createGitHubCreateIssueTool, createGitHubCreatePrTool, createGitHubTools } from "./integrations-github.js";
export type { GitHubCreateIssueParams, GitHubCreatePrParams, GitHubIntegrationOptions } from "./integrations-github.js";
export { createJiraCreateTicketTool, createJiraTools, createJiraTransitionTicketTool } from "./integrations-jira.js";
export type { JiraCreateTicketParams, JiraIntegrationOptions, JiraTransitionTicketParams } from "./integrations-jira.js";
export { createSlackAddReactionTool, createSlackSendMessageTool, createSlackTools, createSlackUploadFileTool } from "./integrations-slack.js";
export type {
  SlackAddReactionParams,
  SlackIntegrationOptions,
  SlackSendMessageParams,
  SlackUploadFileParams
} from "./integrations-slack.js";
export { createMsTeamsSendApprovalCardTool, createMsTeamsSendMessageTool, createMsTeamsTools, MS_TEAMS_REQUIRED_SCOPES } from "./integrations-msteams.js";
export type { MsTeamsIntegrationOptions, MsTeamsSendApprovalCardParams, MsTeamsSendMessageParams } from "./integrations-msteams.js";
export { createGitLabCreateIssueTool, createGitLabCreateMrTool, createGitLabTools } from "./integrations-gitlab.js";
export type { GitLabCreateIssueParams, GitLabCreateMrParams, GitLabIntegrationOptions } from "./integrations-gitlab.js";
export { createChatSendMessageTool } from "./integrations-chat.js";
export type { ChatConnectorOptions, ChatPlatform, ChatSendMessageParams } from "./integrations-chat.js";
export { createPagerDutyResolveIncidentTool, createPagerDutyTools, createPagerDutyTriggerIncidentTool } from "./integrations-pagerduty.js";
export type { PagerDutyIntegrationOptions, PagerDutyResolveIncidentParams, PagerDutyTriggerIncidentParams } from "./integrations-pagerduty.js";
export { createDatadogCreateMonitorTool, createDatadogPostEventTool, createDatadogTools } from "./integrations-datadog.js";
export type { DatadogCreateMonitorParams, DatadogIntegrationOptions, DatadogPostEventParams } from "./integrations-datadog.js";
export { createConfluenceAddCommentTool, createConfluenceCreatePageTool, createConfluenceTools } from "./integrations-confluence.js";
export type { ConfluenceAddCommentParams, ConfluenceCreatePageParams, ConfluenceIntegrationOptions } from "./integrations-confluence.js";
export { computeIntegrationMetrics, defaultIntegrationForTool } from "./integration-metrics.js";
export type { ComputeIntegrationMetricsOptions, IntegrationMetrics } from "./integration-metrics.js";

const execFileAsync = promisify(execFile);

export type ToolCategory = "read" | "write" | "exec" | "network" | "integration" | "admin";

export interface Tool {
  name: string;
  description: string;
  category: ToolCategory;
  defaultRing: ExecutionRing;
  execute(params: unknown, context: ExecutionContext): Promise<ToolResult>;
}

export interface ApprovalPreparation {
  actionId: string;
  description: string;
  diff: string;
  diffHash: string;
  applyParams: Record<string, unknown>;
}

export interface ApprovableTool extends Tool {
  prepareApproval(params: unknown, context: ExecutionContext): Promise<ApprovalPreparation | ToolResult>;
}

export interface PolicyEvaluationRequest {
  toolName: string;
  category: ToolCategory;
  ring: ExecutionRing;
  params: Record<string, unknown>;
  workdir: string;
}

export interface PolicyEvaluator {
  evaluate(request: PolicyEvaluationRequest): PolicyDecisionStub;
}

export type ToolExecutionResult =
  | { ok: true; value: ToolResult }
  | { ok: false; error: ToolRouterError };

export class ToolRouterError extends Error {
  public constructor(
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "ToolRouterError";
  }
}

export class PolicyDeniedError extends ToolRouterError {
  public constructor(
    public readonly toolName: string,
    public readonly ring: ExecutionRing,
    reason: string
  ) {
    super("POLICY_DENIED", reason);
    this.name = "PolicyDeniedError";
  }
}

export interface RateLimitConfig {
  now?: () => Date;
  defaultPerMinute?: number;
  tools?: Partial<Record<string, number>>;
  categories?: Partial<Record<ToolCategory, number>>;
}

const RATE_LIMIT_WINDOW_MS = 60_000;

/**
 * Per-tool/per-category, per-session sliding-window rate limiter (W5-4).
 * Exceeding `tool_calls_per_minute` denies the call (fail closed) rather than
 * silently throttling, so runaway agent loops are stopped and audited.
 */
export class RateLimiter {
  private readonly callTimestamps = new Map<string, number[]>();

  public constructor(private readonly config: RateLimitConfig) {}

  public check(sessionId: string, toolName: string, category: ToolCategory): PolicyDecisionStub | undefined {
    const limit = this.config.tools?.[toolName] ?? this.config.categories?.[category] ?? this.config.defaultPerMinute;
    if (limit === undefined) {
      return undefined;
    }
    const now = (this.config.now ?? (() => new Date()))().getTime();
    const key = `${sessionId}:${toolName}`;
    const windowStart = now - RATE_LIMIT_WINDOW_MS;
    const active = (this.callTimestamps.get(key) ?? []).filter((timestamp) => timestamp > windowStart);
    if (active.length >= limit) {
      this.callTimestamps.set(key, active);
      return {
        id: "pd_rate_limited",
        decision: "deny",
        matchedRuleId: "rate-limit",
        reason: `Rate limit exceeded for '${toolName}' (${String(limit)} calls/minute).`,
        severity: "high",
        latencyMicros: 1
      };
    }
    active.push(now);
    this.callTimestamps.set(key, active);
    return undefined;
  }
}

/**
 * Folds the agent's identity into an audit payload when the execution
 * context carries one (W13-5). Kept inside `payload` rather than as a new
 * top-level audit column so no store schema migration is required — every
 * audit backend already persists arbitrary payload keys — while still
 * guaranteeing that when an agent acts on a user's behalf, both `actorId`
 * (the user) and `payload.agentId` (the agent) are recoverable from the
 * same record (AR-03).
 */
function withAgentId(context: ExecutionContext, payload: Record<string, unknown>): Record<string, unknown> {
  return context.agentId ? { ...payload, agentId: context.agentId } : payload;
}

export class ToolRegistry {
  private readonly tools = new Map<string, Tool>();

  public constructor(
    tools: Tool[] = [],
    private readonly policyEvaluator: PolicyEvaluator = denyAllPolicyEvaluator,
    private readonly approvalGate?: ApprovalGatePort,
    private readonly rateLimiter?: RateLimiter
  ) {
    for (const tool of tools) {
      this.register(tool);
    }
  }

  public register(tool: Tool): void {
    this.tools.set(tool.name, tool);
  }

  public list(): Tool[] {
    return [...this.tools.values()];
  }

  public async execute(name: string, params: unknown, context: ExecutionContext): Promise<ToolExecutionResult> {
    const tool = this.tools.get(name);
    if (!tool) {
      const error = new PolicyDeniedError(name, 3, `Tool is not registered: ${name}`);
      const policyDecision = unregisteredToolDecision(name);
      await context.auditEmitter.emit({
        sessionId: context.sessionId,
        eventType: "tool_call_denied",
        actorId: context.userId,
        payload: withAgentId(context, { tool: name, code: error.code, reason: error.message, policyDecision }),
        timestamp: new Date()
      });
      return { ok: false, error };
    }

    const policyRequest = {
      toolName: name,
      category: tool.category,
      ring: tool.defaultRing,
      params: isRecord(params) ? params : {},
      workdir: context.workdir
    };
    const rateLimitDecision = this.rateLimiter?.check(context.sessionId, name, tool.category);
    const workspaceDecision = rateLimitDecision ?? (await workspaceScopeDecision(tool, policyRequest.params, context));
    const policyStart = performance.now();
    const evaluatedDecision = workspaceDecision ?? this.policyEvaluator.evaluate(policyRequest);
    const policyDecision: PolicyDecisionStub = {
      ...evaluatedDecision,
      latencyMicros: Math.max(1, Math.round((performance.now() - policyStart) * 1000))
    };
    await context.auditEmitter.emit({
      sessionId: context.sessionId,
      eventType: "policy_decision",
      actorId: context.userId,
      payload: withAgentId(context, { tool: name, ring: tool.defaultRing, decision: policyDecision }),
      timestamp: new Date()
    });

    if (policyDecision.decision === "require_approval" || requiresRing2WriteApproval(tool, policyDecision)) {
      if (!isApprovableTool(tool)) {
        return this.denyForPolicy(name, tool.defaultRing, policyDecision, context);
      }
      return await this.executeWithApproval(tool, name, params, context, policyDecision);
    }

    if (policyDecision.decision !== "allow") {
      const error = new PolicyDeniedError(name, tool.defaultRing, policyDecision.reason);
      await context.auditEmitter.emit({
        sessionId: context.sessionId,
        eventType: "tool_call_denied",
        actorId: context.userId,
        payload: withAgentId(context, { tool: name, ring: tool.defaultRing, code: error.code, reason: error.message, policyDecision }),
        timestamp: new Date()
      });
      return { ok: false, error };
    }

    if (context.isKilled?.()) {
      return await denyKilled(name, tool.defaultRing, context, policyDecision);
    }
    try {
      const value = await tool.execute(params, context);
      if (value.error) {
        return { ok: false, error: new ToolRouterError(value.error.code, value.error.message) };
      }
      await context.auditEmitter.emit({
        sessionId: context.sessionId,
        eventType: "tool_call_completed",
        actorId: context.userId,
        payload: withAgentId(context, { tool: name, ring: tool.defaultRing, ok: !value.error, policyDecision, duration: value.metadata?.duration }),
        timestamp: new Date()
      });
      return { ok: true, value };
    } catch (error) {
      if (error instanceof ToolRouterError) {
        return { ok: false, error };
      }
      const message = error instanceof Error ? error.message : "Unknown tool error";
      return { ok: false, error: new ToolRouterError("TOOL_EXECUTION_FAILED", message) };
    }
  }

  private async executeWithApproval(
    tool: ApprovableTool,
    name: string,
    params: unknown,
    context: ExecutionContext,
    policyDecision: PolicyDecisionStub
  ): Promise<ToolExecutionResult> {
    let currentParams = params;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const prepared = await tool.prepareApproval(currentParams, context);
      if (isToolResult(prepared)) {
        return { ok: false, error: new ToolRouterError(prepared.error?.code ?? "TOOL_APPROVAL_FAILED", prepared.error?.message ?? "Approval preparation failed.") };
      }
      const approvalRequest: ApprovalRequestInput = {
        sessionId: context.sessionId,
        actionId: prepared.actionId,
        toolName: name,
        description: prepared.description,
        diff: prepared.diff,
        policyDecisionId: policyDecision.id
      };
      await context.auditEmitter.emit({
        sessionId: context.sessionId,
        eventType: "approval_requested",
        actorId: context.userId,
        payload: withAgentId(context, {
          actionId: prepared.actionId,
          tool: name,
          description: prepared.description,
          diff: prepared.diff,
          diffHash: prepared.diffHash,
          policyDecisionId: policyDecision.id
        }),
        timestamp: new Date()
      });
      const approval = this.approvalGate
        ? await this.approvalGate.request(approvalRequest)
        : await Promise.resolve({
            status: "timeout" as const,
            actionId: prepared.actionId,
            approverId: "system",
            decidedAt: new Date(),
            diffHash: prepared.diffHash,
            policyDecisionId: policyDecision.id,
            latencyMillis: 0
          });
      const eventType =
        approval.status === "approved"
          ? "approval_granted"
          : approval.status === "timeout"
            ? "approval_timeout"
            : "approval_rejected";
      await context.auditEmitter.emit({
        sessionId: context.sessionId,
        eventType,
        actorId: approval.approverId,
        payload: withAgentId(context, {
          actionId: approval.actionId,
          tool: name,
          approverId: approval.approverId,
          decidedAt: approval.decidedAt.toISOString(),
          diffHash: approval.diffHash,
          policyDecisionId: approval.policyDecisionId,
          latencyMillis: approval.latencyMillis
        }),
        timestamp: approval.decidedAt
      });
      if (approval.status !== "approved") {
        const error = new ToolRouterError(
          approval.status === "timeout" ? "APPROVAL_TIMEOUT" : "APPROVAL_REJECTED",
          "Approval denied; return this result to the agent so it can re-plan."
        );
        await context.auditEmitter.emit({
          sessionId: context.sessionId,
          eventType: "tool_call_denied",
          actorId: context.userId,
          payload: withAgentId(context, { tool: name, ring: tool.defaultRing, code: error.code, reason: error.message, policyDecision }),
          timestamp: new Date()
        });
        return { ok: false, error };
      }
      if (approval.diffHash !== prepared.diffHash) {
        const error = new ToolRouterError(
          "APPROVAL_DIFF_MISMATCH",
          "Approval diff hash does not match the diff shown for this action."
        );
        await context.auditEmitter.emit({
          sessionId: context.sessionId,
          eventType: "tool_call_denied",
          actorId: context.userId,
          payload: withAgentId(context, { tool: name, ring: tool.defaultRing, code: error.code, reason: error.message, policyDecision }),
          timestamp: new Date()
        });
        return { ok: false, error };
      }
      currentParams = { ...prepared.applyParams, approvedDiffHash: approval.diffHash };
      if (context.isKilled?.()) {
        return await denyKilled(name, tool.defaultRing, context, policyDecision);
      }
      const value = await tool.execute(currentParams, context);
      if (value.error?.code === "APPROVAL_STALE" && attempt === 0) {
        currentParams = params;
        continue;
      }
      if (value.error) {
        return { ok: false, error: new ToolRouterError(value.error.code, value.error.message) };
      }
      await context.auditEmitter.emit({
        sessionId: context.sessionId,
        eventType: "tool_call_completed",
        actorId: context.userId,
        payload: withAgentId(context, {
          tool: name,
          ring: tool.defaultRing,
          ok: true,
          policyDecision,
          shownDiffHash: approval.diffHash,
          appliedDiffHash: value.metadata?.diffHash,
          duration: value.metadata?.duration,
          approvalLatencyMillis: approval.latencyMillis
        }),
        timestamp: new Date()
      });
      return { ok: true, value };
    }
    return { ok: false, error: new ToolRouterError("APPROVAL_STALE", "Approved diff became stale before apply.") };
  }

  private async denyForPolicy(
    name: string,
    ring: ExecutionRing,
    policyDecision: PolicyDecisionStub,
    context: ExecutionContext
  ): Promise<ToolExecutionResult> {
    const error = new PolicyDeniedError(name, ring, policyDecision.reason);
    await context.auditEmitter.emit({
      sessionId: context.sessionId,
      eventType: "tool_call_denied",
      actorId: context.userId,
      payload: withAgentId(context, { tool: name, ring, code: error.code, reason: error.message, policyDecision }),
      timestamp: new Date()
    });
    return { ok: false, error };
  }
}

async function denyKilled(
  name: string,
  ring: ExecutionRing,
  context: ExecutionContext,
  policyDecision: PolicyDecisionStub
): Promise<ToolExecutionResult> {
  const error = new ToolRouterError("SESSION_KILLED", "Session was killed before tool execution.");
  await context.auditEmitter.emit({
    sessionId: context.sessionId,
    eventType: "tool_call_denied",
    actorId: context.userId,
    payload: withAgentId(context, { tool: name, ring, code: error.code, reason: error.message, policyDecision }),
    timestamp: new Date()
  });
  return { ok: false, error };
}

interface FileReadParams {
  path: string;
}

function isFileReadParams(params: unknown): params is FileReadParams {
  if (typeof params !== "object" || params === null || !("path" in params)) {
    return false;
  }
  const candidate = params as { path?: unknown };
  return typeof candidate.path === "string";
}

function isWithinWorkdir(workdir: string, target: string): boolean {
  const relation = relative(workdir, target);
  return relation === "" || (!relation.startsWith("..") && !relation.startsWith("/") && relation !== "..");
}

async function workspaceScopeDecision(
  tool: Tool,
  params: Record<string, unknown>,
  context: ExecutionContext
): Promise<PolicyDecisionStub | undefined> {
  if (tool.category !== "write" || typeof params.path !== "string") {
    return undefined;
  }
  if (await workspacePathWithinRealWorkspace(context.workdir, params.path)) {
    return undefined;
  }
  return {
    id: "pd_workspace_scope",
    decision: "deny",
    matchedRuleId: "workspace-scope",
    reason: "Write target is outside the session workspace.",
    severity: "critical",
    latencyMicros: 1
  };
}

function resolveWorkspacePath(workdir: string, requestPath: string): { ok: true; path: string } | { ok: false } {
  if (requestPath.includes("..")) {
    return { ok: false };
  }
  const workspace = resolve(workdir);
  const target = resolve(workspace, requestPath);
  return isWithinWorkdir(workspace, target) ? { ok: true, path: target } : { ok: false };
}

async function resolveWritableWorkspacePath(
  workdir: string,
  requestPath: string
): Promise<{ ok: true; path: string } | { ok: false }> {
  const resolved = resolveWorkspacePath(workdir, requestPath);
  if (!resolved.ok || !(await workspacePathWithinRealWorkspace(workdir, requestPath))) {
    return { ok: false };
  }
  return resolved;
}

async function workspacePathWithinRealWorkspace(workdir: string, requestPath: string): Promise<boolean> {
  const resolved = resolveWorkspacePath(workdir, requestPath);
  if (!resolved.ok) {
    return false;
  }
  const realWorkspace = await realpath(resolve(workdir));
  try {
    const targetStat = await lstat(resolved.path);
    if (targetStat.isSymbolicLink()) {
      return false;
    }
    return isWithinWorkdir(realWorkspace, await realpath(resolved.path));
  } catch (error) {
    if (!isNodeError(error) || error.code !== "ENOENT") {
      return false;
    }
  }

  const ancestor = await nearestExistingAncestor(dirname(resolved.path));
  if (!ancestor) {
    return false;
  }
  return isWithinWorkdir(realWorkspace, await realpath(ancestor));
}

async function nearestExistingAncestor(start: string): Promise<string | undefined> {
  let current = start;
  while (current !== dirname(current)) {
    try {
      await lstat(current);
      return current;
    } catch (error) {
      if (!isNodeError(error) || error.code !== "ENOENT") {
        return undefined;
      }
    }
    current = dirname(current);
  }
  try {
    await lstat(current);
    return current;
  } catch {
    return undefined;
  }
}

async function readOptionalFile(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
}

function unifiedDiff(path: string, before: string | undefined, after: string): string {
  const beforeLabel = before === undefined ? "/dev/null" : `a/${path}`;
  const afterLabel = `b/${path}`;
  const beforeLines = splitLines(before ?? "");
  const afterLines = splitLines(after);
  const beforeCount = Math.max(beforeLines.length, 1);
  const afterCount = Math.max(afterLines.length, 1);
  const lines = [`--- ${beforeLabel}`, `+++ ${afterLabel}`, `@@ -1,${String(beforeCount)} +1,${String(afterCount)} @@`];
  lines.push(...beforeLines.map((line) => `-${line}`));
  lines.push(...afterLines.map((line) => `+${line}`));
  return `${lines.join("\n")}\n`;
}

function splitLines(value: string): string[] {
  if (value.length === 0) {
    return [];
  }
  const withoutFinalNewline = value.endsWith("\n") ? value.slice(0, -1) : value;
  return withoutFinalNewline.length === 0 ? [""] : withoutFinalNewline.split("\n");
}

function actionId(toolName: string, path: string, diff: string): string {
  return `${toolName}_${hashDiff(`${path}\n${diff}`).slice(0, 16)}`;
}

function invalidParams(message: string): ToolResult {
  return toolError("INVALID_PARAMS", message);
}

function toolError(code: string, message: string): ToolResult {
  return { content: "", error: { code, message } };
}

interface PreparedEdit {
  requestPath: string;
  targetPath: string;
  search: string;
  replace: string;
  after: string;
  diff: string;
}

async function prepareEdit(params: unknown, context: ExecutionContext): Promise<PreparedEdit | ToolResult> {
  if (!isFileEditParams(params)) {
    return invalidParams("file_edit requires string path, search, and replace.");
  }
  const target = await resolveWritableWorkspacePath(context.workdir, params.path);
  if (!target.ok) {
    return toolError("PATH_OUTSIDE_WORKDIR", "file_edit cannot access files outside the session workdir.");
  }
  const before = await readFile(target.path, "utf8");
  if (!before.includes(params.search)) {
    return toolError("SEARCH_NOT_FOUND", "file_edit search text was not found.");
  }
  const after = before.replace(params.search, params.replace);
  return {
    requestPath: params.path,
    targetPath: target.path,
    search: params.search,
    replace: params.replace,
    after,
    diff: unifiedDiff(params.path, before, after)
  };
}

function isApprovableTool(tool: Tool): tool is ApprovableTool {
  return "prepareApproval" in tool && typeof (tool as { prepareApproval?: unknown }).prepareApproval === "function";
}

/**
 * Ring-2 actions must always pass an approval gate (P0-4), regardless of
 * what an individual policy rule says — a policy bundle that grants a bare
 * "allow" to a ring-2 tool (by misconfiguration or omission) must not be
 * able to skip approval entirely. This originally only covered `category:
 * "write"`; it now also covers `category: "integration"` (GitHub, Jira,
 * Slack, MS Teams, GitLab, chat connectors — W14-1a-f), since those are
 * ring-2 by design and carry the same "changes something outside the
 * sandbox" risk profile as a file write.
 */
function requiresRing2WriteApproval(tool: Tool, policyDecision: PolicyDecisionStub): boolean {
  return (
    (tool.category === "write" || tool.category === "integration") &&
    tool.defaultRing === 2 &&
    policyDecision.decision === "allow"
  );
}

function isToolResult(value: unknown): value is ToolResult {
  return isRecord(value) && "content" in value;
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}

export function createFileReadTool(): Tool {
  return {
    name: "file_read",
    description: "Read a UTF-8 file inside the session workspace.",
    category: "read",
    defaultRing: 3,
    async execute(params: unknown, context: ExecutionContext): Promise<ToolResult> {
      const start = performance.now();
      if (!isFileReadParams(params)) {
        return {
          content: "",
          error: { code: "INVALID_PARAMS", message: "file_read requires a string path." }
        };
      }

      if (params.path.includes("..")) {
        return {
          content: "",
          error: {
            code: "PATH_OUTSIDE_WORKDIR",
            message: "file_read cannot use parent-directory traversal."
          }
        };
      }

      const workdir = resolve(context.workdir);
      const target = resolve(workdir, params.path);
      if (!isWithinWorkdir(workdir, target)) {
        return {
          content: "",
          error: {
            code: "PATH_OUTSIDE_WORKDIR",
            message: "file_read cannot access files outside the session workdir."
          }
        };
      }

      const content = await readFile(target, "utf8");
      return {
        content,
        metadata: {
          bytesRead: Buffer.byteLength(content, "utf8"),
          duration: performance.now() - start,
          path: target
        }
      };
    }
  };
}

interface FileWriteParams {
  path: string;
  content: string;
  approvedDiffHash?: string;
}

interface FileEditParams {
  path: string;
  search: string;
  replace: string;
  approvedDiffHash?: string;
}

function isFileWriteParams(params: unknown): params is FileWriteParams {
  return isRecord(params) && typeof params.path === "string" && typeof params.content === "string";
}

function isFileEditParams(params: unknown): params is FileEditParams {
  return (
    isRecord(params) &&
    typeof params.path === "string" &&
    typeof params.search === "string" &&
    typeof params.replace === "string"
  );
}

export function createFileWriteTool(): ApprovableTool {
  return {
    name: "file_write",
    description: "Write a UTF-8 file inside the session workspace.",
    category: "write",
    defaultRing: 2,
    async prepareApproval(params: unknown, context: ExecutionContext): Promise<ApprovalPreparation | ToolResult> {
      if (!isFileWriteParams(params)) {
        return invalidParams("file_write requires string path and content.");
      }
      const target = await resolveWritableWorkspacePath(context.workdir, params.path);
      if (!target.ok) {
        return toolError("PATH_OUTSIDE_WORKDIR", "file_write cannot access files outside the session workdir.");
      }
      const before = await readOptionalFile(target.path);
      const diff = unifiedDiff(params.path, before, params.content);
      return {
        actionId: actionId("file_write", target.path, diff),
        description: `Write ${params.path}`,
        diff,
        diffHash: hashDiff(diff),
        applyParams: { path: params.path, content: params.content }
      };
    },
    async execute(params: unknown, context: ExecutionContext): Promise<ToolResult> {
      const start = performance.now();
      if (!isFileWriteParams(params)) {
        return invalidParams("file_write requires string path and content.");
      }
      const target = await resolveWritableWorkspacePath(context.workdir, params.path);
      if (!target.ok) {
        return toolError("PATH_OUTSIDE_WORKDIR", "file_write cannot access files outside the session workdir.");
      }
      const before = await readOptionalFile(target.path);
      const diff = unifiedDiff(params.path, before, params.content);
      const diffHash = hashDiff(diff);
      if (params.approvedDiffHash && params.approvedDiffHash !== diffHash) {
        return toolError("APPROVAL_STALE", "Approved diff no longer matches the file on disk.");
      }
      await mkdir(dirname(target.path), { recursive: true });
      await writeFile(target.path, params.content, "utf8");
      return {
        content: { path: target.path, diffHash },
        metadata: {
          bytesWritten: Buffer.byteLength(params.content, "utf8"),
          duration: performance.now() - start,
          path: target.path,
          diffHash
        }
      };
    }
  };
}

export function createFileEditTool(): ApprovableTool {
  return {
    name: "file_edit",
    description: "Replace text in a UTF-8 file inside the session workspace.",
    category: "write",
    defaultRing: 2,
    async prepareApproval(params: unknown, context: ExecutionContext): Promise<ApprovalPreparation | ToolResult> {
      const prepared = await prepareEdit(params, context);
      if (isToolResult(prepared)) {
        return prepared;
      }
      return {
        actionId: actionId("file_edit", prepared.targetPath, prepared.diff),
        description: `Edit ${prepared.requestPath}`,
        diff: prepared.diff,
        diffHash: hashDiff(prepared.diff),
        applyParams: { path: prepared.requestPath, search: prepared.search, replace: prepared.replace }
      };
    },
    async execute(params: unknown, context: ExecutionContext): Promise<ToolResult> {
      const start = performance.now();
      const prepared = await prepareEdit(params, context);
      if (isToolResult(prepared)) {
        return prepared;
      }
      const diffHash = hashDiff(prepared.diff);
      if (isRecord(params) && typeof params.approvedDiffHash === "string" && params.approvedDiffHash !== diffHash) {
        return toolError("APPROVAL_STALE", "Approved diff no longer matches the file on disk.");
      }
      await writeFile(prepared.targetPath, prepared.after, "utf8");
      return {
        content: { path: prepared.targetPath, diffHash },
        metadata: {
          bytesWritten: Buffer.byteLength(prepared.after, "utf8"),
          duration: performance.now() - start,
          path: prepared.targetPath,
          diffHash
        }
      };
    }
  };
}

export interface BashToolOptions {
  timeoutMs?: number;
  maxOutputBytes?: number;
  secretBroker?: SecretBroker;
}

interface BashParams {
  command: string;
  cwd?: string;
  secrets?: string[];
}

const DEFAULT_BASH_TIMEOUT_MS = 30_000;
const DEFAULT_BASH_MAX_OUTPUT_BYTES = 1_000_000;
const NETWORK_BINARIES = [
  "curl",
  "wget",
  "nc",
  "ncat",
  "netcat",
  "ssh",
  "scp",
  "sftp",
  "telnet",
  "ftp",
  "rsync"
];
const NETWORK_COMMAND_PATTERN = new RegExp(String.raw`\b(${NETWORK_BINARIES.join("|")})\b`, "u");
const BACKGROUND_KEYWORD_PATTERN = /\b(nohup|disown|setsid)\b/u;

function isBashParams(params: unknown): params is BashParams {
  return (
    isRecord(params) &&
    typeof params.command === "string" &&
    (params.cwd === undefined || typeof params.cwd === "string") &&
    (params.secrets === undefined || (Array.isArray(params.secrets) && params.secrets.every((entry) => typeof entry === "string")))
  );
}

interface SecretResolutionError extends Error {
  code?: string;
}

function isSecretResolutionError(error: unknown): error is SecretResolutionError {
  return error instanceof Error && "code" in error;
}

async function resolveSecretEnv(
  handles: string[] | undefined,
  broker: SecretBroker | undefined,
  sessionId: string
): Promise<{ ok: true; env: Record<string, string> } | { ok: false; result: ToolResult }> {
  if (!handles || handles.length === 0) {
    return { ok: true, env: {} };
  }
  if (!broker) {
    return {
      ok: false,
      result: toolError("SECRET_BROKER_UNAVAILABLE", "bash requires a secret broker to resolve secret:// handles.")
    };
  }
  const env: Record<string, string> = {};
  for (const handle of handles) {
    try {
      await broker.injectInto(handle, { sessionId }, env);
    } catch (error) {
      const code = isSecretResolutionError(error) ? (error.code ?? "SECRET_RESOLUTION_FAILED") : "SECRET_RESOLUTION_FAILED";
      const message = error instanceof Error ? error.message : "Secret resolution failed.";
      return { ok: false, result: toolError(code, message) };
    }
  }
  return { ok: true, env };
}

function isBackgroundCommand(command: string): boolean {
  const trimmed = command.trim();
  if (BACKGROUND_KEYWORD_PATTERN.test(trimmed)) {
    return true;
  }
  return trimmed.endsWith("&") && !trimmed.endsWith("&&");
}

function tokenizeCommand(command: string): string[] {
  const matches = command.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/gu) ?? [];
  return matches.map((token) => token.replaceAll(/^['"]|['"]$/gu, ""));
}

function findOutOfWorkspaceAbsolutePath(command: string, workspaceRoot: string): string | undefined {
  for (const token of tokenizeCommand(command)) {
    if (!token.startsWith("/")) {
      continue;
    }
    const target = resolve(token);
    if (target === workspaceRoot || isWithinWorkdir(workspaceRoot, target)) {
      continue;
    }
    return token;
  }
  return undefined;
}

function guardBashCommand(command: string, workspaceRoot: string): ToolResult | undefined {
  if (NETWORK_COMMAND_PATTERN.test(command)) {
    return toolError("NETWORK_BLOCKED", "bash cannot invoke networking commands; network access is disabled by default.");
  }
  if (isBackgroundCommand(command)) {
    return toolError("BACKGROUND_BLOCKED", "bash cannot run background processes.");
  }
  const outsidePath = findOutOfWorkspaceAbsolutePath(command, workspaceRoot);
  if (outsidePath) {
    return toolError("PATH_OUTSIDE_WORKSPACE", `bash command references a path outside the workspace: ${outsidePath}`);
  }
  return undefined;
}

async function resolveBashCwd(workdir: string, cwdInput: string): Promise<{ ok: true; path: string } | { ok: false }> {
  if (cwdInput.includes("..")) {
    return { ok: false };
  }
  const resolved = resolveWorkspacePath(workdir, cwdInput);
  if (!resolved.ok) {
    return { ok: false };
  }
  const realWorkspace = await realpath(resolve(workdir));
  try {
    const realTarget = await realpath(resolved.path);
    return isWithinWorkdir(realWorkspace, realTarget) ? { ok: true, path: resolved.path } : { ok: false };
  } catch {
    return { ok: false };
  }
}

interface BashExecError extends Error {
  code?: number | string | null;
  killed?: boolean;
  signal?: string | null;
  stdout?: string;
  stderr?: string;
}

function isBashExecError(error: unknown): error is BashExecError {
  return error instanceof Error;
}

export function createBashTool(options: BashToolOptions = {}): Tool {
  const timeoutMs = options.timeoutMs ?? DEFAULT_BASH_TIMEOUT_MS;
  const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_BASH_MAX_OUTPUT_BYTES;

  return {
    name: "bash",
    description: "Run a shell command inside the session workspace. No network access, no background processes.",
    category: "exec",
    defaultRing: 1,
    async execute(params: unknown, context: ExecutionContext): Promise<ToolResult> {
      const start = performance.now();
      if (!isBashParams(params)) {
        return invalidParams("bash requires a string command and an optional string cwd.");
      }

      const cwdResolution = await resolveBashCwd(context.workdir, params.cwd ?? ".");
      if (!cwdResolution.ok) {
        return toolError("CWD_OUTSIDE_WORKSPACE", "bash cwd must resolve inside the session workspace.");
      }

      const guardResult = guardBashCommand(params.command, resolve(context.workdir));
      if (guardResult) {
        return guardResult;
      }

      const secretEnv = await resolveSecretEnv(params.secrets, options.secretBroker, context.sessionId);
      if (!secretEnv.ok) {
        return secretEnv.result;
      }

      try {
        const { stdout, stderr } = await execFileAsync("/bin/bash", ["-c", params.command], {
          cwd: cwdResolution.path,
          timeout: timeoutMs,
          killSignal: "SIGKILL",
          maxBuffer: maxOutputBytes,
          env: { ...process.env, ...secretEnv.env }
        });
        return {
          content: { stdout, stderr, exitCode: 0 },
          metadata: { duration: performance.now() - start, path: cwdResolution.path }
        };
      } catch (error) {
        if (!isBashExecError(error)) {
          throw error;
        }
        if (error.killed && error.signal) {
          return toolError("TIMEOUT", `bash command exceeded the ${String(timeoutMs)}ms timeout and was killed.`);
        }
        if (/maxBuffer/u.test(error.message)) {
          return toolError("OUTPUT_TOO_LARGE", `bash command output exceeded the ${String(maxOutputBytes)}-byte limit.`);
        }
        if (typeof error.code === "number") {
          return {
            content: { stdout: error.stdout ?? "", stderr: error.stderr ?? "", exitCode: error.code },
            metadata: { duration: performance.now() - start, path: cwdResolution.path }
          };
        }
        return toolError("BASH_FAILED", error.message);
      }
    }
  };
}

interface RepoSearchParams {
  pattern: string;
  path?: string;
}

interface RgMatch {
  path: string;
  lineNumber: number;
  line: string;
}

function isRepoSearchParams(params: unknown): params is RepoSearchParams {
  return isRecord(params) && typeof params.pattern === "string" && (params.path === undefined || typeof params.path === "string");
}

interface RgJsonLine {
  type: string;
  data?: {
    path?: { text?: string };
    line_number?: number;
    lines?: { text?: string };
  };
}

function parseRipgrepJson(stdout: string): RgMatch[] {
  const matches: RgMatch[] = [];
  for (const rawLine of stdout.split("\n")) {
    if (!rawLine.trim()) {
      continue;
    }
    const parsed = JSON.parse(rawLine) as RgJsonLine;
    if (parsed.type !== "match" || !parsed.data?.path?.text || parsed.data.line_number === undefined) {
      continue;
    }
    matches.push({
      path: parsed.data.path.text,
      lineNumber: parsed.data.line_number,
      line: (parsed.data.lines?.text ?? "").replace(/\n$/u, "")
    });
  }
  return matches;
}

function rankMatchesByFile(matches: RgMatch[]): RgMatch[] {
  const countByPath = new Map<string, number>();
  for (const match of matches) {
    countByPath.set(match.path, (countByPath.get(match.path) ?? 0) + 1);
  }
  return [...matches].sort((left, right) => {
    const countDelta = (countByPath.get(right.path) ?? 0) - (countByPath.get(left.path) ?? 0);
    if (countDelta !== 0) {
      return countDelta;
    }
    if (left.path !== right.path) {
      return left.path < right.path ? -1 : 1;
    }
    return left.lineNumber - right.lineNumber;
  });
}

export function createRepoSearchTool(): Tool {
  return {
    name: "repo_search",
    description: "Search the workspace with ripgrep; returns matches ranked by per-file match count.",
    category: "read",
    defaultRing: 3,
    async execute(params: unknown, context: ExecutionContext): Promise<ToolResult> {
      const start = performance.now();
      if (!isRepoSearchParams(params)) {
        return invalidParams("repo_search requires a string pattern.");
      }
      const target = params.path ? resolveWorkspacePath(context.workdir, params.path) : { ok: true as const, path: resolve(context.workdir) };
      if (!target.ok) {
        return toolError("PATH_OUTSIDE_WORKDIR", "repo_search cannot search outside the session workdir.");
      }
      try {
        const { stdout } = await execFileAsync("rg", ["--json", "-e", params.pattern, target.path], {
          cwd: resolve(context.workdir),
          maxBuffer: 10_000_000
        });
        return {
          content: { matches: rankMatchesByFile(parseRipgrepJson(stdout)) },
          metadata: { duration: performance.now() - start, path: target.path }
        };
      } catch (error) {
        if (isBashExecError(error) && error.code === 1) {
          return { content: { matches: [] }, metadata: { duration: performance.now() - start } };
        }
        throw error;
      }
    }
  };
}

interface GitStatusEntry {
  path: string;
  status: string;
}

function parseGitPorcelain(stdout: string): GitStatusEntry[] {
  return stdout
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => ({ status: line.slice(0, 2).trim(), path: line.slice(3) }));
}

export function createGitStatusTool(): Tool {
  return {
    name: "git_status",
    description: "Report working-tree status via `git status --porcelain`.",
    category: "read",
    defaultRing: 2,
    async execute(_params: unknown, context: ExecutionContext): Promise<ToolResult> {
      const start = performance.now();
      const { stdout } = await execFileAsync("git", ["status", "--porcelain"], { cwd: resolve(context.workdir) });
      return {
        content: { entries: parseGitPorcelain(stdout) },
        metadata: { duration: performance.now() - start }
      };
    }
  };
}

interface GitDiffParams {
  staged?: boolean;
  path?: string;
}

function isGitDiffParams(params: unknown): params is GitDiffParams {
  return (
    !isRecord(params) ||
    ((params.staged === undefined || typeof params.staged === "boolean") &&
      (params.path === undefined || typeof params.path === "string"))
  );
}

export function createGitDiffTool(): Tool {
  return {
    name: "git_diff",
    description: "Show unstaged or staged changes via `git diff`.",
    category: "read",
    defaultRing: 2,
    async execute(params: unknown, context: ExecutionContext): Promise<ToolResult> {
      const start = performance.now();
      if (!isGitDiffParams(params)) {
        return invalidParams("git_diff accepts optional boolean staged and string path.");
      }
      const args = ["diff", ...(params.staged ? ["--cached"] : [])];
      if (params.path) {
        const target = resolveWorkspacePath(context.workdir, params.path);
        if (!target.ok) {
          return toolError("PATH_OUTSIDE_WORKDIR", "git_diff cannot access paths outside the session workdir.");
        }
        args.push("--", params.path);
      }
      const { stdout } = await execFileAsync("git", args, { cwd: resolve(context.workdir), maxBuffer: 10_000_000 });
      return { content: stdout, metadata: { duration: performance.now() - start } };
    }
  };
}

interface GitCommitParams {
  message: string;
  approvedDiffHash?: string;
}

function isGitCommitParams(params: unknown): params is GitCommitParams {
  return isRecord(params) && typeof params.message === "string";
}

async function stagedDiff(workdir: string): Promise<string> {
  const { stdout } = await execFileAsync("git", ["diff", "--cached"], { cwd: resolve(workdir), maxBuffer: 10_000_000 });
  return stdout;
}

export function createGitCommitTool(): ApprovableTool {
  return {
    name: "git_commit",
    description: "Commit currently staged changes via `git commit`.",
    category: "write",
    defaultRing: 2,
    async prepareApproval(params: unknown, context: ExecutionContext): Promise<ApprovalPreparation | ToolResult> {
      if (!isGitCommitParams(params)) {
        return invalidParams("git_commit requires a string message.");
      }
      const diff = await stagedDiff(context.workdir);
      if (!diff.trim()) {
        return toolError("NOTHING_STAGED", "git_commit requires staged changes; nothing is staged.");
      }
      return {
        actionId: actionId("git_commit", context.workdir, diff),
        description: `Commit: ${params.message}`,
        diff,
        diffHash: hashDiff(diff),
        applyParams: { message: params.message }
      };
    },
    async execute(params: unknown, context: ExecutionContext): Promise<ToolResult> {
      const start = performance.now();
      if (!isGitCommitParams(params)) {
        return invalidParams("git_commit requires a string message.");
      }
      const diff = await stagedDiff(context.workdir);
      if (!diff.trim()) {
        return toolError("NOTHING_STAGED", "git_commit requires staged changes; nothing is staged.");
      }
      const diffHash = hashDiff(diff);
      if (params.approvedDiffHash && params.approvedDiffHash !== diffHash) {
        return toolError("APPROVAL_STALE", "Staged changes no longer match the diff that was approved.");
      }
      await execFileAsync(
        "git",
        ["-c", "user.email=archon-agent@example.invalid", "-c", "user.name=Archon Agent", "commit", "-m", params.message],
        { cwd: resolve(context.workdir) }
      );
      const { stdout: commitHash } = await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: resolve(context.workdir) });
      return {
        content: { commit: commitHash.trim(), diffHash },
        metadata: { duration: performance.now() - start, diffHash }
      };
    }
  };
}

const denyAllPolicyEvaluator: PolicyEvaluator = {
  evaluate: () => ({
    id: "pd_default_deny",
    decision: "deny",
    matchedRuleId: undefined,
    reason: "No policy evaluator configured; default deny.",
    severity: "high",
    latencyMicros: 1
  })
};

function unregisteredToolDecision(name: string): PolicyDecisionStub {
  return {
    id: "pd_unregistered_tool",
    decision: "deny",
    matchedRuleId: undefined,
    reason: `Tool is not registered: ${name}`,
    severity: "high",
    latencyMicros: 1
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
