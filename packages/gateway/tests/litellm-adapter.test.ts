import { describe, expect, test } from "vitest";
import { LiteLLMGateway } from "../src/index.js";

describe("LiteLLMGateway", () => {
  test("normalizes streamed LiteLLM chunks and token usage", async () => {
    const gateway = new LiteLLMGateway({
      endpoint: "https://litellm.example.test",
      apiKey: "test",
      fetch: () =>
        Promise.resolve(new Response(
          [
            'data: {"choices":[{"delta":{"content":"hel"}}]}\n\n',
            'data: {"choices":[{"delta":{"content":"lo"}}],"usage":{"prompt_tokens":3,"completion_tokens":2}}\n\n',
            "data: [DONE]\n\n"
          ].join(""),
          { status: 200 }
        ))
    });

    const chunks = [];
    for await (const chunk of gateway.complete(
      {
        messages: [{ role: "user", content: "say hello" }],
        model: "claude-test",
        maxTokens: 32,
        temperature: 0
      },
      {
        provider: "anthropic",
        traceId: "trace-1"
      }
    )) {
      chunks.push(chunk);
    }

    expect(chunks).toEqual([
      { type: "delta", content: "hel" },
      { type: "delta", content: "lo" },
      {
        type: "usage",
        usage: {
          promptTokens: 3,
          completionTokens: 2,
          cachedTokens: 0,
          costUsd: 0,
          provider: "anthropic",
          model: "claude-test"
        }
      }
    ]);
  });

  test("sends provider-neutral LiteLLM request body from config", async () => {
    const requests: Array<{ url: string; init: RequestInit }> = [];
    const gateway = new LiteLLMGateway({
      endpoint: "https://litellm.example.test",
      apiKey: "test",
      fetch: (url, init) => {
        const requestUrl = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
        requests.push({ url: requestUrl, init: init ?? {} });
        return Promise.resolve(new Response("data: [DONE]\n\n", { status: 200 }));
      }
    });

    for await (const chunk of gateway.complete(
      {
        messages: [{ role: "user", content: "read README" }],
        model: "claude-test",
        maxTokens: 128,
        temperature: 0.2
      },
      { provider: "anthropic", traceId: "trace-1" }
    )) {
      void chunk;
      // consume stream
    }

    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      url: "https://litellm.example.test/chat/completions"
    });
    expect(requests[0]?.init.headers).toMatchObject({
      Authorization: "Bearer test",
      "X-Archon-Trace-Id": "trace-1"
    });
    const body = requests[0]?.init.body;
    if (typeof body !== "string") {
      throw new Error("expected JSON request body");
    }
    expect(JSON.parse(body)).toEqual({
      model: "claude-test",
      messages: [{ role: "user", content: "read README" }],
      max_tokens: 128,
      temperature: 0.2,
      stream: true,
      stream_options: { include_usage: true }
    });
  });

  test("throws a typed message on non-2xx LiteLLM responses", async () => {
    const gateway = new LiteLLMGateway({
      endpoint: "https://litellm.example.test",
      apiKey: "test",
      fetch: () => Promise.resolve(new Response("nope", { status: 503 }))
    });

    const stream = gateway.complete(
      {
        messages: [{ role: "user", content: "hello" }],
        model: "claude-test",
        maxTokens: 32,
        temperature: 0
      },
      { provider: "anthropic" }
    );

    await expect(async () => {
      for await (const chunk of stream) {
        void chunk;
        // consume stream
      }
    }).rejects.toThrow("LiteLLM request failed with HTTP 503");
  });

  test("throws when LiteLLM returns no stream body", async () => {
    const gateway = new LiteLLMGateway({
      endpoint: "https://litellm.example.test",
      apiKey: "test",
      fetch: () => Promise.resolve(new Response(null, { status: 200 }))
    });

    const stream = gateway.complete(
      {
        messages: [{ role: "user", content: "hello" }],
        model: "claude-test",
        maxTokens: 32,
        temperature: 0
      },
      { provider: "anthropic" }
    );

    await expect(async () => {
      for await (const chunk of stream) {
        void chunk;
      }
    }).rejects.toThrow("LiteLLM response did not include a stream body");
  });
});
