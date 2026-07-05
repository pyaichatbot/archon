import { ScopedCredentialBroker, type IntegrationTokenProvider } from "@archon/secrets";
import { describe, expect, test } from "vitest";
import { createIntegrationTool, ToolRegistry, ToolRouterError, type IntegrationAdapter } from "../src/index.js";

interface FixtureParams {
  message: string;
}

function isFixtureParams(value: unknown): value is FixtureParams {
  return typeof value === "object" && value !== null && typeof (value as { message?: unknown }).message === "string";
}

const fixtureAdapter: IntegrationAdapter<FixtureParams> = {
  toolName: "fixture_notify",
  namespace: "fixture",
  description: "Sends a fixture notification.",
  isParams: isFixtureParams,
  invalidParamsMessage: "fixture_notify requires a string message.",
  extractContentForDlp: (params) => params.message,
  describeAction: (params) => `Notify: ${params.message}`,
  buildRequest: (params, token) => ({
    method: "POST",
    url: "https://fixture.example.test/notify",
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

function context() {
  const events: unknown[] = [];
  return {
    sessionId: "sess_1",
    userId: "user-1",
    workdir: "/tmp",
    auditEmitter: {
      emit: (event: unknown) => {
        events.push(event);
        return Promise.resolve();
      }
    },
    events
  };
}

/**
 * W14-1a/b/c/d/e/f (P0-4): every integration tool is ring 2 and MUST pass
 * through the approval gate, structurally — not merely because a policy
 * bundle happens to be configured with `require_approval` for it. This
 * proves the invariant through `ToolRegistry.execute`, the real dispatch
 * path, rather than by calling `tool.execute()` directly (which bypasses
 * policy/approval entirely and would pass even if the registry had no such
 * guarantee at all).
 */
describe("ring-2 integration tools cannot bypass the approval gate, even when policy says allow (P0-4)", () => {
  test("a ring-2 integration tool is NOT executed on a bare 'allow' policy decision without going through approval", async () => {
    const httpCalls: unknown[] = [];
    const tool = createIntegrationTool(fixtureAdapter, {
      credentialBroker: fakeCredentialBroker(),
      httpClient: {
        request: (request) => {
          httpCalls.push(request);
          return Promise.resolve({ status: 200, body: {} });
        }
      }
    });
    const allowPolicy = {
      evaluate: () => ({
        id: "pd_allow",
        decision: "allow" as const,
        matchedRuleId: "allow-all",
        reason: "test policy allows everything, including ring-2 integrations",
        severity: "info" as const,
        latencyMicros: 1
      })
    };
    // No approvalGate injected: any action that is correctly routed through
    // the approval path will time out (deny) rather than silently execute.
    const registry = new ToolRegistry([tool], allowPolicy);
    const ctx = context();

    const result = await registry.execute(tool.name, { message: "hello" }, ctx);

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error("a ring-2 integration tool executed despite policy 'allow' with no approval decision");
    }
    expect(result.error).toBeInstanceOf(ToolRouterError);
    expect(result.error).toMatchObject({ code: "APPROVAL_TIMEOUT" });
    expect(httpCalls).toHaveLength(0);
    expect(ctx.events).toContainEqual(expect.objectContaining({ eventType: "approval_requested" }));
  });
});
