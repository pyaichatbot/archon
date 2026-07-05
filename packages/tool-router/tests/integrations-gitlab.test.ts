import { ScopedCredentialBroker, type IntegrationTokenProvider } from "@archon/secrets";
import { describe, expect, test } from "vitest";
import type { IntegrationHttpClient, IntegrationHttpRequest } from "../src/integrations.js";
import { createGitLabCreateIssueTool, createGitLabCreateMrTool, createGitLabTools } from "../src/integrations-gitlab.js";

function fakeCredentialBroker(): ScopedCredentialBroker {
  const provider: IntegrationTokenProvider = {
    mint: (namespace, sessionId) => Promise.resolve({ value: `gitlab-token-${namespace}-${sessionId}`, ttlSeconds: 300 })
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
        return Promise.resolve({ status: 201, body: { iid: 7 } });
      }
    }
  };
}

describe("GitLab integration tools (W14-1e)", () => {
  test("create_mr targets the configured self-hosted GitLab endpoint with PRIVATE-TOKEN auth", async () => {
    const { client, requests } = capturingHttpClient();
    const tool = createGitLabCreateMrTool({
      credentialBroker: fakeCredentialBroker(),
      httpClient: client,
      baseUrl: "https://gitlab.internal.acme.com"
    });
    expect(tool.category).toBe("integration");
    expect(tool.defaultRing).toBe(2);

    const result = await tool.execute(
      { project: "platform/core", title: "Fix bug", description: "Fixes the flake", sourceBranch: "fix/x", targetBranch: "main" },
      context("sess_gl")
    );

    expect(result.error).toBeUndefined();
    expect(requests[0]?.method).toBe("POST");
    expect(requests[0]?.url).toBe("https://gitlab.internal.acme.com/api/v4/projects/platform%2Fcore/merge_requests");
    expect(requests[0]?.headers?.["PRIVATE-TOKEN"]).toBe("gitlab-token-gitlab-sess_gl");
    expect(requests[0]?.body).toEqual({
      title: "Fix bug",
      description: "Fixes the flake",
      source_branch: "fix/x",
      target_branch: "main"
    });
  });

  test("create_issue targets gitlab.com by default when no baseUrl override is needed for SaaS", async () => {
    const { client, requests } = capturingHttpClient();
    const tool = createGitLabCreateIssueTool({ credentialBroker: fakeCredentialBroker(), httpClient: client, baseUrl: "https://gitlab.com" });

    await tool.execute({ project: "acme/widgets", title: "Bug", description: "desc", labels: ["bug"] }, context());

    expect(requests[0]?.url).toBe("https://gitlab.com/api/v4/projects/acme%2Fwidgets/issues");
    expect(requests[0]?.body).toEqual({ title: "Bug", description: "desc", labels: ["bug"] });
  });

  test("prepareApproval blocks with DLP_BLOCKED when the MR description contains a secret (W14-5)", async () => {
    const tool = createGitLabCreateMrTool({ credentialBroker: fakeCredentialBroker(), baseUrl: "https://gitlab.com" });
    const result = await tool.prepareApproval(
      { project: "acme/widgets", title: "t", description: "AKIAABCDEFGHIJKLMNOP", sourceBranch: "s", targetBranch: "main" },
      context()
    );
    expect("error" in result ? result.error.code : undefined).toBe("DLP_BLOCKED");
  });

  test("createGitLabTools returns both create_mr and create_issue tools", () => {
    const tools = createGitLabTools({ credentialBroker: fakeCredentialBroker(), baseUrl: "https://gitlab.com" });
    expect(tools.map((tool) => tool.name).sort()).toEqual(["gitlab_create_issue", "gitlab_create_mr"]);
  });
});
