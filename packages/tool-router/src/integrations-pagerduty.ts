import type { ApprovableTool } from "./index.js";
import { createIntegrationTool, type CreateIntegrationToolOptions, type IntegrationAdapter } from "./integrations.js";

export interface PagerDutyIntegrationOptions extends CreateIntegrationToolOptions {
  /** Address PagerDuty's `From` header requires to identify the requesting user. */
  fromEmail: string;
}

export interface PagerDutyTriggerIncidentParams {
  title: string;
  serviceId: string;
  details: string;
  urgency?: "high" | "low";
}

export interface PagerDutyResolveIncidentParams {
  incidentId: string;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isPagerDutyTriggerIncidentParams(value: unknown): value is PagerDutyTriggerIncidentParams {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    isNonEmptyString(candidate.title) &&
    isNonEmptyString(candidate.serviceId) &&
    typeof candidate.details === "string" &&
    (candidate.urgency === undefined || candidate.urgency === "high" || candidate.urgency === "low")
  );
}

function isPagerDutyResolveIncidentParams(value: unknown): value is PagerDutyResolveIncidentParams {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  return isNonEmptyString((value as Record<string, unknown>).incidentId);
}

/** PagerDuty integration (W19-4): incident trigger/resolve, ring 2, scoped API token via the credential broker. */
export function createPagerDutyTriggerIncidentTool(options: PagerDutyIntegrationOptions): ApprovableTool {
  const adapter: IntegrationAdapter<PagerDutyTriggerIncidentParams> = {
    toolName: "pagerduty_trigger_incident",
    namespace: "pagerduty",
    description: "Triggers a PagerDuty incident on a service.",
    isParams: isPagerDutyTriggerIncidentParams,
    invalidParamsMessage: "pagerduty_trigger_incident requires title, serviceId, and details.",
    extractContentForDlp: (params) => `${params.title}\n${params.details}`,
    describeAction: (params) => `Trigger ${params.urgency ?? "high"}-urgency incident on service ${params.serviceId}: "${params.title}"`,
    buildRequest: (params, token) => ({
      method: "POST",
      url: "https://api.pagerduty.com/incidents",
      headers: { Authorization: `Token token=${token}`, From: options.fromEmail },
      body: {
        incident: {
          type: "incident",
          title: params.title,
          service: { id: params.serviceId, type: "service_reference" },
          urgency: params.urgency ?? "high",
          body: { type: "incident_body", details: params.details }
        }
      }
    })
  };
  return createIntegrationTool(adapter, options);
}

export function createPagerDutyResolveIncidentTool(options: PagerDutyIntegrationOptions): ApprovableTool {
  const adapter: IntegrationAdapter<PagerDutyResolveIncidentParams> = {
    toolName: "pagerduty_resolve_incident",
    namespace: "pagerduty",
    description: "Resolves an open PagerDuty incident.",
    isParams: isPagerDutyResolveIncidentParams,
    invalidParamsMessage: "pagerduty_resolve_incident requires incidentId.",
    extractContentForDlp: () => "",
    describeAction: (params) => `Resolve incident ${params.incidentId}`,
    buildRequest: (params, token) => ({
      method: "PUT",
      url: `https://api.pagerduty.com/incidents/${params.incidentId}`,
      headers: { Authorization: `Token token=${token}`, From: options.fromEmail },
      body: { incident: { type: "incident_reference", status: "resolved" } }
    })
  };
  return createIntegrationTool(adapter, options);
}

export function createPagerDutyTools(options: PagerDutyIntegrationOptions): ApprovableTool[] {
  return [createPagerDutyTriggerIncidentTool(options), createPagerDutyResolveIncidentTool(options)];
}
