import { describe, expect, it, vi } from "vitest";

const redisState = {
  connected: false,
  values: new Map<string, string>()
};

vi.mock("redis", () => ({
  createClient: () => ({
    connect: async () => {
      await Promise.resolve();
      redisState.connected = true;
    },
    get: async (key: string) => {
      await Promise.resolve();
      return redisState.values.get(key) ?? null;
    },
    set: async (key: string, value: string, options: { EX?: number }) => {
      await Promise.resolve();
      redisState.values.set(key, `${value}:${String(options.EX ?? 0)}`);
      return "OK";
    }
  })
}));

describe("server runtime wiring helpers (W15/W16)", () => {
  it("creates no policy cache when REDIS_URL is absent", async () => {
    const { createPolicyCache } = await import("../src/index.js");

    await expect(createPolicyCache(undefined)).resolves.toBeUndefined();
  });

  it("creates a Redis-backed policy cache when REDIS_URL is configured", async () => {
    const { createPolicyCache } = await import("../src/index.js");

    const cache = await createPolicyCache("redis://cache.example:6379");
    await cache?.setPolicyBundle("policy:a", "bundle-a");

    expect(redisState.connected).toBe(true);
    await expect(cache?.getPolicyBundle("policy:a")).resolves.toBe("bundle-a:300");
  });

  it("builds no webhook sinks until public URL and signing secret are configured", async () => {
    const { buildNotificationSinks } = await import("../src/index.js");

    expect(buildNotificationSinks({ SLACK_APPROVAL_WEBHOOK_URL: "https://hooks.example/slack" })).toEqual([]);
  });

  it("builds Slack and Teams webhook sinks from environment", async () => {
    const { buildNotificationSinks } = await import("../src/index.js");

    const sinks = buildNotificationSinks({
      ARCHON_PUBLIC_URL: "https://archon.example.com",
      ARCHON_WEBHOOK_SIGNING_SECRET: "secret",
      SLACK_APPROVAL_WEBHOOK_URL: "https://hooks.example/slack",
      TEAMS_APPROVAL_WEBHOOK_URL: "https://hooks.example/teams"
    });

    expect(sinks).toHaveLength(2);
  });
});
