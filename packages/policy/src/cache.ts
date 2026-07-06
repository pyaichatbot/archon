export interface PolicyCacheClient {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, mode: "EX", seconds: number): Promise<unknown>;
}

export class RedisPolicyCache {
  public constructor(
    private readonly client: PolicyCacheClient,
    private readonly ttlSeconds = 300
  ) {}

  public async getPolicyBundle(key: string): Promise<string | undefined> {
    return (await this.client.get(key)) ?? undefined;
  }

  public async setPolicyBundle(key: string, bundle: string): Promise<void> {
    await this.client.set(key, bundle, "EX", this.ttlSeconds);
  }
}
