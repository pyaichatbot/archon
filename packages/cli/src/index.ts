#!/usr/bin/env node
import { execFile } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { ApprovalGate, type ApprovalDecision, type ApprovalPrompt } from "@archon/approval";
import { PostgresAuditStore, renderReplay, renderReplayDocument, renderReplayJson, SQLiteAuditStore } from "@archon/audit";
import { generateComplianceReport } from "@archon/compliance";
import { InMemoryAgentSessionRuntime } from "@archon/core";
import { LiteLLMGateway, ResilientGateway, type LLMMessage } from "@archon/gateway";
import { evaluatePolicy, evaluatePolicyAsync, loadPolicyFromFile, loadPolicyTemplates, RedisPolicyCache, validatePolicyYaml, type PolicyBundle, type PolicyCacheClient } from "@archon/policy";
import { StaticSecretBroker } from "@archon/secrets";
import { FIRST_PARTY_EXTENSIONS } from "@archon/sdk";
import { buildServer, createWebhookNotificationSink, QueuedApprovalGate, type PendingApproval, type ServerTlsOptions } from "@archon/server";
import { approveSkill, generateSkillSigningKey, JsonSkillGovernanceStore, revokeSkill, signSkillContent } from "@archon/skills";
import type { FastifyInstance } from "fastify";
import { InMemoryTelemetry } from "@archon/telemetry";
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
import { WorkflowManager, type GitPort, type VerificationCheck } from "@archon/workflow";
import type { AuditEmitter } from "@archon/core";

const execFileAsync = promisify(execFile);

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
  /**
   * Test-only hook invoked once the server is listening, receiving the live
   * FastifyInstance. When provided, `runCli` awaits it and returns instead of
   * registering SIGINT/SIGTERM handlers, so tests can inject requests and
   * close the server deterministically instead of the process running
   * forever (as it does for a real `archon server start`).
   */
  onServerReady?: (app: FastifyInstance) => void | Promise<void>;
  /**
   * Test-only override for the "paste the code from your browser" prompt
   * used by `archon login`. Defaults to an interactive stdin/stdout prompt.
   */
  loginCodePrompt?: () => Promise<string>;
  /** Test/embedding override for process.env. */
  env?: Record<string, string | undefined>;
  /** Test/embedding override for interactive chat completion. Production uses the configured gateway. */
  chatComplete?: (messages: readonly LLMMessage[]) => Promise<string>;
  /** Test/embedding override for server audit-store construction. Production uses SQLite or pg-backed DATABASE_URL. */
  createServerAuditStore?: (
    databaseUrl: string | undefined,
    sqlitePath: string
  ) => Promise<{ kind: "sqlite" | "postgres"; store: SQLiteAuditStore | PostgresAuditStore }>;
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

const activeCliSessions = new Map<
  string,
  {
    runtime: InMemoryAgentSessionRuntime;
    auditEmitter: AuditEmitter;
    actorId: string;
    killed: boolean;
  }
>();

export async function runCli(argv: string[], io: CliIo = consoleIo, dependencies: CliDependencies = {}): Promise<number> {
  try {
    if (argv.length === 0) {
      io.stdout(renderWelcomeScreen({ color: shouldUseColor(dependencies.env ?? process.env) }));
      return 0;
    }
    if (argv[0] === "--help" || argv[0] === "-h" || argv[0] === "help") {
      io.stdout(usageText());
      return 0;
    }
    if (argv[0] === "--version" || argv[0] === "-v" || argv[0] === "version") {
      return await runVersion(io);
    }
    if (argv[0] === "/plan") {
      return await runWorkflowPlan(argv.slice(1), io);
    }
    if (argv[0] === "/execute") {
      return await runWorkflowExecute(argv.slice(1), io);
    }
    if (argv[0] === "/verify") {
      return await runWorkflowVerify(argv.slice(1), io);
    }
    if (argv[0] === "policy" && argv[1] === "validate") {
      return await runPolicyValidate(argv.slice(2), io);
    }
    if (argv[0] === "policy" && argv[1] === "eval") {
      return await runPolicyEval(argv.slice(2), io);
    }
    if (argv[0] === "session" && argv[1] === "start") {
      return await runSessionStart(argv.slice(2), io, dependencies);
    }
    if (argv[0] === "server" && argv[1] === "start") {
      return await runServerStart(argv.slice(2), io, dependencies);
    }
    if (argv[0] === "chat") {
      return await runChat(argv.slice(1), io, dependencies);
    }
    if (argv[0] === "login") {
      return await runLogin(argv.slice(1), io, dependencies);
    }
    if (argv[0] === "session" && argv[1] === "kill") {
      return await runSessionKill(argv.slice(2), io);
    }
    if (argv[0] === "skill" && argv[1] === "sign") {
      return await runSkillSign(argv.slice(2), io);
    }
    if (argv[0] === "skill" && argv[1] === "approve") {
      return await runSkillApprove(argv.slice(2), io);
    }
    if (argv[0] === "skill" && argv[1] === "revoke") {
      return await runSkillRevoke(argv.slice(2), io);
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
    if (argv[0] === "compliance" && argv[1] === "report") {
      return await runComplianceReport(argv.slice(2), io);
    }
    if (argv[0] === "extension" && argv[1] === "list") {
      return runExtensionList(io);
    }
    if (argv[0] === "setup") {
      return await runSetup(argv.slice(1), io);
    }
    if (argv[0] === "doctor") {
      return await runDoctor(argv.slice(1), io);
    }
    if (argv[0] === "model" && argv[1] === "list") {
      return await runModelList(argv.slice(2), io, dependencies);
    }

    io.stderr(`Unknown command: ${argv.join(" ")}\nRun \`archon --help\` for the full command list.`);
    return 2;
  } catch (error) {
    io.stderr(error instanceof Error ? error.message : "Unknown CLI error");
    return 1;
  }
}

function usageText(): string {
  return "Usage: archon --version | -v | version\nUsage: archon setup [--dir <path>]\nUsage: archon doctor [--dir <path>] [--policy <file>]\nUsage: archon /plan --workdir <dir> --task <task> [--discussion <text>]\nUsage: archon /execute --workdir <dir> --plan-id <id> --policy <file>\nUsage: archon /verify --workdir <dir> --plan-id <id> --checks <name:pass|fail:output,...>\nUsage: archon chat --gateway-endpoint <url> --gateway-api-key <key> --model <model>\nUsage: archon model list --gateway-endpoint <url> --gateway-api-key <key>\nUsage: archon session start --workdir <dir> --path <file> [--policy <file>] [--audit-db <path>]\nUsage: archon server start [--port <n>] [--host <addr>] [--audit-db <path>] [--policy <file>] [--tls-key <file> --tls-cert <file> --tls-ca <file>]\nUsage: archon login --server <base-url> [--session-file <path>]\nUsage: archon policy validate <file>\nUsage: archon audit events --session <id> [--audit-db <path>]\nUsage: archon audit verify --session <id> [--audit-db <path>]\nUsage: archon audit replay --session <id> [--audit-db <path>]\nUsage: archon compliance report --from <iso> --to <iso> [--audit-db <path>] [--out-dir <dir>]\nUsage: archon extension list";
}

const ASCII_BANNER_LINES: readonly string[] = [
  " █████╗ ██████╗  ██████╗██╗  ██╗ ██████╗ ███╗   ██╗",
  "██╔══██╗██╔══██╗██╔════╝██║  ██║██╔═══██╗████╗  ██║",
  "███████║██████╔╝██║     ███████║██║   ██║██╔██╗ ██║",
  "██╔══██║██╔══██╗██║     ██╔══██║██║   ██║██║╚██╗██║",
  "██║  ██║██║  ██║╚██████╗██║  ██║╚██████╔╝██║ ╚████║",
  "╚═╝  ╚═╝╚═╝  ╚═╝ ╚═════╝╚═╝  ╚═╝ ╚═════╝ ╚═╝  ╚═══╝"
];

/** Real block-letter ASCII-art wordmark, distinct from `renderLaunchIntro`'s plain colorized text — used on the CLI's home screen (bare `archon`). */
export function renderAsciiBanner(options: { color: boolean }): string {
  const cyan = (value: string): string => colorize(value, "[36m", options.color);
  return ASCII_BANNER_LINES.map((line) => cyan(line)).join("\n");
}

/**
 * The screen shown for a bare `archon` invocation (CLI UX pass, post code
 * review): a welcoming home screen rather than an error. Curated to the
 * handful of commands a new user reaches for first; `archon --help` is the
 * full reference (every subcommand and flag).
 */
export function renderWelcomeScreen(options: { color: boolean }): string {
  const green = (value: string): string => colorize(value, "[32m", options.color);
  const dim = (value: string): string => colorize(value, "[2m", options.color);
  const bold = (value: string): string => colorize(value, "[1m", options.color);
  return [
    renderAsciiBanner(options),
    green("ARCHON — governed agent runtime — policy-gated execution, signed audit, enterprise approvals"),
    "",
    bold("Get started:"),
    "  archon setup                                                                   Create your local config dir + starter policy",
    "  archon doctor                                                                  Check that your local environment is ready",
    "  archon chat --gateway-endpoint <url> --gateway-api-key <key> --model <model>   Start an interactive session",
    "  archon model list --gateway-endpoint <url> --gateway-api-key <key>             List models available from your gateway",
    "  archon session start --workdir <dir> --path <file>                            Run a single governed session",
    "  archon extension list                                                          List available first-party extensions",
    "  archon policy validate <file>                                                  Check a policy file before using it",
    "  archon audit verify --session <id>                                             Verify a session's signed audit chain",
    "",
    dim("Run `archon --help` for the full command reference.")
  ].join("\n");
}

export function renderLaunchIntro(options: { color: boolean }): string {
  const cyan = (value: string): string => colorize(value, "\u001B[36m", options.color);
  const green = (value: string): string => colorize(value, "\u001B[32m", options.color);
  const dim = (value: string): string => colorize(value, "\u001B[2m", options.color);
  return [
    `${cyan("ARCHON")} ${green("governed agent runtime")}`,
    dim("Policy-gated execution | signed audit | enterprise approvals"),
    dim("Type /exit to leave chat. Write/integration actions stay approval-gated.")
  ].join("\n");
}

function colorize(value: string, code: string, enabled: boolean): string {
  return enabled ? `${code}${value}\u001B[0m` : value;
}

function shouldUseColor(env: Record<string, string | undefined>): boolean {
  if (env.NO_COLOR) {
    return false;
  }
  return env.FORCE_COLOR !== undefined || (env.TERM !== undefined && env.TERM !== "dumb");
}

function isAutonomousOrCi(env: Record<string, string | undefined>): boolean {
  return env.CI === "true" || env.ARCHON_CI === "true" || env.ARCHON_AUTONOMOUS === "true";
}

/**
 * `archon --version` / `-v` / `version` (W18-5): reads this package's own
 * package.json rather than hard-coding a version string, so the CLI can
 * never report a version that drifts from what was actually published.
 * Resolved relative to this module (works from both `src/index.ts` under
 * the test runner and the bundled `dist/index.js`, which sit one directory
 * below `packages/cli/package.json` either way).
 */
async function runVersion(io: CliIo): Promise<number> {
  const packageJsonPath = join(dirname(fileURLToPath(import.meta.url)), "..", "package.json");
  const pkg = JSON.parse(await readFile(packageJsonPath, "utf8")) as { version: string };
  io.stdout(`archon ${pkg.version}`);
  return 0;
}

/**
 * `archon extension list` (code-review fix): lists the `@archon/sdk`
 * first-party extensions. This makes `@archon/sdk` and its extensions
 * reachable from a real end-user surface, not only from the SDK package's
 * own tests and docs example — a prior review found the whole SDK/extension
 * deliverable was otherwise orphaned from the CLI.
 */
function runExtensionList(io: CliIo): number {
  const extensions = [...FIRST_PARTY_EXTENSIONS]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((entry) => ({ name: entry.name, minAllowedRing: entry.minAllowedRing }));
  io.stdout(JSON.stringify(extensions));
  return 0;
}

/**
 * `archon setup` (CLI UX pass, phase 2): idempotent local onboarding — makes
 * sure `~/.archon` (or `--dir <path>`) exists and seeds it with the `default`
 * policy template the first time only. Never overwrites a policy the user
 * has already hand-edited.
 */
async function runSetup(args: string[], io: CliIo): Promise<number> {
  const values = parseKeyValueArgs(args);
  const dir = resolve(values.get("dir") ?? join(homedir(), ".archon"));
  await mkdir(dir, { recursive: true });
  const policyPath = join(dir, "policy.yaml");
  try {
    await access(policyPath);
    io.stdout(`Policy already exists, left untouched: ${policyPath}`);
  } catch {
    const templates = await loadPolicyTemplates();
    await writeFile(policyPath, templates.default, "utf8");
    io.stdout(`Wrote starter policy: ${policyPath}`);
  }
  io.stdout(`Config directory ready: ${dir}`);
  return 0;
}

type DoctorCheckStatus = "ok" | "warn" | "fail";
interface DoctorCheck {
  status: DoctorCheckStatus;
  message: string;
}

/**
 * `archon doctor` (CLI UX pass, phase 2): quick, read-only diagnostics for a
 * local install — Node version, config-directory writability, and (if a
 * policy is configured) that it parses cleanly. Exits 1 only on a genuine
 * `fail`; a missing-but-not-yet-configured policy or config dir is a `warn`
 * (fixable via `archon setup`), not a failure.
 */
async function runDoctor(args: string[], io: CliIo): Promise<number> {
  const values = parseKeyValueArgs(args);
  const dir = resolve(values.get("dir") ?? join(homedir(), ".archon"));
  const explicitPolicyPath = values.get("policy");
  const policyPath = explicitPolicyPath ? resolve(explicitPolicyPath) : join(dir, "policy.yaml");

  const checks: DoctorCheck[] = [
    checkNodeVersion(),
    await checkConfigDir(dir),
    await checkPolicy(policyPath, explicitPolicyPath !== undefined)
  ];

  for (const check of checks) {
    io.stdout(`[${check.status}] ${check.message}`);
  }
  return checks.some((check) => check.status === "fail") ? 1 : 0;
}

function checkNodeVersion(): DoctorCheck {
  const major = Number(process.version.replace(/^v/u, "").split(".")[0]);
  return major >= 22
    ? { status: "ok", message: `Node.js ${process.version} (>= 22 required)` }
    : { status: "fail", message: `Node.js ${process.version} is below the required minimum (>= 22)` };
}

async function checkConfigDir(dir: string): Promise<DoctorCheck> {
  try {
    await access(dir, fsConstants.W_OK);
    return { status: "ok", message: `Config directory is writable: ${dir}` };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { status: "warn", message: `Config directory not found yet: ${dir} (run \`archon setup\`)` };
    }
    return { status: "fail", message: `Config directory is not writable: ${dir}` };
  }
}

async function checkPolicy(policyPath: string, explicit: boolean): Promise<DoctorCheck> {
  let source: string;
  try {
    source = await readFile(policyPath, "utf8");
  } catch {
    return explicit
      ? { status: "fail", message: `Policy file not found: ${policyPath}` }
      : { status: "warn", message: `No policy configured yet: ${policyPath} (run \`archon setup\`)` };
  }
  const result = validatePolicyYaml(source);
  return result.ok
    ? { status: "ok", message: `Policy is valid: ${policyPath}` }
    : { status: "fail", message: `Policy is invalid: ${policyPath} — ${result.errors.join("; ")}` };
}

/**
 * `archon model list` (CLI UX pass, phase 2): GETs `${gatewayEndpoint}/models`
 * with the same OpenAI/LiteLLM-compatible `Authorization: Bearer` convention
 * `LiteLLMGateway.complete()` uses for `/chat/completions`, so it works
 * against any gateway already configured for `archon chat`.
 */
async function runModelList(args: string[], io: CliIo, dependencies: CliDependencies): Promise<number> {
  const values = parseKeyValueArgs(args);
  const endpoint = values.get("gateway-endpoint");
  const apiKey = values.get("gateway-api-key");
  if (!endpoint || !apiKey) {
    io.stderr("Usage: archon model list --gateway-endpoint <url> --gateway-api-key <key>");
    return 2;
  }
  const fetchImpl = dependencies.fetch ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(`${endpoint}/models`, { headers: { Authorization: `Bearer ${apiKey}` } });
  } catch (error) {
    io.stderr(`Failed to reach gateway: ${error instanceof Error ? error.message : "unknown error"}`);
    return 1;
  }
  if (!response.ok) {
    io.stderr(`Gateway returned ${String(response.status)}: ${await response.text()}`);
    return 1;
  }
  const body = (await response.json()) as { data?: Array<{ id: string }> };
  const models = [...(body.data ?? [])].sort((a, b) => a.id.localeCompare(b.id));
  io.stdout(JSON.stringify(models));
  return 0;
}

async function runComplianceReport(args: string[], io: CliIo): Promise<number> {
  const values = parseKeyValueArgs(args);
  const fromRaw = values.get("from");
  const toRaw = values.get("to");
  if (!fromRaw || !toRaw) {
    io.stderr("Usage: archon compliance report --from <iso> --to <iso> [--audit-db <path>] [--out-dir <dir>] [--generated-at <iso>]");
    return 2;
  }
  const from = new Date(fromRaw);
  const to = new Date(toRaw);
  const generatedAt = values.get("generated-at") ? new Date(values.get("generated-at") as string) : new Date();
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || Number.isNaN(generatedAt.getTime())) {
    io.stderr("--from, --to, and --generated-at must be valid ISO timestamps.");
    return 2;
  }
  const auditDb = resolve(values.get("audit-db") ?? join(homedir(), ".archon", "audit.db"));
  const outDir = resolve(values.get("out-dir") ?? process.cwd());
  const auditStore = await SQLiteAuditStore.create(auditDb);
  const report = await generateComplianceReport({ auditStore, from, to, generatedAt });
  await mkdir(outDir, { recursive: true });
  const baseName = `archon-compliance-${from.toISOString().slice(0, 10)}-${to.toISOString().slice(0, 10)}`;
  const htmlPath = join(outDir, `${baseName}.html`);
  const pdfPath = join(outDir, `${baseName}.pdf`);
  await writeFile(htmlPath, report.html, "utf8");
  await writeFile(pdfPath, report.pdfBytes);
  io.stdout(`compliance-html: ${htmlPath}`);
  io.stdout(`compliance-pdf: ${pdfPath}`);
  return 0;
}

async function runChat(args: string[], io: CliIo, dependencies: CliDependencies): Promise<number> {
  const values = parseKeyValueArgs(args);
  const env = dependencies.env ?? process.env;
  if (isAutonomousOrCi(env)) {
    io.stderr("archon chat is disabled in CI/autonomous mode.");
    return 2;
  }

  const gatewayEndpoint = values.get("gateway-endpoint") ?? env.ARCHON_GATEWAY_ENDPOINT;
  const gatewayApiKey = values.get("gateway-api-key") ?? env.ARCHON_GATEWAY_API_KEY;
  const model = values.get("model") ?? env.ARCHON_MODEL;
  if (!dependencies.chatComplete && (!gatewayEndpoint || !gatewayApiKey || !model)) {
    io.stderr("Usage: archon chat --gateway-endpoint <url> --gateway-api-key <key> --model <model>");
    io.stderr("--gateway-endpoint and --gateway-api-key are required, and --model must identify the production model.");
    return 2;
  }

  io.stdout(renderLaunchIntro({ color: shouldUseColor(env) }));
  const input = dependencies.stdin ?? process.stdin;
  const output = dependencies.stdout ?? process.stdout;
  const readline = createInterface({ input, output, terminal: false });
  const messages: LLMMessage[] = [
    {
      role: "system",
      content:
        "You are Archon CLI chat. Give concise engineering help. Do not claim actions were executed; write, integration, and admin actions remain policy and approval gated."
    }
  ];
  const complete =
    dependencies.chatComplete ??
    (async (history: readonly LLMMessage[]): Promise<string> => {
      const gateway = new ResilientGateway({
        providers: [
          {
            name: "primary",
            gateway: new LiteLLMGateway({ endpoint: gatewayEndpoint as string, apiKey: gatewayApiKey as string, ...(dependencies.fetch ? { fetch: dependencies.fetch } : {}) })
          }
        ]
      });
      let content = "";
      for await (const chunk of gateway.complete(
        { messages: [...history], model: model as string, maxTokens: 2048, temperature: 0.2 },
        { provider: "openai_compatible", traceId: "archon-chat" }
      )) {
        if (chunk.type === "delta") {
          content += chunk.content;
        }
      }
      return content;
    });

  try {
    output.write("archon> ");
    for await (const line of readline) {
      const text = line.trim();
      if (text === "/exit" || text === "/quit") {
        io.stdout("chat: closed");
        return 0;
      }
      if (text.length === 0) {
        output.write("archon> ");
        continue;
      }
      messages.push({ role: "user", content: text });
      const response = await complete(messages);
      messages.push({ role: "assistant", content: response });
      io.stdout(response);
      output.write("archon> ");
    }
    return 0;
  } finally {
    readline.close();
  }
}

async function runWorkflowPlan(args: string[], io: CliIo): Promise<number> {
  const values = parseKeyValueArgs(args);
  const workdir = values.get("workdir");
  const task = values.get("task");
  if (!workdir || !task) {
    io.stderr("Usage: archon /plan --workdir <dir> --task <task> [--discussion <text>] [--audit-db <path>]");
    return 2;
  }
  const audit = await SQLiteAuditStore.create(resolve(values.get("audit-db") ?? join(resolve(workdir), ".archon", "audit.db")));
  const workflow = new WorkflowManager({
    workdir: resolve(workdir),
    sessionId: values.get("session") ?? "workflow-local",
    actorId: values.get("actor") ?? "local-user",
    auditEmitter: { emit: (event) => audit.append(event).then(() => undefined) },
    git: createGitPort(resolve(workdir))
  });
  const plan = await workflow.plan(task, values.get("discussion") ?? "");
  io.stdout(`plan: ${plan.id}`);
  io.stdout(`path: ${plan.path}`);
  io.stdout(`committed: ${plan.committed ? "yes" : "no"}`);
  return 0;
}

async function runWorkflowExecute(args: string[], io: CliIo): Promise<number> {
  const values = parseKeyValueArgs(args);
  const workdir = values.get("workdir");
  const planId = values.get("plan-id");
  const policyPath = values.get("policy");
  if (!workdir || !planId || !policyPath) {
    io.stderr("Usage: archon /execute --workdir <dir> --plan-id <id> --policy <file> [--audit-db <path>]");
    return 2;
  }
  const policy = await loadPolicyFromFile(resolve(policyPath));
  const audit = await SQLiteAuditStore.create(resolve(values.get("audit-db") ?? join(resolve(workdir), ".archon", "audit.db")));
  const workflow = new WorkflowManager({
    workdir: resolve(workdir),
    sessionId: values.get("session") ?? "workflow-local",
    actorId: values.get("actor") ?? "local-user",
    auditEmitter: { emit: (event) => audit.append(event).then(() => undefined) },
    git: createGitPort(resolve(workdir))
  });
  await workflow.execute(planId, { evaluate: (request) => evaluatePolicy(policy, request) });
  io.stdout(`execute: ${planId}`);
  return 0;
}

async function runWorkflowVerify(args: string[], io: CliIo): Promise<number> {
  const values = parseKeyValueArgs(args);
  const workdir = values.get("workdir");
  const planId = values.get("plan-id");
  const checksRaw = values.get("checks");
  const commandsRaw = values.get("commands");
  if (!workdir || !planId || (!checksRaw && !commandsRaw)) {
    io.stderr("Usage: archon /verify --workdir <dir> --plan-id <id> (--checks <name:pass|fail:output,...> | --commands <name=command;...>) [--audit-db <path>]");
    return 2;
  }
  const audit = await SQLiteAuditStore.create(resolve(values.get("audit-db") ?? join(resolve(workdir), ".archon", "audit.db")));
  const policy = values.get("policy") ? await loadPolicyFromFile(resolve(values.get("policy") as string)) : undefined;
  const sessionId = values.get("session") ?? "workflow-local";
  const actorId = values.get("actor") ?? "local-user";
  const workflow = new WorkflowManager({
    workdir: resolve(workdir),
    sessionId,
    actorId,
    auditEmitter: { emit: (event) => audit.append(event).then(() => undefined) },
    git: createGitPort(resolve(workdir))
  });
  const result = await workflow.verify(
    planId,
    parseVerificationChecks(checksRaw, resolve(workdir), commandsRaw, policy, async (decision, commandName) => {
      await audit.append({
        sessionId,
        eventType: "policy_decision",
        actorId,
        payload: { tool: "verification_command", commandName, decision },
        timestamp: new Date()
      });
    })
  );
  io.stdout(`verify: ${result.status}`);
  io.stdout(`path: ${result.path}`);
  if (result.status === "unverified") {
    for (const check of result.checks.filter((entry) => !entry.ok)) {
      io.stderr(`${check.name}: ${check.output}`);
    }
  }
  return result.status === "verified" ? 0 : 1;
}

async function runSessionStart(args: string[], io: CliIo, dependencies: CliDependencies): Promise<number> {
  const options = parseStartOptions(args);
  if (options.message && (!options.gatewayEndpoint || !options.gatewayApiKey)) {
    throw new Error("--gateway-endpoint and --gateway-api-key are required with --message");
  }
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
  const telemetry = new InMemoryTelemetry({ traceId: session.id });
  const auditEmitter = telemetry.wrapAuditEmitter({ emit: (event) => audit.append(event).then(() => undefined) });
  const activeSession = { runtime, auditEmitter, actorId: session.userId, killed: false };
  activeCliSessions.set(session.id, activeSession);
  io.stdout(`session: ${session.id}`);
  await auditEmitter.emit({
    sessionId: session.id,
    eventType: "session_start",
    actorId: session.userId,
    payload: { workdir: options.workdir },
    timestamp: new Date()
  });

  await runtime.activate(session.id);
  io.stdout(`status: active`);
  io.stdout(`phase: execute`);
  const plannedToolCall = await planToolCall(options, session.id, session.userId, auditEmitter, dependencies);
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
    auditEmitter,
    isKilled: () => activeCliSessions.get(session.id)?.killed === true
  });
  activeCliSessions.delete(session.id);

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
  await auditEmitter.emit({
    sessionId: session.id,
    eventType: "session_end",
    actorId: session.userId,
    payload: { status: "completed" },
    timestamp: new Date()
  });
  return 0;
}

async function runServerStart(args: string[], io: CliIo, dependencies: CliDependencies): Promise<number> {
  const values = parseKeyValueArgs(args);
  const tlsKey = values.get("tls-key");
  const tlsCert = values.get("tls-cert");
  const tlsCa = values.get("tls-ca");
  const tlsPartsProvided = [tlsKey, tlsCert, tlsCa].filter((value) => value !== undefined).length;
  if (tlsPartsProvided > 0 && tlsPartsProvided < 3) {
    io.stderr("--tls-key, --tls-cert, and --tls-ca must all be provided together (or all omitted for plaintext).");
    return 2;
  }

  const portRaw = values.get("port") ?? "8443";
  const port = Number(portRaw);
  if (Number.isNaN(port)) {
    io.stderr("--port must be a number");
    return 2;
  }
  const host = values.get("host") ?? "127.0.0.1";
  const env = dependencies.env ?? process.env;
  const databaseUrl = env.DATABASE_URL;
  const auditDb = resolve(values.get("audit-db") ?? join(homedir(), ".archon", "audit.db"));
  const policyPath = values.get("policy");

  const auditSelection = dependencies.createServerAuditStore
    ? await dependencies.createServerAuditStore(databaseUrl, auditDb)
    : await createServerAuditStore(databaseUrl, auditDb);
  const auditStore = auditSelection.store;
  const policyCache = await createPolicyCache(env.REDIS_URL);
  const policy = policyPath ? await loadPolicyFromFile(resolve(policyPath)) : undefined;
  const tls: ServerTlsOptions | undefined =
    tlsKey && tlsCert && tlsCa
      ? {
          key: await readFile(resolve(tlsKey), "utf8"),
          cert: await readFile(resolve(tlsCert), "utf8"),
          ca: await readFile(resolve(tlsCa), "utf8")
        }
      : undefined;

  const notificationSinks = buildNotificationSinks(env);
  const app = buildServer(
    {
      auditStore,
      ...(policy ? { policy } : {}),
      ...(policyCache ? { policyCache } : {}),
      ...(notificationSinks.length > 0 ? { approvalGate: new QueuedApprovalGate(undefined, undefined, notificationSinks) } : {})
    },
    tls ? { tls } : {}
  );
  await app.listen({ port, host });
  const address = app.server.address();
  const boundPort = address && typeof address !== "string" ? address.port : port;

  io.stdout("server: listening");
  io.stdout(`address: ${host}:${String(boundPort)}`);
  io.stdout(`tls: ${tls ? "mtls" : "disabled"}`);
  io.stdout(`audit-store: ${auditSelection.kind}`);

  if (dependencies.onServerReady) {
    await dependencies.onServerReady(app);
    return 0;
  }

  // Production path: keep the process alive (the listening socket already
  // does this) and shut down cleanly on signal so in-flight requests and SSE
  // subscribers are not abruptly dropped.
  const shutdown = (): void => {
    void app.close().then(() => {
      process.exit(0);
    });
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  return 0;
}

export async function createPolicyCache(redisUrl: string | undefined): Promise<RedisPolicyCache | undefined> {
  if (!redisUrl) {
    return undefined;
  }
  const { createClient } = await import("redis");
  const client = createClient({ url: redisUrl });
  await client.connect();
  const adapter: PolicyCacheClient = {
    get: (key) => client.get(key),
    set: (key, value, mode, seconds) => client.set(key, value, { [mode]: seconds })
  };
  return new RedisPolicyCache(adapter);
}

async function createServerAuditStore(databaseUrl: string | undefined, sqlitePath: string): Promise<{ kind: "sqlite" | "postgres"; store: SQLiteAuditStore | PostgresAuditStore }> {
  if (!databaseUrl) {
    return { kind: "sqlite", store: await SQLiteAuditStore.create(sqlitePath) };
  }
  if (databaseUrl.startsWith("pglite:")) {
    throw new Error("pglite://memory is test-only and is not accepted by production server startup.");
  }
  const { Pool } = await import("pg");
  return { kind: "postgres", store: await PostgresAuditStore.create(new Pool({ connectionString: databaseUrl })) };
}

export function buildNotificationSinks(env: Record<string, string | undefined>): Array<(approval: PendingApproval) => void | Promise<void>> {
  const baseUrl = env.ARCHON_PUBLIC_URL;
  const signingSecret = env.ARCHON_WEBHOOK_SIGNING_SECRET;
  if (!baseUrl || !signingSecret) {
    return [];
  }
  const sinks: Array<(approval: PendingApproval) => void | Promise<void>> = [];
  if (env.SLACK_APPROVAL_WEBHOOK_URL) {
    sinks.push(createWebhookNotificationSink({ baseUrl, signingSecret, channel: "slack", webhookUrl: env.SLACK_APPROVAL_WEBHOOK_URL }));
  }
  if (env.TEAMS_APPROVAL_WEBHOOK_URL) {
    sinks.push(createWebhookNotificationSink({ baseUrl, signingSecret, channel: "teams", webhookUrl: env.TEAMS_APPROVAL_WEBHOOK_URL }));
  }
  return sinks;
}

interface LoginResponse {
  authorizationUrl: string;
  state: string;
}

interface SessionResponse {
  accessToken: string;
  refreshToken: string;
  expiresAt: string;
  sub: string;
  role: string;
}

function isLoginResponse(value: unknown): value is LoginResponse {
  return isRecord(value) && typeof value.authorizationUrl === "string" && typeof value.state === "string";
}

function isSessionResponse(value: unknown): value is SessionResponse {
  return (
    isRecord(value) &&
    typeof value.accessToken === "string" &&
    typeof value.refreshToken === "string" &&
    typeof value.expiresAt === "string" &&
    typeof value.sub === "string" &&
    typeof value.role === "string"
  );
}

/**
 * `archon login` (W13-1): drives the OIDC authorization-code redirect
 * against a running Archon server. Rather than standing up a loopback HTTP
 * listener to auto-capture the browser redirect (real, but orthogonal to the
 * SSO/RBAC guarantees this task is about), the default flow asks the user to
 * open the printed URL and paste back the resulting code — a manual-code
 * fallback several enterprise CLIs support alongside the loopback listener.
 * `dependencies.loginCodePrompt` lets callers (and tests) supply the code
 * without a real browser.
 */
async function runLogin(args: string[], io: CliIo, dependencies: CliDependencies): Promise<number> {
  const values = parseKeyValueArgs(args);
  const server = values.get("server");
  if (!server) {
    io.stderr("Usage: archon login --server <base-url> [--session-file <path>]");
    return 2;
  }
  const sessionFile = resolve(values.get("session-file") ?? join(homedir(), ".archon", "session.json"));
  const fetchImpl = dependencies.fetch ?? fetch;

  const loginResponse = await fetchImpl(`${server}/auth/login`);
  if (!loginResponse.ok) {
    io.stderr(`Failed to start SSO login: HTTP ${String(loginResponse.status)}`);
    return 1;
  }
  const login: unknown = await loginResponse.json();
  if (!isLoginResponse(login)) {
    io.stderr("Server returned an unexpected /auth/login response.");
    return 1;
  }

  io.stdout(`Open this URL to sign in: ${login.authorizationUrl}`);
  const code = dependencies.loginCodePrompt
    ? await dependencies.loginCodePrompt()
    : await promptForLoginCode(dependencies.stdin ?? process.stdin, dependencies.stdout ?? process.stdout);

  const callbackResponse = await fetchImpl(
    `${server}/auth/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(login.state)}`
  );
  if (!callbackResponse.ok) {
    io.stderr(`Login failed: HTTP ${String(callbackResponse.status)}`);
    return 1;
  }
  const session: unknown = await callbackResponse.json();
  if (!isSessionResponse(session)) {
    io.stderr("Server returned an unexpected /auth/callback response.");
    return 1;
  }

  await mkdir(dirname(sessionFile), { recursive: true });
  await writeFile(sessionFile, JSON.stringify(session, null, 2), "utf8");

  io.stdout(`Logged in as ${session.sub} (role: ${session.role})`);
  io.stdout(`Session saved to ${sessionFile}`);
  return 0;
}

async function promptForLoginCode(input: NodeJS.ReadableStream, output: NodeJS.WritableStream): Promise<string> {
  const readline = createInterface({ input, output });
  try {
    return (await readline.question("Paste the authorization code: ")).trim();
  } finally {
    readline.close();
  }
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
  audit: AuditEmitter,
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

  await audit.emit({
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
  await audit.emit({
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
  const format = values.get("format") ?? "terminal";
  const audit = new SQLiteAuditStore(resolve(auditDb));
  const events = await audit.query({ sessionId });
  if (format === "json") {
    io.stdout(JSON.stringify(renderReplayJson(events), null, 2));
    return 0;
  }
  if (format === "html") {
    io.stdout(renderReplayDocument(events));
    return 0;
  }
  if (format !== "terminal") {
    io.stderr("--format must be terminal, json, or html");
    return 2;
  }
  for (const line of renderReplay(events)) {
    io.stdout(line);
  }
  return 0;
}

async function runPolicyEval(args: string[], io: CliIo): Promise<number> {
  const values = parseKeyValueArgs(args);
  const policyPath = values.get("policy");
  const requestRaw = values.get("request");
  if (!policyPath || !requestRaw) {
    io.stderr("Usage: archon policy eval --policy <file> --request <json>");
    return 2;
  }
  const parsed = JSON.parse(requestRaw) as unknown;
  if (!isPolicyEvalRequest(parsed)) {
    throw new Error("--request must contain toolName, category, ring, params, and workdir.");
  }
  const policy = await loadPolicyFromFile(resolve(policyPath));
  const decision =
    policy.engine === "opa-wasm" ? await evaluatePolicyAsync(policy, parsed, { timeoutMs: 100 }) : evaluatePolicy(policy, parsed);
  io.stdout(JSON.stringify(decision, null, 2));
  return 0;
}

async function runSessionKill(args: string[], io: CliIo): Promise<number> {
  const values = parseKeyValueArgs(args);
  const sessionId = values.get("session");
  if (!sessionId) {
    io.stderr("Usage: archon session kill --session <id> [--audit-db <path>] [--actor <id>]");
    return 2;
  }
  const actorId = values.get("actor") ?? "local-user";
  const active = activeCliSessions.get(sessionId);
  if (active) {
    active.killed = true;
    const killed = await active.runtime.kill(sessionId, {
      actorId,
      reason: "manual kill switch",
      compensate: () => Promise.resolve([{ action: "saga_compensation", status: "completed", detail: "CLI kill switch" }])
    });
    await active.auditEmitter.emit({
      sessionId,
      eventType: "kill_switch_triggered",
      actorId,
      payload: { reason: "manual kill switch", compensation: killed.metadata.compensation },
      timestamp: new Date()
    });
    io.stdout(`killed: ${sessionId}`);
    io.stdout("compensation: completed");
    return 0;
  }
  const auditDb = values.get("audit-db") ?? join(homedir(), ".archon", "audit.db");
  const audit = await SQLiteAuditStore.create(resolve(auditDb));
  const compensation = [{ action: "saga_compensation", status: "completed", detail: "No local runtime compensation hook registered." }];
  await audit.append({
    sessionId,
    eventType: "kill_switch_triggered",
    actorId,
    payload: { reason: "manual kill switch", compensation },
    timestamp: new Date()
  });
  await audit.append({
    sessionId,
    eventType: "session_end",
    actorId,
    payload: { status: "terminated", terminationReason: "kill_switch", compensation },
    timestamp: new Date()
  });
  io.stdout(`killed: ${sessionId}`);
  io.stdout("compensation: completed");
  return 0;
}

async function runSkillSign(args: string[], io: CliIo): Promise<number> {
  const values = parseKeyValueArgs(args);
  const path = values.get("path");
  const out = values.get("out");
  const signer = values.get("signer");
  const publicKeyOut = values.get("public-key-out");
  if (!path || !out || !signer || !publicKeyOut) {
    io.stderr("Usage: archon skill sign --path <file> --out <file> --public-key-out <file> --signer <id>");
    return 2;
  }
  const key = generateSkillSigningKey(signer);
  const signed = signSkillContent(await readFile(resolve(path), "utf8"), key, {
    originSessionId: "cli",
    userId: signer,
    createdAt: new Date().toISOString()
  });
  await writeFile(resolve(out), signed, "utf8");
  await writeFile(resolve(publicKeyOut), JSON.stringify(key.publicKey, null, 2), "utf8");
  io.stdout(`signed: ${resolve(out)}`);
  io.stdout(`signer: ${signer}`);
  return 0;
}

async function runSkillApprove(args: string[], io: CliIo): Promise<number> {
  const values = parseKeyValueArgs(args);
  const skillId = values.get("skill-id");
  if (!skillId) {
    io.stderr("Usage: archon skill approve --skill-id <id> --role <role> [--audit-db <path>]");
    return 2;
  }
  const audit = await skillAudit(values);
  const store = await skillStore(values);
  await approveSkill(skillId, {
    actorRole: values.get("role") ?? "developer",
    actorId: values.get("actor") ?? "local-user",
    approvals: new Set<string>(),
    audit
  });
  await store.approve(skillId, values.get("actor") ?? "local-user");
  io.stdout(`approved: ${skillId}`);
  return 0;
}

async function runSkillRevoke(args: string[], io: CliIo): Promise<number> {
  const values = parseKeyValueArgs(args);
  const skillId = values.get("skill-id");
  if (!skillId) {
    io.stderr("Usage: archon skill revoke --skill-id <id> --role <role> [--audit-db <path>]");
    return 2;
  }
  const audit = await skillAudit(values);
  const store = await skillStore(values);
  await revokeSkill(skillId, {
    actorRole: values.get("role") ?? "developer",
    actorId: values.get("actor") ?? "local-user",
    revocations: new Set<string>(),
    audit
  });
  await store.revoke(skillId, values.get("actor") ?? "local-user");
  io.stdout(`revoked: ${skillId}`);
  return 0;
}

async function skillAudit(values: Map<string, string>): Promise<{ emit(event: Parameters<SQLiteAuditStore["append"]>[0]): Promise<void> }> {
  const auditDb = values.get("audit-db") ?? join(homedir(), ".archon", "audit.db");
  const audit = await SQLiteAuditStore.create(resolve(auditDb));
  return { emit: (event) => audit.append(event).then(() => undefined) };
}

async function skillStore(values: Map<string, string>): Promise<JsonSkillGovernanceStore> {
  const auditDb = resolve(values.get("audit-db") ?? join(homedir(), ".archon", "audit.db"));
  return await JsonSkillGovernanceStore.open(values.get("state") ? resolve(values.get("state") as string) : join(dirname(auditDb), "skills.json"));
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

function createGitPort(workdir: string): GitPort {
  return {
    isRepository: async () => {
      try {
        await execFileAsync("git", ["-C", workdir, "rev-parse", "--is-inside-work-tree"]);
        return true;
      } catch {
        return false;
      }
    },
    commit: async (paths, message) => {
      await execFileAsync("git", ["-C", workdir, "add", ...paths]);
      const { stdout } = await execFileAsync("git", ["-C", workdir, "commit", "-m", message]);
      return stdout.trim().split("\n").at(-1) ?? message;
    }
  };
}

function parseVerificationChecks(
  raw: string | undefined,
  workdir = process.cwd(),
  commandsRaw?: string,
  policy?: PolicyBundle,
  auditPolicyDecision?: (decision: ReturnType<typeof evaluatePolicy>, commandName: string) => Promise<void>
): VerificationCheck[] {
  if (commandsRaw) {
    return commandsRaw.split(";").map((entry) => {
      const separator = entry.indexOf("=");
      if (separator <= 0) {
        throw new Error("--commands entries must be name=command");
      }
      const name = entry.slice(0, separator).trim();
      const command = entry.slice(separator + 1).trim();
      return {
        name,
        run: async () => {
          const decision = policy
            ? evaluatePolicy(policy, {
                toolName: "verification_command",
                category: "exec",
                ring: 2,
                params: { name, command },
                workdir
              })
            : {
                id: "pd_verify_command_default_deny",
                decision: "deny" as const,
                matchedRuleId: undefined,
                reason: "No policy supplied for verification command; default deny.",
                severity: "high" as const,
                latencyMicros: 0
              };
          await auditPolicyDecision?.(decision, name);
          if (decision.decision !== "allow") {
            return { ok: false, output: `POLICY_DENIED: ${decision.reason}` };
          }
          try {
            const { stdout, stderr } = await execFileAsync("sh", ["-c", command], { cwd: workdir });
            return { ok: true, output: `${stdout}${stderr}`.trim() };
          } catch (error) {
            const commandError = error as { stdout?: string; stderr?: string; message?: string };
            return {
              ok: false,
              output: `${commandError.stdout ?? ""}${commandError.stderr ?? ""}${commandError.message ?? ""}`.trim()
            };
          }
        }
      };
    });
  }
  if (!raw) {
    throw new Error("--checks or --commands is required");
  }
  return raw.split(",").map((entry) => {
    const [name, status, ...outputParts] = entry.split(":");
    if (!name || (status !== "pass" && status !== "fail")) {
      throw new Error("--checks entries must be name:pass|fail:output");
    }
    const output = outputParts.join(":");
    return {
      name,
      run: () => Promise.resolve({ ok: status === "pass", output })
    };
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPolicyEvalRequest(value: unknown): value is Parameters<typeof evaluatePolicy>[1] {
  return (
    isRecord(value) &&
    typeof value.toolName === "string" &&
    typeof value.category === "string" &&
    typeof value.ring === "number" &&
    isRecord(value.params) &&
    typeof value.workdir === "string"
  );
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
