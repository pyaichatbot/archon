import type { ApprovableTool } from "./index.js";
import { createIntegrationTool, type CreateIntegrationToolOptions, type IntegrationAdapter, type IntegrationHttpRequest } from "./integrations.js";

/**
 * Generic chat platform connector (W14-1f). `telegram` is intentionally
 * excluded from the union — Telegram is blocked by policy in enterprise
 * deployments due to lack of compliance controls (see week-14 out-of-scope
 * list and 07-SPEC-INTEGRATIONS-ENTERPRISE.md §6).
 */
export type ChatPlatform = "mattermost" | "rocketchat" | "discord" | "custom";

export interface ChatConnectorOptions extends CreateIntegrationToolOptions {
  platform: ChatPlatform;
  /** Self-hosted base URL, webhook URL, or platform API base — required, no default. */
  endpoint: string;
}

export interface ChatSendMessageParams {
  channel: string;
  text: string;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isChatSendMessageParams(value: unknown): value is ChatSendMessageParams {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return isNonEmptyString(candidate.channel) && typeof candidate.text === "string";
}

function buildRequestForPlatform(platform: ChatPlatform, endpoint: string, params: ChatSendMessageParams, token: string): IntegrationHttpRequest {
  switch (platform) {
    case "mattermost":
      return {
        method: "POST",
        url: `${endpoint}/api/v4/posts`,
        headers: { Authorization: `Bearer ${token}` },
        body: { channel_id: params.channel, message: params.text }
      };
    case "rocketchat":
      return {
        method: "POST",
        url: `${endpoint}/api/v1/chat.postMessage`,
        headers: { Authorization: `Bearer ${token}` },
        body: { channel: params.channel, text: params.text }
      };
    case "discord":
      return {
        method: "POST",
        url: `${endpoint}/channels/${params.channel}/messages`,
        headers: { Authorization: `Bot ${token}` },
        body: { content: params.text }
      };
    case "custom":
      return {
        method: "POST",
        url: endpoint,
        headers: { Authorization: `Bearer ${token}` },
        body: { channel: params.channel, text: params.text }
      };
  }
}

/**
 * Generic chat connector (W14-1f): extensible to any self-hosted or webhook-based
 * chat platform. Ships with Mattermost, RocketChat, and Discord request builders
 * (satisfying the "supports >= 2 platforms" acceptance criterion), plus a `custom`
 * fallback for arbitrary webhook/API endpoints not otherwise enumerated.
 */
export function createChatSendMessageTool(options: ChatConnectorOptions): ApprovableTool {
  const namespace = `chat_${options.platform}`;
  const adapter: IntegrationAdapter<ChatSendMessageParams> = {
    toolName: `chat_${options.platform}_send_message`,
    namespace,
    description: `Sends a message via the ${options.platform} chat connector.`,
    isParams: isChatSendMessageParams,
    invalidParamsMessage: "chat send_message requires channel and text.",
    extractContentForDlp: (params) => params.text,
    describeAction: (params) => `Send ${options.platform} message to ${params.channel}: "${params.text}"`,
    buildRequest: (params, token) => buildRequestForPlatform(options.platform, options.endpoint, params, token)
  };
  return createIntegrationTool(adapter, options);
}
