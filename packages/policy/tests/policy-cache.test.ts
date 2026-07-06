import { describe, expect, it } from "vitest";
import { RedisPolicyCache, type PolicyCacheClient } from "../src/index.js";

class FakeRedis implements PolicyCacheClient {
  public readonly writes: Array<{ key: string; value: string; mode: "EX"; seconds: number }> = [];
  private readonly values = new Map<string, string>();

  public async get(key: string): Promise<string | null> {
    await Promise.resolve();
    return this.values.get(key) ?? null;
  }

  public async set(key: string, value: string, mode: "EX", seconds: number): Promise<unknown> {
    await Promise.resolve();
    this.writes.push({ key, value, mode, seconds });
    this.values.set(key, value);
    return "OK";
  }
}

describe("Redis policy cache (W16-3)", () => {
  it("stores and reads policy bundles through a Redis-compatible TTL API", async () => {
    const redis = new FakeRedis();
    const cache = new RedisPolicyCache(redis, 60);

    await expect(cache.getPolicyBundle("policy:tenant-a")).resolves.toBeUndefined();
    await cache.setPolicyBundle("policy:tenant-a", "signed-policy-bundle");

    await expect(cache.getPolicyBundle("policy:tenant-a")).resolves.toBe("signed-policy-bundle");
    expect(redis.writes).toEqual([{ key: "policy:tenant-a", value: "signed-policy-bundle", mode: "EX", seconds: 60 }]);
  });
});
