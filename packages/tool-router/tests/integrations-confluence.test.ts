import { ScopedCredentialBroker, type IntegrationTokenProvider } from "@archon/secrets";
import { describe, expect, test } from "vitest";
import type { IntegrationHttpClient, IntegrationHttpRequest } from "../src/integrations.js";
import { createConfluenceAddCommentTool, createConfluenceCreatePageTool, createConfluenceTools } from "../src/integrations-confluence.js";

function fakeCredentialBroker(): ScopedCredentialBroker {
  const provider: IntegrationTokenProvider = {
    mint: (namespace, sessionId) => Promise.resolve({ value: `confluence-token-${namespace}-${sessionId}`, ttlSeconds: 300 })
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
        return Promise.resolve({ status: 200, body: { id: "998877" } });
      }
    }
  };
}

describe("Confluence integration tools (W19-4)", () => {
  test("create_page builds the correct REST request against the configured Confluence base URL", async () => {
    const { client, requests } = capturingHttpClient();
    const tool = createConfluenceCreatePageTool({
      credentialBroker: fakeCredentialBroker(),
      httpClient: client,
      baseUrl: "https://acme.atlassian.net"
    });
    expect(tool.category).toBe("integration");
    expect(tool.defaultRing).toBe(2);

    const result = await tool.execute(
      { spaceKey: "ENG", title: "Postmortem: checkout outage", content: "<p>root cause...</p>" },
      context("sess_conf")
    );

    expect(result.error).toBeUndefined();
    expect(requests[0]?.method).toBe("POST");
    expect(requests[0]?.url).toBe("https://acme.atlassian.net/wiki/rest/api/content");
    expect(requests[0]?.headers?.Authorization).toBe("Bearer confluence-token-confluence-sess_conf");
    expect(requests[0]?.body).toEqual({
      type: "page",
      title: "Postmortem: checkout outage",
      space: { key: "ENG" },
      body: { storage: { value: "<p>root cause...</p>", representation: "storage" } }
    });
  });

  test("add_comment builds the correct REST request", async () => {
    const { client, requests } = capturingHttpClient();
    const tool = createConfluenceAddCommentTool({
      credentialBroker: fakeCredentialBroker(),
      httpClient: client,
      baseUrl: "https://acme.atlassian.net"
    });

    await tool.execute({ pageId: "998877", comment: "Looks good to me." }, context());

    expect(requests[0]?.url).toBe("https://acme.atlassian.net/wiki/rest/api/content");
    expect(requests[0]?.body).toEqual({
      type: "comment",
      container: { id: "998877", type: "page" },
      body: { storage: { value: "Looks good to me.", representation: "storage" } }
    });
  });

  test("prepareApproval blocks with DLP_BLOCKED when the page content contains a secret", async () => {
    const tool = createConfluenceCreatePageTool({ credentialBroker: fakeCredentialBroker(), baseUrl: "https://acme.atlassian.net" });
    const result = await tool.prepareApproval(
      { spaceKey: "ENG", title: "t", content: "token: ghp_1234567890abcdefghij1234567890abcdefgh" },
      context()
    );
    expect("error" in result ? result.error.code : undefined).toBe("DLP_BLOCKED");
  });

  test("createConfluenceTools returns both create_page and add_comment tools", () => {
    const tools = createConfluenceTools({ credentialBroker: fakeCredentialBroker(), baseUrl: "https://acme.atlassian.net" });
    expect(tools.map((tool) => tool.name).sort()).toEqual(["confluence_add_comment", "confluence_create_page"]);
  });
});
