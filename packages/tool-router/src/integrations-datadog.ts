import type { ApprovableTool } from "./index.js";
import { createIntegrationTool, type CreateIntegrationToolOptions, type IntegrationAdapter } from "./integrations.js";

export type DatadogIntegrationOptions = CreateIntegrationToolOptions;

export interface DatadogCreateMonitorParams {
  name: string;
  type: string;
  query: string;
  message: string;
}

export interface DatadogPostEventParams {
  title: string;
  text: string;
  alertType?: "error" | "warning" | "info" | "success";
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isDatadogCreateMonitorParams(value: unknown): value is DatadogCreateMonitorParams {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    isNonEmptyString(candidate.name) &&
    isNonEmptyString(candidate.type) &&
    isNonEmptyString(candidate.query) &&
    typeof candidate.message === "string"
  );
}

function isDatadogPostEventParams(value: unknown): value is DatadogPostEventParams {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    isNonEmptyString(candidate.title) &&
    typeof candidate.text === "string" &&
    (candidate.alertType === undefined ||
      candidate.alertType === "error" ||
      candidate.alertType === "warning" ||
      candidate.alertType === "info" ||
      candidate.alertType === "success")
  );
}

/** Datadog integration (W19-4): monitor creation and event posting, ring 2, scoped API key via the credential broker. */
export function createDatadogCreateMonitorTool(options: DatadogIntegrationOptions): ApprovableTool {
  const adapter: IntegrationAdapter<DatadogCreateMonitorParams> = {
    toolName: "datadog_create_monitor",
    namespace: "datadog",
    description: "Creates a Datadog monitor.",
    isParams: isDatadogCreateMonitorParams,
    invalidParamsMessage: "datadog_create_monitor requires name, type, query, and message.",
    extractContentForDlp: (params) => `${params.name}\n${params.message}`,
    describeAction: (params) => `Create ${params.type} monitor "${params.name}"`,
    buildRequest: (params, token) => ({
      method: "POST",
      url: "https://api.datadoghq.com/api/v1/monitor",
      headers: { "DD-API-KEY": token },
      body: { name: params.name, type: params.type, query: params.query, message: params.message }
    })
  };
  return createIntegrationTool(adapter, options);
}

export function createDatadogPostEventTool(options: DatadogIntegrationOptions): ApprovableTool {
  const adapter: IntegrationAdapter<DatadogPostEventParams> = {
    toolName: "datadog_post_event",
    namespace: "datadog",
    description: "Posts an event to the Datadog event stream.",
    isParams: isDatadogPostEventParams,
    invalidParamsMessage: "datadog_post_event requires title and text.",
    extractContentForDlp: (params) => `${params.title}\n${params.text}`,
    describeAction: (params) => `Post event "${params.title}"`,
    buildRequest: (params, token) => ({
      method: "POST",
      url: "https://api.datadoghq.com/api/v1/events",
      headers: { "DD-API-KEY": token },
      body: { title: params.title, text: params.text, alert_type: params.alertType ?? "info" }
    })
  };
  return createIntegrationTool(adapter, options);
}

export function createDatadogTools(options: DatadogIntegrationOptions): ApprovableTool[] {
  return [createDatadogCreateMonitorTool(options), createDatadogPostEventTool(options)];
}
