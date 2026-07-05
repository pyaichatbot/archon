import type { ApprovableTool } from "./index.js";
import { createIntegrationTool, type CreateIntegrationToolOptions, type IntegrationAdapter } from "./integrations.js";

export interface JiraIntegrationOptions extends CreateIntegrationToolOptions {
  /** Jira Cloud or Data Center base URL, e.g. https://acme.atlassian.net. No sane default exists. */
  baseUrl: string;
}

export interface JiraCreateTicketParams {
  project: string;
  issueType: string;
  summary: string;
  description: string;
  priority?: string;
}

export interface JiraTransitionTicketParams {
  key: string;
  transition: string;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isJiraCreateTicketParams(value: unknown): value is JiraCreateTicketParams {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    isNonEmptyString(candidate.project) &&
    isNonEmptyString(candidate.issueType) &&
    isNonEmptyString(candidate.summary) &&
    typeof candidate.description === "string"
  );
}

function isJiraTransitionTicketParams(value: unknown): value is JiraTransitionTicketParams {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return isNonEmptyString(candidate.key) && isNonEmptyString(candidate.transition);
}

/** Jira integration (W14-1b): ticket creation and transitions, ring 2, scoped API token via the credential broker. */
export function createJiraCreateTicketTool(options: JiraIntegrationOptions): ApprovableTool {
  const adapter: IntegrationAdapter<JiraCreateTicketParams> = {
    toolName: "jira_create_ticket",
    namespace: "jira",
    description: "Creates a Jira ticket.",
    isParams: isJiraCreateTicketParams,
    invalidParamsMessage: "jira_create_ticket requires project, issueType, summary, and description.",
    extractContentForDlp: (params) => `${params.summary}\n${params.description}`,
    describeAction: (params) => `Create ${params.issueType} in ${params.project}: "${params.summary}"`,
    buildRequest: (params, token) => ({
      method: "POST",
      url: `${options.baseUrl}/rest/api/3/issue`,
      headers: { Authorization: `Bearer ${token}` },
      body: {
        fields: {
          project: { key: params.project },
          issuetype: { name: params.issueType },
          summary: params.summary,
          description: params.description,
          ...(params.priority === undefined ? {} : { priority: { name: params.priority } })
        }
      }
    })
  };
  return createIntegrationTool(adapter, options);
}

export function createJiraTransitionTicketTool(options: JiraIntegrationOptions): ApprovableTool {
  const adapter: IntegrationAdapter<JiraTransitionTicketParams> = {
    toolName: "jira_transition_ticket",
    namespace: "jira",
    description: "Transitions a Jira ticket to a new workflow state.",
    isParams: isJiraTransitionTicketParams,
    invalidParamsMessage: "jira_transition_ticket requires key and transition.",
    extractContentForDlp: () => "",
    describeAction: (params) => `Transition ${params.key} (transition id ${params.transition})`,
    buildRequest: (params, token) => ({
      method: "POST",
      url: `${options.baseUrl}/rest/api/3/issue/${params.key}/transitions`,
      headers: { Authorization: `Bearer ${token}` },
      body: { transition: { id: params.transition } }
    })
  };
  return createIntegrationTool(adapter, options);
}

export function createJiraTools(options: JiraIntegrationOptions): ApprovableTool[] {
  return [createJiraCreateTicketTool(options), createJiraTransitionTicketTool(options)];
}
