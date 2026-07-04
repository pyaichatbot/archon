import { describe, expect, test } from "vitest";
import { GatewayUnavailableError, ResilientGateway, type GatewayLike } from "../src/index.js";
import type { LLMChunk, LLMRequest } from "../src/index.js";

const request: LLMRequest = {
  messages: [{ role: "user", content: "hello" }],
  model: "claude-test",
  maxTokens: 32,
  temperature: 0
};

function countingGateway(behavior: () => AsyncIterable<LLMChunk>): { gateway: GatewayLike; calls: number[] } {
  const calls: number[] = [];
  let callIndex = 0;
  return {
    calls,
    gateway: {
      complete: () => {
        callIndex += 1;
        calls.push(callIndex);
        return behavior();
      }
    }
  };
}

function failsImmediately(message: string): AsyncIterable<LLMChunk> {
  return {
    [Symbol.asyncIterator]() {
      return {
        next: () => Promise.reject(new Error(message))
      };
    }
  };
}

async function* succeeds(content: string): AsyncGenerator<LLMChunk> {
  await Promise.resolve();
  yield { type: "delta", content };
}

async function collect(gateway: ResilientGateway): Promise<LLMChunk[]> {
  const chunks: LLMChunk[] = [];
  for await (const chunk of gateway.complete(request, { provider: "anthropic" })) {
    chunks.push(chunk);
  }
  return chunks;
}

describe("ResilientGateway", () => {
  test("fails over to the next provider when the primary fails before any chunk is produced", async () => {
    const primary = countingGateway(() => failsImmediately("primary down"));
    const secondary = countingGateway(() => succeeds("from secondary"));
    const gateway = new ResilientGateway({
      providers: [
        { name: "primary", gateway: primary.gateway },
        { name: "secondary", gateway: secondary.gateway }
      ],
      retry: { maxAttempts: 1, baseMs: 10, jitter: false },
      sleep: () => Promise.resolve()
    });

    const chunks = await collect(gateway);

    expect(chunks).toEqual([{ type: "delta", content: "from secondary" }]);
    expect(primary.calls).toHaveLength(1);
    expect(secondary.calls).toHaveLength(1);
  });

  test("retries the same provider with backoff before falling back", async () => {
    const sleeps: number[] = [];
    let attempt = 0;
    const provider: GatewayLike = {
      complete: () => {
        attempt += 1;
        return attempt === 1 ? failsImmediately("transient") : succeeds("recovered");
      }
    };
    const gateway = new ResilientGateway({
      providers: [{ name: "primary", gateway: provider }],
      retry: { maxAttempts: 2, baseMs: 50, jitter: false },
      sleep: (ms) => {
        sleeps.push(ms);
        return Promise.resolve();
      }
    });

    const chunks = await collect(gateway);

    expect(chunks).toEqual([{ type: "delta", content: "recovered" }]);
    expect(sleeps).toEqual([50]);
  });

  test("applies jitter to backoff when enabled", async () => {
    const sleeps: number[] = [];
    let attempt = 0;
    const provider: GatewayLike = {
      complete: () => {
        attempt += 1;
        return attempt === 1 ? failsImmediately("transient") : succeeds("recovered");
      }
    };
    const gateway = new ResilientGateway({
      providers: [{ name: "primary", gateway: provider }],
      retry: { maxAttempts: 2, baseMs: 100, jitter: true },
      random: () => 0.5,
      sleep: (ms) => {
        sleeps.push(ms);
        return Promise.resolve();
      }
    });

    await collect(gateway);

    expect(sleeps).toEqual([150]);
  });

  test("opens the circuit after consecutive failures and skips the provider without calling it", async () => {
    const primary = countingGateway(() => failsImmediately("down"));
    const secondary = countingGateway(() => succeeds("fallback"));
    const gateway = new ResilientGateway({
      providers: [
        { name: "primary", gateway: primary.gateway },
        { name: "secondary", gateway: secondary.gateway }
      ],
      retry: { maxAttempts: 1, baseMs: 1, jitter: false },
      circuitBreaker: { failureThreshold: 2, cooldownMs: 60_000 },
      sleep: () => Promise.resolve()
    });

    await collect(gateway); // failure 1 for primary
    await collect(gateway); // failure 2 for primary -> breaker opens
    primary.calls.length = 0;
    secondary.calls.length = 0;

    await collect(gateway); // breaker open: primary must not be called

    expect(primary.calls).toHaveLength(0);
    expect(secondary.calls).toHaveLength(1);
  });

  test("half-opens the circuit after the cooldown elapses and retries the provider", async () => {
    let now = 0;
    const primary = countingGateway(() => failsImmediately("down"));
    const gateway = new ResilientGateway({
      providers: [{ name: "primary", gateway: primary.gateway }],
      retry: { maxAttempts: 1, baseMs: 1, jitter: false },
      circuitBreaker: { failureThreshold: 1, cooldownMs: 1_000 },
      now: () => new Date(now),
      sleep: () => Promise.resolve()
    });

    await expect(collect(gateway)).rejects.toBeInstanceOf(GatewayUnavailableError); // opens breaker
    primary.calls.length = 0;

    await expect(collect(gateway)).rejects.toBeInstanceOf(GatewayUnavailableError);
    expect(primary.calls).toHaveLength(0); // still within cooldown, skipped entirely

    now += 1_001;
    primary.calls.length = 0;
    await expect(collect(gateway)).rejects.toBeInstanceOf(GatewayUnavailableError);
    expect(primary.calls).toHaveLength(1); // half-open trial call was made
  });

  test("throws a safe, typed error instead of crashing when every provider is exhausted", async () => {
    const primary = countingGateway(() => failsImmediately("primary down"));
    const secondary = countingGateway(() => failsImmediately("secondary down"));
    const gateway = new ResilientGateway({
      providers: [
        { name: "primary", gateway: primary.gateway },
        { name: "secondary", gateway: secondary.gateway }
      ],
      retry: { maxAttempts: 1, baseMs: 1, jitter: false },
      sleep: () => Promise.resolve()
    });

    await expect(collect(gateway)).rejects.toBeInstanceOf(GatewayUnavailableError);
    try {
      await collect(gateway);
      throw new Error("expected rejection");
    } catch (error) {
      expect(error).toBeInstanceOf(GatewayUnavailableError);
      const unavailable = error as GatewayUnavailableError;
      expect(unavailable.attempts.map((attempt) => attempt.provider)).toEqual(["primary", "secondary"]);
    }
  });
});
