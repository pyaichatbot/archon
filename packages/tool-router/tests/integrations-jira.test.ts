import { ScopedCredentialBroker, type IntegrationTokenProvider } from "@archon/secrets";
import { describe, expect, test } from "vitest";
import type { IntegrationHttpClient, IntegrationHttpRequest } from "../src/integrations.js";
import { createJiraCreateTicketTool, createJiraTools, createJiraTransitionTicketTool } from "../src/integrations-jira.js";

function fakeCredentialBroker(): ScopedCredentialBroker {
  const provider: IntegrationTokenProvider = {
    mint: (namespace, sessionId) => Promise.resolve({ value: `jira-token-${namespace}-${sessionId}`, ttlSeconds: 300 })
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
        return Promise.resolve({ status: 201, body: { id: "10001" } });
      }
    }
  };
}

describe("Jira integration tools (W14-1b)", () => {
  test("create_ticket builds the correct REST request against the configured Jira base URL", async () => {
    const { client, requests } = capturingHttpClient();
    const tool = createJiraCreateTicketTool({
      credentialBroker: fakeCredentialBroker(),
      httpClient: client,
      baseUrl: "https://acme.atlassian.net"
    });
    expect(tool.category).toBe("integration");
    expect(tool.defaultRing).toBe(2);

    const result = await tool.execute(
      { project: "ENG", issueType: "Bug", summary: "Login broken", description: "Users can't log in", priority: "High" },
      context("sess_jira")
    );

    expect(result.error).toBeUndefined();
    expect(requests[0]?.method).toBe("POST");
    expect(requests[0]?.url).toBe("https://acme.atlassian.net/rest/api/3/issue");
    expect(requests[0]?.headers?.Authorization).toBe("Bearer jira-token-jira-sess_jira");
    expect(requests[0]?.body).toEqual({
      fields: {
        project: { key: "ENG" },
        issuetype: { name: "Bug" },
        summary: "Login broken",
        description: "Users can't log in",
        priority: { name: "High" }
      }
    });
  });

  test("transition_ticket builds the correct REST request", async () => {
    const { client, requests } = capturingHttpClient();
    const tool = createJiraTransitionTicketTool({
      credentialBroker: fakeCredentialBroker(),
      httpClient: client,
      baseUrl: "https://acme.atlassian.net"
    });

    await tool.execute({ key: "ENG-42", transition: "31" }, context());

    expect(requests[0]?.url).toBe("https://acme.atlassian.net/rest/api/3/issue/ENG-42/transitions");
    expect(requests[0]?.body).toEqual({ transition: { id: "31" } });
  });

  test("prepareApproval blocks with DLP_BLOCKED when the ticket description contains a secret (W14-5)", async () => {
    const tool = createJiraCreateTicketTool({
      credentialBroker: fakeCredentialBroker(),
      baseUrl: "https://acme.atlassian.net"
    });
    const result = await tool.prepareApproval(
      { project: "ENG", issueType: "Task", summary: "s", description: "token: ghp_1234567890abcdefghij1234567890abcdefgh" },
      context()
    );
    expect("error" in result ? result.error.code : undefined).toBe("DLP_BLOCKED");
  });

  test("createJiraTools returns both create_ticket and transition_ticket tools", () => {
    const tools = createJiraTools({ credentialBroker: fakeCredentialBroker(), baseUrl: "https://acme.atlassian.net" });
    expect(tools.map((tool) => tool.name).sort()).toEqual(["jira_create_ticket", "jira_transition_ticket"]);
  });
});
