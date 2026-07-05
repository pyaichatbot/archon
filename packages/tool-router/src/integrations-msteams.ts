import type { ApprovableTool } from "./index.js";
import { createIntegrationTool, type CreateIntegrationToolOptions, type IntegrationAdapter } from "./integrations.js";

const GRAPH_API_BASE_URL = "https://graph.microsoft.com/v1.0";

/** Office 365 scopes required for this integration (per 07-SPEC-INTEGRATIONS-ENTERPRISE.md §1.2). */
export const MS_TEAMS_REQUIRED_SCOPES = ["Team.ReadWrite.All", "Chat.Send", "ChannelMessage.Send"] as const;

export type MsTeamsIntegrationOptions = CreateIntegrationToolOptions;

export interface MsTeamsSendMessageParams {
  teamId: string;
  channelId: string;
  text: string;
}

export interface MsTeamsSendApprovalCardParams {
  teamId: string;
  channelId: string;
  title: string;
  approvalContext: string;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isMsTeamsSendMessageParams(value: unknown): value is MsTeamsSendMessageParams {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return isNonEmptyString(candidate.teamId) && isNonEmptyString(candidate.channelId) && typeof candidate.text === "string";
}

function isMsTeamsSendApprovalCardParams(value: unknown): value is MsTeamsSendApprovalCardParams {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    isNonEmptyString(candidate.teamId) &&
    isNonEmptyString(candidate.channelId) &&
    isNonEmptyString(candidate.title) &&
    typeof candidate.approvalContext === "string"
  );
}

function messagesUrl(teamId: string, channelId: string): string {
  return `${GRAPH_API_BASE_URL}/teams/${teamId}/channels/${channelId}/messages`;
}

/** MS Teams integration (W14-1d): chat + adaptive-card approvals, ring 2, Office 365 scoped token. */
export function createMsTeamsSendMessageTool(options: MsTeamsIntegrationOptions): ApprovableTool {
  const adapter: IntegrationAdapter<MsTeamsSendMessageParams> = {
    toolName: "ms_teams_send_message",
    namespace: "ms_teams",
    description: "Sends a message to an MS Teams channel.",
    isParams: isMsTeamsSendMessageParams,
    invalidParamsMessage: "ms_teams_send_message requires teamId, channelId, and text.",
    extractContentForDlp: (params) => params.text,
    describeAction: (params) => `Send message to team ${params.teamId}/${params.channelId}: "${params.text}"`,
    buildRequest: (params, token) => ({
      method: "POST",
      url: messagesUrl(params.teamId, params.channelId),
      headers: { Authorization: `Bearer ${token}` },
      body: { body: { content: params.text } }
    })
  };
  return createIntegrationTool(adapter, options);
}

/** Sends an Adaptive Card (approval prompt) into a Teams channel. */
export function createMsTeamsSendApprovalCardTool(options: MsTeamsIntegrationOptions): ApprovableTool {
  const adapter: IntegrationAdapter<MsTeamsSendApprovalCardParams> = {
    toolName: "ms_teams_send_approval_card",
    namespace: "ms_teams",
    description: "Sends an adaptive approval card to an MS Teams channel.",
    isParams: isMsTeamsSendApprovalCardParams,
    invalidParamsMessage: "ms_teams_send_approval_card requires teamId, channelId, title, and approvalContext.",
    extractContentForDlp: (params) => `${params.title}\n${params.approvalContext}`,
    describeAction: (params) => `Send approval card to team ${params.teamId}/${params.channelId}: "${params.title}"`,
    buildRequest: (params, token) => ({
      method: "POST",
      url: messagesUrl(params.teamId, params.channelId),
      headers: { Authorization: `Bearer ${token}` },
      body: {
        attachments: [
          {
            contentType: "application/vnd.microsoft.card.adaptive",
            content: {
              type: "AdaptiveCard",
              version: "1.4",
              body: [
                { type: "TextBlock", text: params.title, weight: "bolder", size: "medium" },
                { type: "TextBlock", text: params.approvalContext, wrap: true }
              ]
            }
          }
        ]
      }
    })
  };
  return createIntegrationTool(adapter, options);
}

export function createMsTeamsTools(options: MsTeamsIntegrationOptions): ApprovableTool[] {
  return [createMsTeamsSendMessageTool(options), createMsTeamsSendApprovalCardTool(options)];
}
