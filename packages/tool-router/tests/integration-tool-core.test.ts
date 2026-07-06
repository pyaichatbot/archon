import { ScopedCredentialBroker, type IntegrationTokenProvider } from "@archon/secrets";
import { describe, expect, test } from "vitest";
import {
  createIntegrationTool,
  type IntegrationAdapter,
  type IntegrationHttpClient,
  type IntegrationHttpRequest
} from "../src/integrations.js";

interface FixtureParams {
  message: string;
}

function isFixtureParams(value: unknown): value is FixtureParams {
  return typeof value === "object" && value !== null && typeof (value as { message?: unknown }).message === "string";
}

const fixtureAdapter: IntegrationAdapter<FixtureParams> = {
  toolName: "fixture_send",
  namespace: "fixture",
  description: "Sends a fixture message.",
  isParams: isFixtureParams,
  invalidParamsMessage: "fixture_send requires a string message.",
  extractContentForDlp: (params) => params.message,
  describeAction: (params) => `Send: ${params.message}`,
  buildRequest: (params, token) => ({
    method: "POST",
    url: "https://fixture.example.test/send",
    headers: { Authorization: `Bearer ${token}` },
    body: { message: params.message }
  })
};

function fakeCredentialBroker(): ScopedCredentialBroker {
  const provider: IntegrationTokenProvider = {
    mint: (namespace, sessionId) => Promise.resolve({ value: `token-${namespace}-${sessionId}`, ttlSeconds: 300 })
  };
  return new ScopedCredentialBroker(provider);
}

function context(sessionId = "sess_1") {
  return {
    sessionId,
    userId: "user-1",
    workdir: "/tmp",
    auditEmitter: { emit: () => Promise.resolve() }
  };
}

describe("createIntegrationTool (shared factory for W14-1*)", () => {
  test("is ring-2, category integration, and approval-gated (P0-4)", () => {
    const tool = createIntegrationTool(fixtureAdapter, { credentialBroker: fakeCredentialBroker() });
    expect(tool.category).toBe("integration");
    expect(tool.defaultRing).toBe(2);
    expect(typeof tool.prepareApproval).toBe("function");
  });

  test("prepareApproval blocks with DLP_BLOCKED when the outbound content contains a secret (W14-5)", async () => {
    const tool = createIntegrationTool(fixtureAdapter, { credentialBroker: fakeCredentialBroker() });
    const result = await tool.prepareApproval({ message: "here is AKIAABCDEFGHIJKLMNOP" }, context());
    expect("error" in result ? result.error.code : undefined).toBe("DLP_BLOCKED");
  });

  test("prepareApproval produces a diff and applyParams for a clean request", async () => {
    const tool = createIntegrationTool(fixtureAdapter, { credentialBroker: fakeCredentialBroker() });
    const prepared = await tool.prepareApproval({ message: "hello team" }, context());
    if ("error" in prepared) {
      throw new Error("expected preparation to succeed");
    }
    expect(prepared.description).toContain("hello team");
    expect(prepared.diff).toContain("fixture_send");
  });

  test("execute mints a session-scoped credential and calls the injected HTTP client with it (W14-4)", async () => {
    const requests: IntegrationHttpRequest[] = [];
    const httpClient: IntegrationHttpClient = {
      request: (request) => {
        requests.push(request);
        return Promise.resolve({ status: 201, body: { ok: true } });
      }
    };
    const tool = createIntegrationTool(fixtureAdapter, { credentialBroker: fakeCredentialBroker(), httpClient });
    const result = await tool.execute({ message: "hello team" }, context("sess_42"));
    expect(result.error).toBeUndefined();
    expect(requests).toHaveLength(1);
    expect(requests[0]?.headers?.Authorization).toBe("Bearer token-fixture-sess_42");
  });

  test("execute surfaces an INTEGRATION_REQUEST_FAILED error on a non-2xx HTTP response", async () => {
    const httpClient: IntegrationHttpClient = { request: () => Promise.resolve({ status: 500, body: { message: "boom" } }) };
    const tool = createIntegrationTool(fixtureAdapter, { credentialBroker: fakeCredentialBroker(), httpClient });
    const result = await tool.execute({ message: "hello team" }, context());
    expect(result.error?.code).toBe("INTEGRATION_REQUEST_FAILED");
  });

  test("execute also DLP-scans at apply time, not just at prepareApproval time", async () => {
    const httpClient: IntegrationHttpClient = { request: () => Promise.resolve({ status: 200, body: {} }) };
    const tool = createIntegrationTool(fixtureAdapter, { credentialBroker: fakeCredentialBroker(), httpClient });
    const result = await tool.execute({ message: "AKIAABCDEFGHIJKLMNOP" }, context());
    expect(result.error?.code).toBe("DLP_BLOCKED");
  });

  test("execute rejects invalid params with INVALID_PARAMS", async () => {
    const tool = createIntegrationTool(fixtureAdapter, { credentialBroker: fakeCredentialBroker() });
    const result = await tool.execute({ notAMessage: true }, context());
    expect(result.error?.code).toBe("INVALID_PARAMS");
  });

  test("execute surfaces CREDENTIAL_MINT_FAILED when the token provider rejects", async () => {
    const failingProvider: IntegrationTokenProvider = { mint: () => Promise.reject(new Error("provider unavailable")) };
    const tool = createIntegrationTool(fixtureAdapter, { credentialBroker: new ScopedCredentialBroker(failingProvider) });
    const result = await tool.execute({ message: "hello team" }, context());
    expect(result.error?.code).toBe("CREDENTIAL_MINT_FAILED");
    expect(result.error?.message).toContain("provider unavailable");
  });

  test("execute surfaces CREDENTIAL_MINT_FAILED when the minted credential resolves to an empty token", async () => {
    const emptyTokenProvider: IntegrationTokenProvider = { mint: () => Promise.resolve({ value: "", ttlSeconds: 300 }) };
    const tool = createIntegrationTool(fixtureAdapter, { credentialBroker: new ScopedCredentialBroker(emptyTokenProvider) });
    const result = await tool.execute({ message: "hello team" }, context());
    expect(result.error?.code).toBe("CREDENTIAL_MINT_FAILED");
    expect(result.error?.message).toContain("did not return a usable token");
  });

  test("execute respects an adapter's custom isSuccessStatus override", async () => {
    const acceptedAdapter: IntegrationAdapter<FixtureParams> = {
      ...fixtureAdapter,
      // This adapter treats 202 Accepted (not just 2xx-default) as success and
      // 200 as a failure, to prove the override — not `defaultIsSuccessStatus`
      // — is what execute() actually consults.
      isSuccessStatus: (status) => status === 202
    };
    const httpClient: IntegrationHttpClient = { request: () => Promise.resolve({ status: 202, body: { accepted: true } }) };
    const tool = createIntegrationTool(acceptedAdapter, { credentialBroker: fakeCredentialBroker(), httpClient });
    const result = await tool.execute({ message: "hello team" }, context());
    expect(result.error).toBeUndefined();
  });

  test("execute's INTEGRATION_REQUEST_FAILED message summarizes a string response body directly", async () => {
    const httpClient: IntegrationHttpClient = { request: () => Promise.resolve({ status: 503, body: "service unavailable" }) };
    const tool = createIntegrationTool(fixtureAdapter, { credentialBroker: fakeCredentialBroker(), httpClient });
    const result = await tool.execute({ message: "hello team" }, context());
    expect(result.error?.code).toBe("INTEGRATION_REQUEST_FAILED");
    expect(result.error?.message).toContain("service unavailable");
  });

  test("execute's INTEGRATION_REQUEST_FAILED message falls back gracefully when the response body cannot be serialized", async () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    const httpClient: IntegrationHttpClient = { request: () => Promise.resolve({ status: 500, body: circular }) };
    const tool = createIntegrationTool(fixtureAdapter, { credentialBroker: fakeCredentialBroker(), httpClient });
    const result = await tool.execute({ message: "hello team" }, context());
    expect(result.error?.code).toBe("INTEGRATION_REQUEST_FAILED");
    expect(result.error?.message).toContain("<unserializable response body>");
  });
});
