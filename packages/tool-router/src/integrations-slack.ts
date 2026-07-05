import type { ApprovableTool } from "./index.js";
import { createIntegrationTool, type CreateIntegrationToolOptions, type IntegrationAdapter } from "./integrations.js";

const SLACK_API_BASE_URL = "https://slack.com/api";

export type SlackIntegrationOptions = CreateIntegrationToolOptions;

export interface SlackSendMessageParams {
  channel: string;
  text: string;
  threadTs?: string;
}

export interface SlackAddReactionParams {
  channel: string;
  timestamp: string;
  emoji: string;
}

export interface SlackUploadFileParams {
  channel: string;
  content: string;
  filename: string;
  title?: string;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isSlackSendMessageParams(value: unknown): value is SlackSendMessageParams {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return isNonEmptyString(candidate.channel) && typeof candidate.text === "string";
}

function isSlackAddReactionParams(value: unknown): value is SlackAddReactionParams {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return isNonEmptyString(candidate.channel) && isNonEmptyString(candidate.timestamp) && isNonEmptyString(candidate.emoji);
}

function isSlackUploadFileParams(value: unknown): value is SlackUploadFileParams {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return isNonEmptyString(candidate.channel) && typeof candidate.content === "string" && isNonEmptyString(candidate.filename);
}

/** Slack integration (W14-1c): messages, files, reactions. Ring 2, egress-DLP-scanned, scoped OAuth token. */
export function createSlackSendMessageTool(options: SlackIntegrationOptions): ApprovableTool {
  const adapter: IntegrationAdapter<SlackSendMessageParams> = {
    toolName: "slack_send_message",
    namespace: "slack",
    description: "Sends a message to a Slack channel.",
    isParams: isSlackSendMessageParams,
    invalidParamsMessage: "slack_send_message requires channel and text.",
    extractContentForDlp: (params) => params.text,
    describeAction: (params) => `Send message to ${params.channel}: "${params.text}"`,
    buildRequest: (params, token) => ({
      method: "POST",
      url: `${SLACK_API_BASE_URL}/chat.postMessage`,
      headers: { Authorization: `Bearer ${token}` },
      body: { channel: params.channel, text: params.text, thread_ts: params.threadTs }
    })
  };
  return createIntegrationTool(adapter, options);
}

export function createSlackAddReactionTool(options: SlackIntegrationOptions): ApprovableTool {
  const adapter: IntegrationAdapter<SlackAddReactionParams> = {
    toolName: "slack_add_reaction",
    namespace: "slack",
    description: "Adds an emoji reaction to a Slack message.",
    isParams: isSlackAddReactionParams,
    invalidParamsMessage: "slack_add_reaction requires channel, timestamp, and emoji.",
    extractContentForDlp: () => "",
    describeAction: (params) => `React :${params.emoji}: to message ${params.timestamp} in ${params.channel}`,
    buildRequest: (params, token) => ({
      method: "POST",
      url: `${SLACK_API_BASE_URL}/reactions.add`,
      headers: { Authorization: `Bearer ${token}` },
      body: { channel: params.channel, timestamp: params.timestamp, name: params.emoji }
    })
  };
  return createIntegrationTool(adapter, options);
}

export function createSlackUploadFileTool(options: SlackIntegrationOptions): ApprovableTool {
  const adapter: IntegrationAdapter<SlackUploadFileParams> = {
    toolName: "slack_upload_file",
    namespace: "slack",
    description: "Uploads a file to a Slack channel.",
    isParams: isSlackUploadFileParams,
    invalidParamsMessage: "slack_upload_file requires channel, content, and filename.",
    extractContentForDlp: (params) => params.content,
    describeAction: (params) => `Upload ${params.filename} to ${params.channel}`,
    buildRequest: (params, token) => ({
      method: "POST",
      url: `${SLACK_API_BASE_URL}/files.upload`,
      headers: { Authorization: `Bearer ${token}` },
      body: { channels: params.channel, content: params.content, filename: params.filename, title: params.title }
    })
  };
  return createIntegrationTool(adapter, options);
}

export function createSlackTools(options: SlackIntegrationOptions): ApprovableTool[] {
  return [createSlackSendMessageTool(options), createSlackAddReactionTool(options), createSlackUploadFileTool(options)];
}
