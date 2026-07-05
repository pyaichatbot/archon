import { createHash } from "node:crypto";
import type { ExecutionContext, ToolResult } from "@archon/core";
import type { ScopedCredentialBroker } from "@archon/secrets";
import { dlpPolicyDecision, type DlpGateOptions } from "./dlp.js";
import type { ApprovableTool, ApprovalPreparation } from "./index.js";

export interface IntegrationHttpRequest {
  method: string;
  url: string;
  headers?: Record<string, string>;
  body?: unknown;
}

export interface IntegrationHttpResponse {
  status: number;
  body: unknown;
}

export interface IntegrationHttpClient {
  request(input: IntegrationHttpRequest): Promise<IntegrationHttpResponse>;
}

/** Production HTTP client: a thin `fetch` wrapper, injectable in every adapter/tool for tests. */
export const fetchIntegrationHttpClient: IntegrationHttpClient = {
  async request(input: IntegrationHttpRequest): Promise<IntegrationHttpResponse> {
    const response = await fetch(input.url, {
      method: input.method,
      headers: { "content-type": "application/json", ...input.headers },
      ...(input.body === undefined ? {} : { body: JSON.stringify(input.body) })
    });
    const text = await response.text();
    let body: unknown = text;
    try {
      body = text.length > 0 ? JSON.parse(text) : {};
    } catch {
      body = text;
    }
    return { status: response.status, body };
  }
};

/**
 * Everything an integration (GitHub, Jira, Slack, Teams, GitLab, generic
 * chat — W14-1a..f) needs to plug into the shared approval/DLP/credential
 * pipeline in `createIntegrationTool`, without re-implementing it six times.
 */
export interface IntegrationAdapter<P> {
  toolName: string;
  /** Credential namespace passed to `ScopedCredentialBroker.mint` (W14-4). */
  namespace: string;
  description: string;
  isParams(value: unknown): value is P;
  invalidParamsMessage: string;
  /** The human-facing text that gets DLP-scanned before send (W14-5). */
  extractContentForDlp(params: P): string;
  describeAction(params: P): string;
  buildRequest(params: P, token: string): IntegrationHttpRequest;
  isSuccessStatus?(status: number): boolean;
}

export interface CreateIntegrationToolOptions {
  credentialBroker: ScopedCredentialBroker;
  httpClient?: IntegrationHttpClient;
  dlpMode?: DlpGateOptions["mode"];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function invalidParams(message: string): ToolResult {
  return { content: "", error: { code: "INVALID_PARAMS", message } };
}

function toolError(code: string, message: string): ToolResult {
  return { content: "", error: { code, message } };
}

function defaultIsSuccessStatus(status: number): boolean {
  return status >= 200 && status < 300;
}

function actionId(toolName: string, sessionId: string, diff: string): string {
  return `${toolName}_${createHash("sha256").update(`${sessionId}\n${diff}`).digest("hex").slice(0, 16)}`;
}

/**
 * Wraps an `IntegrationAdapter` into a fully governed `ApprovableTool`:
 * ring-2 + integration category, DLP-scanned at both prepare and apply time
 * (a retried/replayed apply call re-validates rather than trusting the
 * earlier prepare), and using a session-scoped minted credential rather than
 * a long-lived personal token (W14-4). Every integration tool in this file
 * goes through this single choke point, so "governed identically to native
 * tools" (PRD P1-7) holds by construction rather than by convention.
 */
export function createIntegrationTool<P>(adapter: IntegrationAdapter<P>, options: CreateIntegrationToolOptions): ApprovableTool {
  function validate(params: unknown): { ok: true; value: P } | { ok: false; result: ToolResult } {
    if (!adapter.isParams(params)) {
      return { ok: false, result: invalidParams(adapter.invalidParamsMessage) };
    }
    const dlpDecision = dlpPolicyDecision(
      adapter.extractContentForDlp(params),
      options.dlpMode === undefined ? {} : { mode: options.dlpMode }
    );
    if (dlpDecision) {
      return { ok: false, result: toolError("DLP_BLOCKED", dlpDecision.reason) };
    }
    return { ok: true, value: params };
  }

  return {
    name: adapter.toolName,
    description: adapter.description,
    category: "integration",
    defaultRing: 2,
    prepareApproval(params: unknown, context: ExecutionContext): Promise<ApprovalPreparation | ToolResult> {
      const validated = validate(params);
      if (!validated.ok) {
        return Promise.resolve(validated.result);
      }
      const description = adapter.describeAction(validated.value);
      const diff = `${adapter.toolName}\n${description}\n\n${JSON.stringify(validated.value, null, 2)}\n`;
      return Promise.resolve({
        actionId: actionId(adapter.toolName, context.sessionId, diff),
        description,
        diff,
        diffHash: createHash("sha256").update(diff, "utf8").digest("hex"),
        applyParams: validated.value as Record<string, unknown>
      });
    },
    async execute(params: unknown, context: ExecutionContext): Promise<ToolResult> {
      const start = performance.now();
      const validated = validate(params);
      if (!validated.ok) {
        return validated.result;
      }

      let token: string;
      try {
        const minted = await options.credentialBroker.mint(adapter.namespace, { sessionId: context.sessionId });
        const env: Record<string, string> = {};
        await options.credentialBroker.injectInto(minted.handle, { sessionId: context.sessionId }, env);
        const value = env[minted.envVar];
        if (!value) {
          return toolError("CREDENTIAL_MINT_FAILED", "Credential broker did not return a usable token.");
        }
        token = value;
      } catch (error) {
        return toolError("CREDENTIAL_MINT_FAILED", error instanceof Error ? error.message : "Failed to mint an integration credential.");
      }

      const httpClient = options.httpClient ?? fetchIntegrationHttpClient;
      const request = adapter.buildRequest(validated.value, token);
      const response = await httpClient.request(request);
      const isSuccess = (adapter.isSuccessStatus ?? defaultIsSuccessStatus)(response.status);
      if (!isSuccess) {
        return toolError(
          "INTEGRATION_REQUEST_FAILED",
          `${adapter.toolName} request failed with HTTP ${String(response.status)}: ${summarizeBody(response.body)}`
        );
      }
      return {
        content: isToolResultContent(response.body) ? response.body : String(response.body),
        metadata: { duration: performance.now() - start }
      };
    }
  };
}

function isToolResultContent(value: unknown): value is Record<string, unknown> {
  return isRecord(value);
}

function summarizeBody(body: unknown): string {
  if (typeof body === "string") {
    return body.slice(0, 200);
  }
  try {
    return JSON.stringify(body).slice(0, 200);
  } catch {
    return "<unserializable response body>";
  }
}
