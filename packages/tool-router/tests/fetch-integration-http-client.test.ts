import { afterEach, describe, expect, test, vi } from "vitest";
import { fetchIntegrationHttpClient } from "../src/integrations.js";

/**
 * `fetchIntegrationHttpClient` (the production `IntegrationHttpClient`) is
 * deliberately bypassed by every integration adapter's own tests in favor of
 * an injected fake — that's the whole point of `IntegrationHttpClient` being
 * injectable. This file is what actually exercises the real `fetch` wrapper
 * itself, so the wrapper's own JSON-parse/fallback/header-merge behavior is
 * covered by something.
 */
describe("fetchIntegrationHttpClient (the real fetch-backed IntegrationHttpClient)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("sends method/headers/JSON body and parses a JSON response", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    vi.stubGlobal(
      "fetch",
      (url: string, init: RequestInit) => {
        calls.push({ url, init });
        return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 201 }));
      }
    );

    const response = await fetchIntegrationHttpClient.request({
      method: "POST",
      url: "https://example.test/widgets",
      headers: { Authorization: "Bearer t" },
      body: { name: "widget" }
    });

    expect(response).toEqual({ status: 201, body: { ok: true } });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://example.test/widgets");
    expect(calls[0]?.init.method).toBe("POST");
    expect(calls[0]?.init.headers).toMatchObject({ "content-type": "application/json", Authorization: "Bearer t" });
    expect(calls[0]?.init.body).toBe(JSON.stringify({ name: "widget" }));
  });

  test("omits the request body entirely when the adapter provides none", async () => {
    let capturedInit: RequestInit | undefined;
    vi.stubGlobal("fetch", (_url: string, init: RequestInit) => {
      capturedInit = init;
      return Promise.resolve(new Response("{}", { status: 200 }));
    });

    await fetchIntegrationHttpClient.request({ method: "GET", url: "https://example.test/widgets" });

    expect(capturedInit?.body).toBeUndefined();
  });

  test("falls back to the raw text body when the response is not valid JSON", async () => {
    vi.stubGlobal("fetch", () => Promise.resolve(new Response("not json", { status: 200 })));

    const response = await fetchIntegrationHttpClient.request({ method: "GET", url: "https://example.test/widgets" });

    expect(response).toEqual({ status: 200, body: "not json" });
  });

  test("returns an empty object body for an empty response", async () => {
    // Status 200 with an empty body — 204/205/304 are null-body statuses that
    // the platform `Response` constructor itself rejects if given any body
    // argument, so this exercises the same "empty text" branch validly.
    vi.stubGlobal("fetch", () => Promise.resolve(new Response("", { status: 200 })));

    const response = await fetchIntegrationHttpClient.request({ method: "DELETE", url: "https://example.test/widgets/1" });

    expect(response).toEqual({ status: 200, body: {} });
  });
});
