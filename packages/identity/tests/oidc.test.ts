import { describe, expect, test } from "vitest";
import { FakeOidcClient, mapGroupsToRole } from "../src/oidc.js";

describe("OidcClientPort (W13-1)", () => {
  test("getAuthorizationUrl embeds the CSRF state and exchangeCode validates it", async () => {
    const client = new FakeOidcClient({ "code-1": { sub: "user-1", email: "user-1@example.com", groups: ["engineering"] } });
    const url = client.getAuthorizationUrl("state-abc");
    expect(url).toContain("state=state-abc");

    const result = await client.exchangeCode("code-1", "state-abc");
    expect(result.identity.sub).toBe("user-1");
  });

  test("rejects a code presented against a state that was never issued (CSRF)", async () => {
    const client = new FakeOidcClient({ "code-1": { sub: "user-1" } });
    await expect(client.exchangeCode("code-1", "never-issued-state")).rejects.toThrow(/state/i);
  });

  test("rejects reuse of the same state (single-use)", async () => {
    const client = new FakeOidcClient({ "code-1": { sub: "user-1" }, "code-2": { sub: "user-1" } });
    const state = client.getAuthorizationUrl("state-once");
    const stateParam = new URL(state).searchParams.get("state") ?? "";
    await client.exchangeCode("code-1", stateParam);
    await expect(client.exchangeCode("code-2", stateParam)).rejects.toThrow(/state/i);
  });

  test("rejects an unknown authorization code", async () => {
    const client = new FakeOidcClient({});
    client.getAuthorizationUrl("state-xyz");
    await expect(client.exchangeCode("bogus-code", "state-xyz")).rejects.toThrow(/code/i);
  });
});

describe("mapGroupsToRole", () => {
  test("maps the first matching IdP group to an Archon role", () => {
    const role = mapGroupsToRole(["some-other-group", "archon-admins"], { "archon-admins": "admin", "archon-leads": "lead" }, "readonly");
    expect(role).toBe("admin");
  });

  test("falls back to the default role when no group matches", () => {
    const role = mapGroupsToRole(["unrelated"], { "archon-admins": "admin" }, "readonly");
    expect(role).toBe("readonly");
  });

  test("falls back to the default role when there are no groups at all", () => {
    expect(mapGroupsToRole(undefined, { "archon-admins": "admin" }, "developer")).toBe("developer");
  });
});
