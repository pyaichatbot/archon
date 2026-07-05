import type { ApprovableTool } from "./index.js";
import { createIntegrationTool, type CreateIntegrationToolOptions, type IntegrationAdapter } from "./integrations.js";

export interface GitLabIntegrationOptions extends CreateIntegrationToolOptions {
  /** Self-hosted CE/EE instance URL, or https://gitlab.com for SaaS. Required — no safe default across tenants. */
  baseUrl: string;
}

export interface GitLabCreateMrParams {
  project: string;
  title: string;
  description: string;
  sourceBranch: string;
  targetBranch: string;
}

export interface GitLabCreateIssueParams {
  project: string;
  title: string;
  description: string;
  labels?: string[];
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isGitLabCreateMrParams(value: unknown): value is GitLabCreateMrParams {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    isNonEmptyString(candidate.project) &&
    isNonEmptyString(candidate.title) &&
    typeof candidate.description === "string" &&
    isNonEmptyString(candidate.sourceBranch) &&
    isNonEmptyString(candidate.targetBranch)
  );
}

function isGitLabCreateIssueParams(value: unknown): value is GitLabCreateIssueParams {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return isNonEmptyString(candidate.project) && isNonEmptyString(candidate.title) && typeof candidate.description === "string";
}

function projectsUrl(baseUrl: string, project: string, resource: string): string {
  return `${baseUrl}/api/v4/projects/${encodeURIComponent(project)}/${resource}`;
}

/**
 * GitLab integration (W14-1e): MR/issue creation against CE/EE (self-hosted) or SaaS instances.
 * Ring 2, approval-gated identically to GitHub. Uses GitLab's `PRIVATE-TOKEN` header convention
 * rather than `Authorization: Bearer`, since the scoped credential broker mints an opaque token
 * value regardless of the provider's specific auth header format.
 */
export function createGitLabCreateMrTool(options: GitLabIntegrationOptions): ApprovableTool {
  const adapter: IntegrationAdapter<GitLabCreateMrParams> = {
    toolName: "gitlab_create_mr",
    namespace: "gitlab",
    description: "Creates a GitLab merge request.",
    isParams: isGitLabCreateMrParams,
    invalidParamsMessage: "gitlab_create_mr requires project, title, description, sourceBranch, and targetBranch.",
    extractContentForDlp: (params) => `${params.title}\n${params.description}`,
    describeAction: (params) => `Create MR in ${params.project}: "${params.title}" (${params.sourceBranch} -> ${params.targetBranch})`,
    buildRequest: (params, token) => ({
      method: "POST",
      url: projectsUrl(options.baseUrl, params.project, "merge_requests"),
      headers: { "PRIVATE-TOKEN": token },
      body: {
        title: params.title,
        description: params.description,
        source_branch: params.sourceBranch,
        target_branch: params.targetBranch
      }
    })
  };
  return createIntegrationTool(adapter, options);
}

export function createGitLabCreateIssueTool(options: GitLabIntegrationOptions): ApprovableTool {
  const adapter: IntegrationAdapter<GitLabCreateIssueParams> = {
    toolName: "gitlab_create_issue",
    namespace: "gitlab",
    description: "Creates a GitLab issue.",
    isParams: isGitLabCreateIssueParams,
    invalidParamsMessage: "gitlab_create_issue requires project, title, and description.",
    extractContentForDlp: (params) => `${params.title}\n${params.description}`,
    describeAction: (params) => `Create issue in ${params.project}: "${params.title}"`,
    buildRequest: (params, token) => ({
      method: "POST",
      url: projectsUrl(options.baseUrl, params.project, "issues"),
      headers: { "PRIVATE-TOKEN": token },
      body: { title: params.title, description: params.description, labels: params.labels }
    })
  };
  return createIntegrationTool(adapter, options);
}

export function createGitLabTools(options: GitLabIntegrationOptions): ApprovableTool[] {
  return [createGitLabCreateMrTool(options), createGitLabCreateIssueTool(options)];
}
