import type { TokenUsage } from "@archon/core";

export interface LLMMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
}

export interface LLMRequest {
  messages: LLMMessage[];
  model: string;
  maxTokens: number;
  temperature: number;
}

export interface GatewayContext {
  provider: string;
  traceId?: string;
}

export type LLMChunk = { type: "delta"; content: string } | { type: "usage"; usage: TokenUsage };

export interface LiteLLMGatewayOptions {
  endpoint: string;
  apiKey: string;
  fetch?: typeof fetch;
}

export class LiteLLMGateway {
  private readonly fetchImpl: typeof fetch;

  public constructor(private readonly options: LiteLLMGatewayOptions) {
    this.fetchImpl = options.fetch ?? fetch;
  }

  public async *complete(request: LLMRequest, context: GatewayContext): AsyncIterable<LLMChunk> {
    const response = await this.fetchImpl(`${this.options.endpoint}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.options.apiKey}`,
        "Content-Type": "application/json",
        ...(context.traceId ? { "X-Archon-Trace-Id": context.traceId } : {})
      },
      body: JSON.stringify({
        model: request.model,
        messages: request.messages,
        max_tokens: request.maxTokens,
        temperature: request.temperature,
        stream: true,
        stream_options: { include_usage: true }
      })
    });

    if (!response.ok) {
      throw new Error(`LiteLLM request failed with HTTP ${String(response.status)}`);
    }
    if (!response.body) {
      throw new Error("LiteLLM response did not include a stream body");
    }

    const decoder = new TextDecoder();
    let buffer = "";
    for await (const bytes of response.body) {
      buffer += decoder.decode(bytes, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        for (const chunk of parseSseLine(line.trim(), context.provider, request.model)) {
          yield chunk;
        }
      }
    }
    buffer += decoder.decode();
    if (buffer.trim().length > 0) {
      for (const chunk of parseSseLine(buffer.trim(), context.provider, request.model)) {
        yield chunk;
      }
    }
  }
}

export interface GatewayLike {
  complete(request: LLMRequest, context: GatewayContext): AsyncIterable<LLMChunk>;
}

export interface GatewayProvider {
  name: string;
  gateway: GatewayLike;
}

export interface RetryConfig {
  maxAttempts: number;
  baseMs: number;
  jitter: boolean;
}

export interface CircuitBreakerConfig {
  failureThreshold: number;
  cooldownMs: number;
}

export interface ResilientGatewayOptions {
  providers: GatewayProvider[];
  retry?: RetryConfig;
  circuitBreaker?: CircuitBreakerConfig;
  now?: () => Date;
  random?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export interface GatewayAttempt {
  provider: string;
  error: string;
}

/**
 * Thrown when every provider in the fallback chain is exhausted (all retries
 * failed, or every circuit breaker is open). Callers get a typed, catchable
 * error instead of a raw network exception or process crash (W5-5).
 */
export class GatewayUnavailableError extends Error {
  public constructor(public readonly attempts: GatewayAttempt[]) {
    super(`All configured model providers are unavailable: ${attempts.map((attempt) => `${attempt.provider} (${attempt.error})`).join(", ")}`);
    this.name = "GatewayUnavailableError";
  }
}

const DEFAULT_RETRY: RetryConfig = { maxAttempts: 3, baseMs: 200, jitter: true };
const DEFAULT_CIRCUIT_BREAKER: CircuitBreakerConfig = { failureThreshold: 5, cooldownMs: 30_000 };

/**
 * Wraps an ordered chain of model-gateway providers with retry (jittered
 * backoff), per-provider circuit breaking, and automatic failover (W5-5).
 *
 * Streaming caveat: failover and retry only apply before the first chunk of
 * a provider's response has been yielded to the caller. Once streaming has
 * begun for a provider, a mid-stream failure propagates directly — silently
 * retrying after partial output has already reached the caller would risk
 * duplicated or inconsistent content.
 */
export class ResilientGateway implements GatewayLike {
  private readonly retry: RetryConfig;
  private readonly breaker: CircuitBreakerConfig;
  private readonly now: () => Date;
  private readonly random: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly failureCounts = new Map<string, number>();
  private readonly openedAt = new Map<string, number>();

  public constructor(private readonly options: ResilientGatewayOptions) {
    this.retry = options.retry ?? DEFAULT_RETRY;
    this.breaker = options.circuitBreaker ?? DEFAULT_CIRCUIT_BREAKER;
    this.now = options.now ?? (() => new Date());
    this.random = options.random ?? Math.random;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  public async *complete(request: LLMRequest, context: GatewayContext): AsyncIterable<LLMChunk> {
    const attempts: GatewayAttempt[] = [];

    for (const provider of this.options.providers) {
      if (this.isCircuitOpen(provider.name)) {
        attempts.push({ provider: provider.name, error: "circuit open" });
        continue;
      }

      for (let attempt = 1; attempt <= this.retry.maxAttempts; attempt += 1) {
        const iterator = provider.gateway.complete(request, { ...context, provider: provider.name })[Symbol.asyncIterator]();
        let first: IteratorResult<LLMChunk>;
        try {
          first = await iterator.next();
        } catch (error) {
          attempts.push({ provider: provider.name, error: errorMessage(error) });
          this.recordFailure(provider.name);
          if (attempt < this.retry.maxAttempts) {
            await this.sleep(this.backoffMs(attempt));
          }
          continue;
        }

        this.recordSuccess(provider.name);
        if (!first.done) {
          yield first.value;
        }
        for (;;) {
          const next = await iterator.next();
          if (next.done) {
            break;
          }
          yield next.value;
        }
        return;
      }
    }

    throw new GatewayUnavailableError(attempts);
  }

  private isCircuitOpen(providerName: string): boolean {
    const openedAt = this.openedAt.get(providerName);
    if (openedAt === undefined) {
      return false;
    }
    if (this.now().getTime() - openedAt >= this.breaker.cooldownMs) {
      return false; // cooldown elapsed: allow a half-open trial call
    }
    return true;
  }

  private recordSuccess(providerName: string): void {
    this.failureCounts.set(providerName, 0);
    this.openedAt.delete(providerName);
  }

  private recordFailure(providerName: string): void {
    const count = (this.failureCounts.get(providerName) ?? 0) + 1;
    this.failureCounts.set(providerName, count);
    if (count >= this.breaker.failureThreshold) {
      this.openedAt.set(providerName, this.now().getTime());
    }
  }

  private backoffMs(attempt: number): number {
    const base = this.retry.baseMs * 2 ** (attempt - 1);
    if (!this.retry.jitter) {
      return base;
    }
    return base + Math.floor(this.random() * base);
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function parseSseLine(line: string, provider: string, model: string): LLMChunk[] {
  if (!line.startsWith("data:")) {
    return [];
  }
  const payload = line.slice("data:".length).trim();
  if (payload === "[DONE]") {
    return [];
  }
  const parsed = JSON.parse(payload) as {
    choices?: Array<{ delta?: { content?: string } }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number; cached_tokens?: number; cost_usd?: number };
  };
  const content = parsed.choices?.[0]?.delta?.content;
  const chunks: LLMChunk[] = [];
  if (typeof content === "string" && content.length > 0) {
    chunks.push({ type: "delta", content });
  }
  if (parsed.usage) {
    chunks.push({
      type: "usage",
      usage: {
        promptTokens: parsed.usage.prompt_tokens ?? 0,
        completionTokens: parsed.usage.completion_tokens ?? 0,
        cachedTokens: parsed.usage.cached_tokens ?? 0,
        costUsd: parsed.usage.cost_usd ?? 0,
        provider,
        model
      }
    });
  }
  return chunks;
}
