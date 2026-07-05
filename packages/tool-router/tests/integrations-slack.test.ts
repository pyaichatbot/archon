import { ScopedCredentialBroker, type IntegrationTokenProvider } from "@archon/secrets";
import { describe, expect, test } from "vitest";
import type { IntegrationHttpClient, IntegrationHttpRequest } from "../src/integrations.js";
import { createSlackAddReactionTool, createSlackSendMessageTool, createSlackTools, createSlackUploadFileTool } from "../src/integrations-slack.js";

function fakeCredentialBroker(): ScopedCredentialBroker {
  const provider: IntegrationTokenProvider = {
    mint: (namespace, sessionId) => Promise.resolve({ value: `slack-token-${namespace}-${sessionId}`, ttlSeconds: 300 })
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
        return Promise.resolve({ status: 200, body: { ok: true } });
      }
    }
  };
}

describe("Slack integration tools (W14-1c)", () => {
  test("send_message posts to chat.postMessage with a scoped OAuth token", async () => {
    const { client, requests } = capturingHttpClient();
    const tool = createSlackSendMessageTool({ credentialBroker: fakeCredentialBroker(), httpClient: client });
    expect(tool.category).toBe("integration");
    expect(tool.defaultRing).toBe(2);

    const result = await tool.execute({ channel: "#eng", text: "Deploy finished" }, context("sess_slack"));

    expect(result.error).toBeUndefined();
    expect(requests[0]?.url).toBe("https://slack.com/api/chat.postMessage");
    expect(requests[0]?.headers?.Authorization).toBe("Bearer slack-token-slack-sess_slack");
    expect(requests[0]?.body).toEqual({ channel: "#eng", text: "Deploy finished", thread_ts: undefined });
  });

  test("add_reaction posts to reactions.add", async () => {
    const { client, requests } = capturingHttpClient();
    const tool = createSlackAddReactionTool({ credentialBroker: fakeCredentialBroker(), httpClient: client });

    await tool.execute({ channel: "#eng", timestamp: "1699999999.000100", emoji: "rocket" }, context());

    expect(requests[0]?.url).toBe("https://slack.com/api/reactions.add");
    expect(requests[0]?.body).toEqual({ channel: "#eng", timestamp: "1699999999.000100", name: "rocket" });
  });

  test("upload_file posts to files.upload", async () => {
    const { client, requests } = capturingHttpClient();
    const tool = createSlackUploadFileTool({ credentialBroker: fakeCredentialBroker(), httpClient: client });

    await tool.execute({ channel: "#eng", content: "log output", filename: "deploy.log" }, context());

    expect(requests[0]?.url).toBe("https://slack.com/api/files.upload");
    expect(requests[0]?.body).toEqual({ channels: "#eng", content: "log output", filename: "deploy.log", title: undefined });
  });

  test("prepareApproval blocks with DLP_BLOCKED when a message contains a secret (egress DLP, W14-5)", async () => {
    const tool = createSlackSendMessageTool({ credentialBroker: fakeCredentialBroker() });
    const result = await tool.prepareApproval({ channel: "#eng", text: "here is AKIAABCDEFGHIJKLMNOP" }, context());
    expect("error" in result ? result.error.code : undefined).toBe("DLP_BLOCKED");
  });

  test("execute also DLP-scans upload_file content, not just messages", async () => {
    const tool = createSlackUploadFileTool({ credentialBroker: fakeCredentialBroker() });
    const result = await tool.execute({ channel: "#eng", content: "AKIAABCDEFGHIJKLMNOP", filename: "secrets.txt" }, context());
    expect(result.error?.code).toBe("DLP_BLOCKED");
  });

  test("createSlackTools returns send_message, add_reaction, and upload_file tools", () => {
    const tools = createSlackTools({ credentialBroker: fakeCredentialBroker() });
    expect(tools.map((tool) => tool.name).sort()).toEqual(["slack_add_reaction", "slack_send_message", "slack_upload_file"]);
  });
});
