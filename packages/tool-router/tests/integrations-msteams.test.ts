import { ScopedCredentialBroker, type IntegrationTokenProvider } from "@archon/secrets";
import { describe, expect, test } from "vitest";
import type { IntegrationHttpClient, IntegrationHttpRequest } from "../src/integrations.js";
import { createMsTeamsSendApprovalCardTool, createMsTeamsSendMessageTool, createMsTeamsTools } from "../src/integrations-msteams.js";

function fakeCredentialBroker(): ScopedCredentialBroker {
  const provider: IntegrationTokenProvider = {
    mint: (namespace, sessionId) => Promise.resolve({ value: `teams-token-${namespace}-${sessionId}`, ttlSeconds: 300 })
  };
  return new ScopedCredentialBroker(provider);
}

function context(sessionId = "sess_1") {
  return { sessionId, userId: "user-1", workdir: "/tmp", auditEmitter: { emit: () => Promise.resolve() } };
}

function capturingHttpClient(): { client: IntegrationHttpClient; requests: IntegrationHttpRequest[] } {
  const requests: IntegrationHttpRequest[] = [];
  return {
    requests,
    client: {
      request: (request) => {
        requests.push(request);
        return Promise.resolve({ status: 201, body: { id: "msg-1" } });
      }
    }
  };
}

describe("MS Teams integration tools (W14-1d)", () => {
  test("send_message posts via Microsoft Graph with Office 365 scoped token", async () => {
    const { client, requests } = capturingHttpClient();
    const tool = createMsTeamsSendMessageTool({ credentialBroker: fakeCredentialBroker(), httpClient: client });
    expect(tool.category).toBe("integration");
    expect(tool.defaultRing).toBe(2);

    const result = await tool.execute({ teamId: "team-1", channelId: "chan-1", text: "Deploy done" }, context("sess_t"));

    expect(result.error).toBeUndefined();
    expect(requests[0]?.method).toBe("POST");
    expect(requests[0]?.url).toBe("https://graph.microsoft.com/v1.0/teams/team-1/channels/chan-1/messages");
    expect(requests[0]?.headers?.Authorization).toBe("Bearer teams-token-ms_teams-sess_t");
    expect(requests[0]?.body).toEqual({ body: { content: "Deploy done" } });
  });

  test("send_approval_card posts an adaptive card attachment for approvals", async () => {
    const { client, requests } = capturingHttpClient();
    const tool = createMsTeamsSendApprovalCardTool({ credentialBroker: fakeCredentialBroker(), httpClient: client });

    await tool.execute(
      { teamId: "team-1", channelId: "chan-1", title: "Approve deploy?", approvalContext: "Release 4.2.0 to prod" },
      context()
    );

    expect(requests[0]?.url).toBe("https://graph.microsoft.com/v1.0/teams/team-1/channels/chan-1/messages");
    const body = requests[0]?.body as { attachments: { contentType: string; content: { body: unknown[] } }[] };
    expect(body.attachments[0]?.contentType).toBe("application/vnd.microsoft.card.adaptive");
  });

  test("prepareApproval blocks with DLP_BLOCKED when the message contains a secret (W14-5)", async () => {
    const tool = createMsTeamsSendMessageTool({ credentialBroker: fakeCredentialBroker() });
    const result = await tool.prepareApproval({ teamId: "t", channelId: "c", text: "AKIAABCDEFGHIJKLMNOP" }, context());
    expect("error" in result ? result.error.code : undefined).toBe("DLP_BLOCKED");
  });

  test("createMsTeamsTools returns send_message and send_approval_card tools", () => {
    const tools = createMsTeamsTools({ credentialBroker: fakeCredentialBroker() });
    expect(tools.map((tool) => tool.name).sort()).toEqual(["ms_teams_send_approval_card", "ms_teams_send_message"]);
  });
});
