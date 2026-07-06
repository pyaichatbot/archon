import { ScopedCredentialBroker, type IntegrationTokenProvider } from "@archon/secrets";
import { describe, expect, test } from "vitest";
import type { IntegrationHttpClient, IntegrationHttpRequest } from "../src/integrations.js";
import { createDatadogCreateMonitorTool, createDatadogPostEventTool, createDatadogTools } from "../src/integrations-datadog.js";

function fakeCredentialBroker(): ScopedCredentialBroker {
  const provider: IntegrationTokenProvider = {
    mint: (namespace, sessionId) => Promise.resolve({ value: `datadog-token-${namespace}-${sessionId}`, ttlSeconds: 300 })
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
        return Promise.resolve({ status: 200, body: { id: 42 } });
      }
    }
  };
}

describe("Datadog integration tools (W19-4)", () => {
  test("create_monitor builds the correct REST request against the Datadog API", async () => {
    const { client, requests } = capturingHttpClient();
    const tool = createDatadogCreateMonitorTool({ credentialBroker: fakeCredentialBroker(), httpClient: client });
    expect(tool.category).toBe("integration");
    expect(tool.defaultRing).toBe(2);

    const result = await tool.execute(
      { name: "High error rate", type: "metric alert", query: "avg(last_5m):sum:errors{*} > 100", message: "@slack-oncall" },
      context("sess_dd")
    );

    expect(result.error).toBeUndefined();
    expect(requests[0]?.method).toBe("POST");
    expect(requests[0]?.url).toBe("https://api.datadoghq.com/api/v1/monitor");
    expect(requests[0]?.headers?.["DD-API-KEY"]).toBe("datadog-token-datadog-sess_dd");
    expect(requests[0]?.body).toEqual({
      name: "High error rate",
      type: "metric alert",
      query: "avg(last_5m):sum:errors{*} > 100",
      message: "@slack-oncall"
    });
  });

  test("post_event builds the correct REST request", async () => {
    const { client, requests } = capturingHttpClient();
    const tool = createDatadogPostEventTool({ credentialBroker: fakeCredentialBroker(), httpClient: client });

    await tool.execute({ title: "Deploy completed", text: "v0.2.0 deployed to prod", alertType: "success" }, context());

    expect(requests[0]?.url).toBe("https://api.datadoghq.com/api/v1/events");
    expect(requests[0]?.body).toEqual({ title: "Deploy completed", text: "v0.2.0 deployed to prod", alert_type: "success" });
  });

  test("prepareApproval blocks with DLP_BLOCKED when the event text contains a secret", async () => {
    const tool = createDatadogPostEventTool({ credentialBroker: fakeCredentialBroker() });
    const result = await tool.prepareApproval(
      { title: "t", text: "token: ghp_1234567890abcdefghij1234567890abcdefgh" },
      context()
    );
    expect("error" in result ? result.error.code : undefined).toBe("DLP_BLOCKED");
  });

  test("createDatadogTools returns both create_monitor and post_event tools", () => {
    const tools = createDatadogTools({ credentialBroker: fakeCredentialBroker() });
    expect(tools.map((tool) => tool.name).sort()).toEqual(["datadog_create_monitor", "datadog_post_event"]);
  });
});
