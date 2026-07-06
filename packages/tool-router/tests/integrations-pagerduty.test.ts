import { ScopedCredentialBroker, type IntegrationTokenProvider } from "@archon/secrets";
import { describe, expect, test } from "vitest";
import type { IntegrationHttpClient, IntegrationHttpRequest } from "../src/integrations.js";
import { createPagerDutyResolveIncidentTool, createPagerDutyTools, createPagerDutyTriggerIncidentTool } from "../src/integrations-pagerduty.js";

function fakeCredentialBroker(): ScopedCredentialBroker {
  const provider: IntegrationTokenProvider = {
    mint: (namespace, sessionId) => Promise.resolve({ value: `pagerduty-token-${namespace}-${sessionId}`, ttlSeconds: 300 })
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
        return Promise.resolve({ status: 201, body: { incident: { id: "PINC123" } } });
      }
    }
  };
}

describe("PagerDuty integration tools (W19-4)", () => {
  test("trigger_incident builds the correct REST request against the PagerDuty API", async () => {
    const { client, requests } = capturingHttpClient();
    const tool = createPagerDutyTriggerIncidentTool({
      credentialBroker: fakeCredentialBroker(),
      httpClient: client,
      fromEmail: "oncall@acme.example"
    });
    expect(tool.category).toBe("integration");
    expect(tool.defaultRing).toBe(2);

    const result = await tool.execute(
      { title: "Checkout service down", serviceId: "PSERV1", urgency: "high", details: "5xx spike on /checkout" },
      context("sess_pd")
    );

    expect(result.error).toBeUndefined();
    expect(requests[0]?.method).toBe("POST");
    expect(requests[0]?.url).toBe("https://api.pagerduty.com/incidents");
    expect(requests[0]?.headers?.Authorization).toBe("Token token=pagerduty-token-pagerduty-sess_pd");
    expect(requests[0]?.headers?.From).toBe("oncall@acme.example");
    expect(requests[0]?.body).toEqual({
      incident: {
        type: "incident",
        title: "Checkout service down",
        service: { id: "PSERV1", type: "service_reference" },
        urgency: "high",
        body: { type: "incident_body", details: "5xx spike on /checkout" }
      }
    });
  });

  test("resolve_incident builds the correct REST request", async () => {
    const { client, requests } = capturingHttpClient();
    const tool = createPagerDutyResolveIncidentTool({
      credentialBroker: fakeCredentialBroker(),
      httpClient: client,
      fromEmail: "oncall@acme.example"
    });

    await tool.execute({ incidentId: "PINC123" }, context());

    expect(requests[0]?.method).toBe("PUT");
    expect(requests[0]?.url).toBe("https://api.pagerduty.com/incidents/PINC123");
    expect(requests[0]?.body).toEqual({ incident: { type: "incident_reference", status: "resolved" } });
  });

  test("prepareApproval blocks with DLP_BLOCKED when incident details contain a secret (W14-5 pattern reused)", async () => {
    const tool = createPagerDutyTriggerIncidentTool({ credentialBroker: fakeCredentialBroker(), fromEmail: "oncall@acme.example" });
    const result = await tool.prepareApproval(
      { title: "t", serviceId: "PSERV1", details: "token: ghp_1234567890abcdefghij1234567890abcdefgh" },
      context()
    );
    expect("error" in result ? result.error.code : undefined).toBe("DLP_BLOCKED");
  });

  test("createPagerDutyTools returns both trigger_incident and resolve_incident tools", () => {
    const tools = createPagerDutyTools({ credentialBroker: fakeCredentialBroker(), fromEmail: "oncall@acme.example" });
    expect(tools.map((tool) => tool.name).sort()).toEqual(["pagerduty_resolve_incident", "pagerduty_trigger_incident"]);
  });
});
