import type { ApprovableTool } from "./index.js";
import { createIntegrationTool, type CreateIntegrationToolOptions, type IntegrationAdapter } from "./integrations.js";

export interface ConfluenceIntegrationOptions extends CreateIntegrationToolOptions {
  /** Confluence Cloud or Data Center base URL, e.g. https://acme.atlassian.net. No sane default exists. */
  baseUrl: string;
}

export interface ConfluenceCreatePageParams {
  spaceKey: string;
  title: string;
  content: string;
}

export interface ConfluenceAddCommentParams {
  pageId: string;
  comment: string;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isConfluenceCreatePageParams(value: unknown): value is ConfluenceCreatePageParams {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return isNonEmptyString(candidate.spaceKey) && isNonEmptyString(candidate.title) && typeof candidate.content === "string";
}

function isConfluenceAddCommentParams(value: unknown): value is ConfluenceAddCommentParams {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return isNonEmptyString(candidate.pageId) && typeof candidate.comment === "string";
}

/** Confluence integration (W19-4): page creation and comments, ring 2, scoped API token via the credential broker. */
export function createConfluenceCreatePageTool(options: ConfluenceIntegrationOptions): ApprovableTool {
  const adapter: IntegrationAdapter<ConfluenceCreatePageParams> = {
    toolName: "confluence_create_page",
    namespace: "confluence",
    description: "Creates a Confluence page.",
    isParams: isConfluenceCreatePageParams,
    invalidParamsMessage: "confluence_create_page requires spaceKey, title, and content.",
    extractContentForDlp: (params) => `${params.title}\n${params.content}`,
    describeAction: (params) => `Create page "${params.title}" in space ${params.spaceKey}`,
    buildRequest: (params, token) => ({
      method: "POST",
      url: `${options.baseUrl}/wiki/rest/api/content`,
      headers: { Authorization: `Bearer ${token}` },
      body: {
        type: "page",
        title: params.title,
        space: { key: params.spaceKey },
        body: { storage: { value: params.content, representation: "storage" } }
      }
    })
  };
  return createIntegrationTool(adapter, options);
}

export function createConfluenceAddCommentTool(options: ConfluenceIntegrationOptions): ApprovableTool {
  const adapter: IntegrationAdapter<ConfluenceAddCommentParams> = {
    toolName: "confluence_add_comment",
    namespace: "confluence",
    description: "Adds a comment to a Confluence page.",
    isParams: isConfluenceAddCommentParams,
    invalidParamsMessage: "confluence_add_comment requires pageId and comment.",
    extractContentForDlp: (params) => params.comment,
    describeAction: (params) => `Comment on page ${params.pageId}`,
    buildRequest: (params, token) => ({
      method: "POST",
      url: `${options.baseUrl}/wiki/rest/api/content`,
      headers: { Authorization: `Bearer ${token}` },
      body: {
        type: "comment",
        container: { id: params.pageId, type: "page" },
        body: { storage: { value: params.comment, representation: "storage" } }
      }
    })
  };
  return createIntegrationTool(adapter, options);
}

export function createConfluenceTools(options: ConfluenceIntegrationOptions): ApprovableTool[] {
  return [createConfluenceCreatePageTool(options), createConfluenceAddCommentTool(options)];
}
