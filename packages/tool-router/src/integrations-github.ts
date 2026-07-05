import type { ApprovableTool } from "./index.js";
import { createIntegrationTool, type CreateIntegrationToolOptions, type IntegrationAdapter } from "./integrations.js";

const DEFAULT_API_BASE_URL = "https://api.github.com";

export interface GitHubIntegrationOptions extends CreateIntegrationToolOptions {
  /** Override for GitHub Enterprise Server instances. Defaults to github.com's REST API. */
  apiBaseUrl?: string;
}

export interface GitHubCreatePrParams {
  repo: string;
  title: string;
  body: string;
  headBranch: string;
  baseBranch: string;
}

export interface GitHubCreateIssueParams {
  repo: string;
  title: string;
  body: string;
  labels?: string[];
  assignee?: string;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isGitHubCreatePrParams(value: unknown): value is GitHubCreatePrParams {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    isNonEmptyString(candidate.repo) &&
    isNonEmptyString(candidate.title) &&
    typeof candidate.body === "string" &&
    isNonEmptyString(candidate.headBranch) &&
    isNonEmptyString(candidate.baseBranch)
  );
}

function isGitHubCreateIssueParams(value: unknown): value is GitHubCreateIssueParams {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return isNonEmptyString(candidate.repo) && isNonEmptyString(candidate.title) && typeof candidate.body === "string";
}

/** GitHub integration (W14-1a): PR/issue creation, ring 2, scoped OAuth token via the credential broker. */
export function createGitHubCreatePrTool(options: GitHubIntegrationOptions): ApprovableTool {
  const baseUrl = options.apiBaseUrl ?? DEFAULT_API_BASE_URL;
  const adapter: IntegrationAdapter<GitHubCreatePrParams> = {
    toolName: "github_create_pr",
    namespace: "github",
    description: "Creates a GitHub pull request.",
    isParams: isGitHubCreatePrParams,
    invalidParamsMessage: "github_create_pr requires repo, title, body, headBranch, and baseBranch.",
    extractContentForDlp: (params) => `${params.title}\n${params.body}`,
    describeAction: (params) => `Create PR in ${params.repo}: "${params.title}" (${params.headBranch} -> ${params.baseBranch})`,
    buildRequest: (params, token) => ({
      method: "POST",
      url: `${baseUrl}/repos/${params.repo}/pulls`,
      headers: { Authorization: `Bearer ${token}` },
      body: { title: params.title, body: params.body, head: params.headBranch, base: params.baseBranch }
    })
  };
  return createIntegrationTool(adapter, options);
}

export function createGitHubCreateIssueTool(options: GitHubIntegrationOptions): ApprovableTool {
  const baseUrl = options.apiBaseUrl ?? DEFAULT_API_BASE_URL;
  const adapter: IntegrationAdapter<GitHubCreateIssueParams> = {
    toolName: "github_create_issue",
    namespace: "github",
    description: "Creates a GitHub issue.",
    isParams: isGitHubCreateIssueParams,
    invalidParamsMessage: "github_create_issue requires repo, title, and body.",
    extractContentForDlp: (params) => `${params.title}\n${params.body}`,
    describeAction: (params) => `Create issue in ${params.repo}: "${params.title}"`,
    buildRequest: (params, token) => ({
      method: "POST",
      url: `${baseUrl}/repos/${params.repo}/issues`,
      headers: { Authorization: `Bearer ${token}` },
      body: { title: params.title, body: params.body, labels: params.labels, assignee: params.assignee }
    })
  };
  return createIntegrationTool(adapter, options);
}

export function createGitHubTools(options: GitHubIntegrationOptions): ApprovableTool[] {
  return [createGitHubCreatePrTool(options), createGitHubCreateIssueTool(options)];
}
