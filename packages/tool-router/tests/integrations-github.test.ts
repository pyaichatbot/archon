import { ScopedCredentialBroker, type IntegrationTokenProvider } from "@archon/secrets";
import { describe, expect, test } from "vitest";
import type { IntegrationHttpClient, IntegrationHttpRequest } from "../src/integrations.js";
import { createGitHubCreateIssueTool, createGitHubCreatePrTool, createGitHubTools } from "../src/integrations-github.js";

function fakeCredentialBroker(): ScopedCredentialBroker {
  const provider: IntegrationTokenProvider = {
    mint: (namespace, sessionId) => Promise.resolve({ value: `gh-token-${namespace}-${sessionId}`, ttlSeconds: 300 })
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
        return Promise.resolve({ status: 201, body: { number: 42 } });
      }
    }
  };
}

describe("GitHub integration tools (W14-1a)", () => {
  test("create_pr builds the correct REST request and is ring-2/integration/approval-gated (P0-4)", async () => {
    const { client, requests } = capturingHttpClient();
    const tool = createGitHubCreatePrTool({ credentialBroker: fakeCredentialBroker(), httpClient: client });
    expect(tool.category).toBe("integration");
    expect(tool.defaultRing).toBe(2);

    const result = await tool.execute(
      { repo: "acme/widgets", title: "Add feature", body: "Implements X", headBranch: "feat/x", baseBranch: "main" },
      context("sess_pr")
    );

    expect(result.error).toBeUndefined();
    expect(requests).toHaveLength(1);
    const request = requests[0];
    expect(request?.method).toBe("POST");
    expect(request?.url).toBe("https://api.github.com/repos/acme/widgets/pulls");
    expect(request?.headers?.Authorization).toBe("Bearer gh-token-github-sess_pr");
    expect(request?.body).toEqual({ title: "Add feature", body: "Implements X", head: "feat/x", base: "main" });
  });

  test("create_issue builds the correct REST request", async () => {
    const { client, requests } = capturingHttpClient();
    const tool = createGitHubCreateIssueTool({ credentialBroker: fakeCredentialBroker(), httpClient: client });

    await tool.execute({ repo: "acme/widgets", title: "Bug", body: "Steps to repro", labels: ["bug"] }, context());

    expect(requests[0]?.url).toBe("https://api.github.com/repos/acme/widgets/issues");
    expect(requests[0]?.body).toEqual({ title: "Bug", body: "Steps to repro", labels: ["bug"], assignee: undefined });
  });

  test("supports a custom API base URL for GitHub Enterprise", async () => {
    const { client, requests } = capturingHttpClient();
    const tool = createGitHubCreatePrTool({
      credentialBroker: fakeCredentialBroker(),
      httpClient: client,
      apiBaseUrl: "https://github.internal.acme.com/api/v3"
    });

    await tool.execute(
      { repo: "acme/widgets", title: "t", body: "b", headBranch: "h", baseBranch: "main" },
      context()
    );

    expect(requests[0]?.url).toBe("https://github.internal.acme.com/api/v3/repos/acme/widgets/pulls");
  });

  test("prepareApproval blocks with DLP_BLOCKED when the PR body contains a secret (W14-5)", async () => {
    const tool = createGitHubCreatePrTool({ credentialBroker: fakeCredentialBroker() });
    const result = await tool.prepareApproval(
      { repo: "acme/widgets", title: "t", body: "leaking AKIAABCDEFGHIJKLMNOP", headBranch: "h", baseBranch: "main" },
      context()
    );
    expect("error" in result ? result.error.code : undefined).toBe("DLP_BLOCKED");
  });

  test("createGitHubTools returns both create_pr and create_issue tools", () => {
    const tools = createGitHubTools({ credentialBroker: fakeCredentialBroker() });
    expect(tools.map((tool) => tool.name).sort()).toEqual(["github_create_issue", "github_create_pr"]);
  });
});
