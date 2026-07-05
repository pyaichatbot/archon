import { ScopedCredentialBroker, type IntegrationTokenProvider } from "@archon/secrets";
import { describe, expect, test } from "vitest";
import type { IntegrationHttpClient, IntegrationHttpRequest } from "../src/integrations.js";
import { createChatSendMessageTool } from "../src/integrations-chat.js";

function fakeCredentialBroker(): ScopedCredentialBroker {
  const provider: IntegrationTokenProvider = {
    mint: (namespace, sessionId) => Promise.resolve({ value: `chat-token-${namespace}-${sessionId}`, ttlSeconds: 300 })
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
        return Promise.resolve({ status: 201, body: { ok: true } });
      }
    }
  };
}

describe("Generic chat connector (W14-1f)", () => {
  test("Mattermost: posts to /api/v4/posts with a Bearer token", async () => {
    const { client, requests } = capturingHttpClient();
    const tool = createChatSendMessageTool({
      credentialBroker: fakeCredentialBroker(),
      httpClient: client,
      platform: "mattermost",
      endpoint: "https://chat.internal.acme.com"
    });
    expect(tool.category).toBe("integration");
    expect(tool.defaultRing).toBe(2);
    expect(tool.name).toBe("chat_mattermost_send_message");

    const result = await tool.execute({ channel: "town-square", text: "hello" }, context("sess_mm"));

    expect(result.error).toBeUndefined();
    expect(requests[0]?.url).toBe("https://chat.internal.acme.com/api/v4/posts");
    expect(requests[0]?.headers?.Authorization).toBe("Bearer chat-token-chat_mattermost-sess_mm");
    expect(requests[0]?.body).toEqual({ channel_id: "town-square", message: "hello" });
  });

  test("RocketChat: posts to /api/v1/chat.postMessage", async () => {
    const { client, requests } = capturingHttpClient();
    const tool = createChatSendMessageTool({
      credentialBroker: fakeCredentialBroker(),
      httpClient: client,
      platform: "rocketchat",
      endpoint: "https://rc.internal.acme.com"
    });
    expect(tool.name).toBe("chat_rocketchat_send_message");

    await tool.execute({ channel: "general", text: "hello" }, context());

    expect(requests[0]?.url).toBe("https://rc.internal.acme.com/api/v1/chat.postMessage");
    expect(requests[0]?.body).toEqual({ channel: "general", text: "hello" });
  });

  test("Discord: posts to the channel messages endpoint with a Bot auth header", async () => {
    const { client, requests } = capturingHttpClient();
    const tool = createChatSendMessageTool({
      credentialBroker: fakeCredentialBroker(),
      httpClient: client,
      platform: "discord",
      endpoint: "https://discord.com/api/v10"
    });

    await tool.execute({ channel: "123456", text: "hello" }, context());

    expect(requests[0]?.url).toBe("https://discord.com/api/v10/channels/123456/messages");
    expect(requests[0]?.headers?.Authorization).toEqual(expect.stringContaining("Bot "));
    expect(requests[0]?.body).toEqual({ content: "hello" });
  });

  test("Custom webhook platform posts a generic payload to the configured endpoint", async () => {
    const { client, requests } = capturingHttpClient();
    const tool = createChatSendMessageTool({
      credentialBroker: fakeCredentialBroker(),
      httpClient: client,
      platform: "custom",
      endpoint: "https://hooks.example.com/incoming/abc"
    });

    await tool.execute({ channel: "ops", text: "hello" }, context());

    expect(requests[0]?.url).toBe("https://hooks.example.com/incoming/abc");
    expect(requests[0]?.body).toEqual({ channel: "ops", text: "hello" });
  });

  test("prepareApproval blocks with DLP_BLOCKED when the message contains a secret (W14-5)", async () => {
    const tool = createChatSendMessageTool({
      credentialBroker: fakeCredentialBroker(),
      platform: "mattermost",
      endpoint: "https://chat.internal.acme.com"
    });
    const result = await tool.prepareApproval({ channel: "town-square", text: "AKIAABCDEFGHIJKLMNOP" }, context());
    expect("error" in result ? result.error.code : undefined).toBe("DLP_BLOCKED");
  });
});
