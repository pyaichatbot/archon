#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { ApprovalGate, type ApprovalDecision, type ApprovalPrompt } from "@archon/approval";
import { renderReplay, SQLiteAuditStore } from "@archon/audit";
import { InMemoryAgentSessionRuntime } from "@archon/core";
import { LiteLLMGateway, ResilientGateway } from "@archon/gateway";
import { evaluatePolicy, loadPolicyFromFile, validatePolicyYaml, type PolicyBundle } from "@archon/policy";
import { StaticSecretBroker } from "@archon/secrets";
import {
  createBashTool,
  createFileEditTool,
  createFileReadTool,
  createFileWriteTool,
  createGitCommitTool,
  createGitDiffTool,
  createGitStatusTool,
  createRepoSearchTool,
  RateLimiter,
  ToolRegistry
} from "@archon/tool-router";

export interface CliIo {
  stdout(line: string): void;
  stderr(line: string): void;
}

const consoleIo: CliIo = {
  stdout: (line) => {
    console.log(line);
  },
  stderr: (line) => {
    console.error(line);
  }
};

interface StartOptions {
  workdir: string;
  path?: string;
  writePath?: string;
  content?: string;
  message?: string;
  bashCommand?: string;
  bashSecrets?: string[];
  searchPattern?: string;
  searchPath?: string;
  gitStatus?: boolean;
  gitDiffPath?: string;
  gitDiffStaged?: boolean;
  gitCommitMessage?: string;
  secretsFile?: string;
  rateLimitPerMinute?: number;
  gatewayEndpoint?: string;
  gatewayApiKey?: string;
  model: string;
  policy?: string;
  auditDb: string;
  approval?: ApprovalDecision;
  approver: string;
}

export interface CliDependencies {
  fetch?: typeof fetch;
  approvalPrompt?: (prompt: ApprovalPrompt) => Promise<ApprovalDecision>;
  stdin?: NodeJS.ReadableStream;
  stdout?: NodeJS.WritableStream;
}

type PlannedToolCall =
  | { name: "file_read"; params: { path: string } }
  | { name: "file_write"; params: { path: string; content: string } }
  | { name: "file_edit"; params: { path: string; search: string; replace: string } }
  | { name: "bash"; params: { command: string; secrets?: string[] } }
  | { name: "repo_search"; params: { pattern: string; path?: string } }
  | { name: "git_status"; params: Record<string, never> }
  | { name: "git_diff"; params: { staged?: boolean; path?: string } }
  | { name: "git_commit"; params: { message: string } };

export async function runCli(argv: string[], io: CliIo = consoleIo, dependencies: CliDependencies = {}): Promise<number> {
  try {
    if (argv[0] === "policy" && argv[1] === "validate") {
      return await runPolicyValidate(argv.slice(2), io);
    }
    if (argv[0] === "session" && argv[1] === "start") {
      return await runSessionStart(argv.slice(2), io, dependencies);
    }
    if (argv[0] === "audit" && argv[1] === "events") {
      return await runAuditEvents(argv.slice(2), io);
    }
    if (argv[0] === "audit" && argv[1] === "verify") {
      return await runAuditVerify(argv.slice(2), io);
    }
    if (argv[0] === "audit" && argv[1] === "replay") {
      return await runAuditReplay(argv.slice(2), io);
    }

    io.stderr(
      "Usage: archon session start --workdir <dir> --path <file> [--policy <file>] [--audit-db <path>]\nUsage: archon policy validate <file>\nUsage: archon audit events --session <id> [--audit-db <path>]\nUsage: archon audit verify --session <id> [--audit-db <path>]\nUsage: archon audit replay --session <id> [--audit-db <path>]"
    );
    return 2;
  } catch (error) {
    io.stderr(error instanceof Error ? error.message : "Unknown CLI error");
    return 1;
  }
}

async function runSessionStart(args: string[], io: CliIo, dependencies: CliDependencies): Promise<number> {
  const options = parseStartOptions(args);
  const audit = await SQLiteAuditStore.create(options.auditDb);
  const policy = options.policy ? await loadPolicyFromFile(options.policy) : emptyPolicyBundle();
  const runtime = new InMemoryAgentSessionRuntime();
  const session = await runtime.start({
    agentId: "coding-v1",
    userId: "local-user",
    workdir: options.workdir,
    model: {
      gateway: "litellm",
      provider: "anthropic",
      model: options.model,
      maxTokens: 4096,
      temperature: 0,
      contextBudgetFraction: 0.6
    },
    tools: { allowed: ["file_read", "file_write", "file_edit"] },
    approvals: { mode: "manual" }
  });
  await audit.append({
    sessionId: session.id,
    eventType: "session_start",
    actorId: session.userId,
    payload: { workdir: options.workdir },
    timestamp: new Date()
  });

  await runtime.activate(session.id);
  const plannedToolCall = await planToolCall(options, session.id, session.userId, audit, dependencies);
  const approvalGate = new ApprovalGate({
    approverId: options.approver,
    decide: (prompt) => {
      io.stdout(prompt.diff);
      if (options.approval) {
        return Promise.resolve(options.approval);
      }
      return dependencies.approvalPrompt
        ? dependencies.approvalPrompt(prompt)
        : promptForApproval(prompt, dependencies.stdin ?? process.stdin, dependencies.stdout ?? process.stdout);
    }
  });
  const secretBroker = options.secretsFile ? new StaticSecretBroker(await readSecretsFile(options.secretsFile)) : undefined;
  const rateLimiter =
    options.rateLimitPerMinute === undefined ? undefined : new RateLimiter({ defaultPerMinute: options.rateLimitPerMinute });
  const registry = new ToolRegistry(
    [
      createFileReadTool(),
      createFileWriteTool(),
      createFileEditTool(),
      createBashTool(secretBroker ? { secretBroker } : {}),
      createRepoSearchTool(),
      createGitStatusTool(),
      createGitDiffTool(),
      createGitCommitTool()
    ],
    {
      evaluate: (request) => evaluatePolicy(policy, request)
    },
    approvalGate,
    rateLimiter
  );
  const result = await registry.execute(plannedToolCall.name, plannedToolCall.params, {
    sessionId: session.id,
    userId: session.userId,
    workdir: options.workdir,
    auditEmitter: {
      emit: async (event) => {
        await audit.append(event);
      }
    }
  });

  if (!result.ok) {
    io.stderr(`${result.error.code}: ${result.error.message}`);
    return 1;
  }
  if (typeof result.value.content === "string") {
    io.stdout(result.value.content);
  } else {
    io.stdout(JSON.stringify(result.value.content));
  }

  await runtime.terminate(session.id, "completed");
  await audit.append({
    sessionId: session.id,
    eventType: "session_end",
    actorId: session.userId,
    payload: { status: "completed" },
    timestamp: new Date()
  });
  return 0;
}

async function readSecretsFile(path: string): Promise<Record<string, string>> {
  const parsed = JSON.parse(await readFile(path, "utf8")) as unknown;
  if (!isRecord(parsed) || !Object.values(parsed).every((value) => typeof value === "string")) {
    throw new Error("--secrets-file must contain a JSON object mapping secret:// handles to string values.");
  }
  return parsed as Record<string, string>;
}

async function planToolCall(
  options: StartOptions,
  sessionId: string,
  actorId: string,
  audit: SQLiteAuditStore,
  dependencies: CliDependencies
): Promise<PlannedToolCall> {
  if (options.writePath && options.content !== undefined) {
    return { name: "file_write", params: { path: options.writePath, content: options.content } };
  }
  if (options.bashCommand !== undefined) {
    return {
      name: "bash",
      params: { command: options.bashCommand, ...(options.bashSecrets ? { secrets: options.bashSecrets } : {}) }
    };
  }
  if (options.searchPattern !== undefined) {
    return {
      name: "repo_search",
      params: { pattern: options.searchPattern, ...(options.searchPath ? { path: options.searchPath } : {}) }
    };
  }
  if (options.gitStatus) {
    return { name: "git_status", params: {} };
  }
  if (options.gitDiffPath !== undefined) {
    return {
      name: "git_diff",
      params: {
        ...(options.gitDiffStaged ? { staged: true } : {}),
        ...(options.gitDiffPath !== "." ? { path: options.gitDiffPath } : {})
      }
    };
  }
  if (options.gitCommitMessage !== undefined) {
    return { name: "git_commit", params: { message: options.gitCommitMessage } };
  }
  if (!options.message) {
    return { name: "file_read", params: { path: options.path as string } };
  }
  if (!options.gatewayEndpoint || !options.gatewayApiKey) {
    throw new Error("--gateway-endpoint and --gateway-api-key are required with --message");
  }

  await audit.append({
    sessionId,
    eventType: "llm_request",
    actorId,
    payload: { provider: "anthropic", model: options.model, message: options.message },
    timestamp: new Date()
  });
  const primaryGateway = new LiteLLMGateway({
    endpoint: options.gatewayEndpoint,
    apiKey: options.gatewayApiKey,
    ...(dependencies.fetch ? { fetch: dependencies.fetch } : {})
  });
  const gateway = new ResilientGateway({ providers: [{ name: "primary", gateway: primaryGateway }] });
  let content = "";
  for await (const chunk of gateway.complete(
    {
      messages: [
        {
          role: "user",
          content: options.message
        }
      ],
      model: options.model,
      maxTokens: 512,
      temperature: 0
    },
    { provider: "anthropic", traceId: sessionId }
  )) {
    if (chunk.type === "delta") {
      content += chunk.content;
    }
  }
  await audit.append({
    sessionId,
    eventType: "llm_response",
    actorId,
    payload: { provider: "anthropic", model: options.model, content },
    timestamp: new Date()
  });
  return parsePlannedToolCall(content);
}

async function runAuditVerify(args: string[], io: CliIo): Promise<number> {
  const values = parseKeyValueArgs(args);
  const sessionId = values.get("session");
  if (!sessionId) {
    io.stderr("Usage: archon audit verify --session <id> [--audit-db <path>]");
    return 2;
  }
  const auditDb = values.get("audit-db") ?? join(homedir(), ".archon", "audit.db");
  const audit = new SQLiteAuditStore(resolve(auditDb));
  const result = await audit.verify(sessionId);

  io.stdout(`session: ${sessionId}`);
  io.stdout(`events verified: ${String(result.eventsVerified)}`);
  io.stdout(`signatures valid: ${result.signaturesValid ? "yes" : "no"}`);
  io.stdout(`gaps: ${result.errors.some((error) => error.includes("Expected seq")) ? "detected" : "none"}`);
  io.stdout(`signing keys: ${result.keyIds.join(", ") || "none"}`);

  if (!result.ok) {
    io.stderr(`TAMPER DETECTED${result.firstFailureSeq === undefined ? "" : ` at seq ${String(result.firstFailureSeq)}`}`);
    for (const error of result.errors) {
      io.stderr(`  - ${error}`);
    }
    return 1;
  }
  io.stdout("verification: ok");
  return 0;
}

async function runAuditReplay(args: string[], io: CliIo): Promise<number> {
  const values = parseKeyValueArgs(args);
  const sessionId = values.get("session");
  if (!sessionId) {
    io.stderr("Usage: archon audit replay --session <id> [--audit-db <path>]");
    return 2;
  }
  const auditDb = values.get("audit-db") ?? join(homedir(), ".archon", "audit.db");
  const audit = new SQLiteAuditStore(resolve(auditDb));
  const events = await audit.query({ sessionId });
  for (const line of renderReplay(events)) {
    io.stdout(line);
  }
  return 0;
}

async function runPolicyValidate(args: string[], io: CliIo): Promise<number> {
  const policyPath = args[0];
  if (!policyPath) {
    io.stderr("Usage: archon policy validate <file>");
    return 2;
  }
  const result = validatePolicyYaml(await readFile(resolve(policyPath), "utf8"));
  if (!result.ok) {
    for (const error of result.errors) {
      io.stderr(error);
    }
    return 1;
  }
  io.stdout(`Policy valid: ${resolve(policyPath)}`);
  return 0;
}

async function runAuditEvents(args: string[], io: CliIo): Promise<number> {
  const values = parseKeyValueArgs(args);
  const sessionId = values.get("session");
  if (!sessionId) {
    io.stderr("Usage: archon audit events --session <id> [--audit-db <path>]");
    return 2;
  }
  const auditDb = values.get("audit-db") ?? join(homedir(), ".archon", "audit.db");
  const audit = new SQLiteAuditStore(resolve(auditDb));
  const events = await audit.query({ sessionId });
  for (const event of events) {
    io.stdout(`${String(event.seq)} ${event.timestamp.toISOString()} ${event.eventType} ${event.actorId}`);
  }
  return 0;
}

function parseStartOptions(args: string[]): StartOptions {
  const values = parseKeyValueArgs(args);

  const workdir = values.get("workdir");
  const path = values.get("path");
  const writePath = values.get("write-path");
  const message = values.get("message");
  const bashCommand = values.get("bash");
  const searchPattern = values.get("search");
  const gitStatus = values.get("git-status") !== undefined;
  const gitDiffPath = values.get("git-diff");
  const gitCommitMessage = values.get("git-commit-message");
  const rateLimitRaw = values.get("rate-limit-per-minute");
  if (!workdir) {
    throw new Error("--workdir is required");
  }
  if (!path && !message && !writePath && bashCommand === undefined && searchPattern === undefined && !gitStatus && gitDiffPath === undefined && gitCommitMessage === undefined) {
    throw new Error("--path, --write-path, --message, --bash, --search, --git-status, --git-diff, or --git-commit-message is required");
  }
  if (writePath && values.get("content") === undefined) {
    throw new Error("--content is required with --write-path");
  }
  if (rateLimitRaw !== undefined && Number.isNaN(Number(rateLimitRaw))) {
    throw new Error("--rate-limit-per-minute must be a number");
  }

  return {
    workdir: resolve(workdir),
    ...(path ? { path } : {}),
    ...(writePath ? { writePath } : {}),
    ...(values.get("content") !== undefined ? { content: values.get("content") as string } : {}),
    ...(message ? { message } : {}),
    ...(bashCommand !== undefined ? { bashCommand } : {}),
    ...(values.get("bash-secrets") ? { bashSecrets: (values.get("bash-secrets") as string).split(",") } : {}),
    ...(searchPattern !== undefined ? { searchPattern } : {}),
    ...(values.get("search-path") ? { searchPath: values.get("search-path") as string } : {}),
    ...(gitStatus ? { gitStatus } : {}),
    ...(gitDiffPath !== undefined ? { gitDiffPath } : {}),
    ...(values.get("git-diff-staged") !== undefined ? { gitDiffStaged: true } : {}),
    ...(gitCommitMessage !== undefined ? { gitCommitMessage } : {}),
    ...(values.get("secrets-file") ? { secretsFile: resolve(values.get("secrets-file") as string) } : {}),
    ...(rateLimitRaw !== undefined ? { rateLimitPerMinute: Number(rateLimitRaw) } : {}),
    ...(values.get("gateway-endpoint") ? { gatewayEndpoint: values.get("gateway-endpoint") as string } : {}),
    ...(values.get("gateway-api-key") ? { gatewayApiKey: values.get("gateway-api-key") as string } : {}),
    model: values.get("model") ?? "configured-by-org",
    ...(values.get("policy") ? { policy: resolve(values.get("policy") as string) } : {}),
    auditDb: values.get("audit-db") ?? join(homedir(), ".archon", "audit.db"),
    ...(values.get("approval") ? { approval: parseApproval(values.get("approval") as string) } : {}),
    approver: values.get("approver") ?? "local-user"
  };
}

function parsePlannedToolCall(content: string): PlannedToolCall {
  const parsed = JSON.parse(content) as unknown;
  if (!isRecord(parsed) || !isRecord(parsed.params)) {
    throw new Error("Gateway response must be a supported tool call.");
  }
  if (parsed.tool === "file_read" && typeof parsed.params.path === "string") {
    return { name: "file_read", params: { path: parsed.params.path } };
  }
  if (
    parsed.tool === "file_write" &&
    typeof parsed.params.path === "string" &&
    typeof parsed.params.content === "string"
  ) {
    return { name: "file_write", params: { path: parsed.params.path, content: parsed.params.content } };
  }
  if (
    parsed.tool === "file_edit" &&
    typeof parsed.params.path === "string" &&
    typeof parsed.params.search === "string" &&
    typeof parsed.params.replace === "string"
  ) {
    return {
      name: "file_edit",
      params: { path: parsed.params.path, search: parsed.params.search, replace: parsed.params.replace }
    };
  }
  if (parsed.tool === "bash" && typeof parsed.params.command === "string") {
    const secrets = parsed.params.secrets;
    return {
      name: "bash",
      params: {
        command: parsed.params.command,
        ...(Array.isArray(secrets) && secrets.every((entry) => typeof entry === "string") ? { secrets } : {})
      }
    };
  }
  if (parsed.tool === "repo_search" && typeof parsed.params.pattern === "string") {
    return {
      name: "repo_search",
      params: {
        pattern: parsed.params.pattern,
        ...(typeof parsed.params.path === "string" ? { path: parsed.params.path } : {})
      }
    };
  }
  if (parsed.tool === "git_status") {
    return { name: "git_status", params: {} };
  }
  if (parsed.tool === "git_diff") {
    return {
      name: "git_diff",
      params: {
        ...(typeof parsed.params.staged === "boolean" ? { staged: parsed.params.staged } : {}),
        ...(typeof parsed.params.path === "string" ? { path: parsed.params.path } : {})
      }
    };
  }
  if (parsed.tool === "git_commit" && typeof parsed.params.message === "string") {
    return { name: "git_commit", params: { message: parsed.params.message } };
  }
  throw new Error("Gateway response must be a supported file tool call with valid params.");
}

function emptyPolicyBundle(): PolicyBundle {
  return { version: 1, rules: [] };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseKeyValueArgs(args: string[]): Map<string, string> {
  const values = new Map<string, string>();
  for (let index = 0; index < args.length; index += 2) {
    const key = args[index];
    const value = args[index + 1];
    if (!key?.startsWith("--") || value === undefined) {
      const near = key ?? "<empty>";
      throw new Error(`Invalid argument near ${near}`);
    }
    values.set(key.slice(2), value);
  }
  return values;
}

function parseApproval(value: string): ApprovalDecision {
  if (value === "approve" || value === "reject") {
    return value;
  }
  throw new Error("--approval must be approve or reject");
}

async function promptForApproval(
  prompt: ApprovalPrompt,
  input: NodeJS.ReadableStream,
  output: NodeJS.WritableStream
): Promise<ApprovalDecision> {
  const readline = createInterface({ input, output });
  try {
    const answer = (await readline.question(`Approve ${prompt.actionId}? [approve/reject] `)).trim().toLowerCase();
    return answer === "approve" ? "approve" : "reject";
  } finally {
    readline.close();
  }
}

/* v8 ignore start -- real process entrypoint; only runs under `node dist/index.js`, not under the test runner */
const entrypoint = process.argv[1];
if (entrypoint && import.meta.url === `file://${entrypoint}`) {
  const exitCode = await runCli(process.argv.slice(2));
  process.exitCode = exitCode;
}
/* v8 ignore stop */
