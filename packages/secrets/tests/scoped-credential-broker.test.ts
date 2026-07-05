import { describe, expect, test, vi } from "vitest";
import { ScopedCredentialBroker, startCredentialSweep, type IntegrationTokenProvider } from "../src/scopedCredentialBroker.js";

function fakeProvider(overrides: Partial<IntegrationTokenProvider> = {}): IntegrationTokenProvider {
  let calls = 0;
  return {
    mint: (namespace, sessionId) => {
      calls += 1;
      return Promise.resolve({ value: `token-${namespace}-${sessionId}-${String(calls)}`, ttlSeconds: 300 });
    },
    ...overrides
  };
}

describe("ScopedCredentialBroker (W14-4)", () => {
  test("mints a session-scoped, time-boxed credential and injects it without ever returning the raw value", async () => {
    const broker = new ScopedCredentialBroker(fakeProvider());
    const minted = await broker.mint("github", { sessionId: "sess_1" });
    expect(minted.ttlSeconds).toBe(300);
    expect(minted.handle).toContain("github");
    expect(JSON.stringify(minted)).not.toContain("token-github");

    const env: Record<string, string> = {};
    await broker.injectInto(minted.handle, { sessionId: "sess_1" }, env);
    expect(env[minted.envVar]).toBe("token-github-sess_1-1");
  });

  test("rejects injection from a different session than the one the credential was minted for", async () => {
    const broker = new ScopedCredentialBroker(fakeProvider());
    const minted = await broker.mint("jira", { sessionId: "sess_1" });
    await expect(broker.injectInto(minted.handle, { sessionId: "sess_2" }, {})).rejects.toMatchObject({
      code: "SECRET_SESSION_MISMATCH"
    });
  });

  test("expires the credential after its TTL even without an explicit revoke", async () => {
    let now = new Date("2026-01-01T00:00:00.000Z");
    const broker = new ScopedCredentialBroker(fakeProvider(), { now: () => now });
    const minted = await broker.mint("slack", { sessionId: "sess_1" });

    now = new Date("2026-01-01T00:10:00.000Z");
    await expect(broker.injectInto(minted.handle, { sessionId: "sess_1" }, {})).rejects.toMatchObject({
      code: "SECRET_EXPIRED"
    });
  });

  test("revokeSession invalidates every credential minted for that session immediately, before TTL expiry (W14-4)", async () => {
    const broker = new ScopedCredentialBroker(fakeProvider());
    const first = await broker.mint("github", { sessionId: "sess_1" });
    const second = await broker.mint("jira", { sessionId: "sess_1" });
    const other = await broker.mint("github", { sessionId: "sess_other" });

    const revokedCount = broker.revokeSession("sess_1");
    expect(revokedCount).toBe(2);

    await expect(broker.injectInto(first.handle, { sessionId: "sess_1" }, {})).rejects.toMatchObject({ code: "SECRET_NOT_FOUND" });
    await expect(broker.injectInto(second.handle, { sessionId: "sess_1" }, {})).rejects.toMatchObject({ code: "SECRET_NOT_FOUND" });
    // Unaffected: a different session's credential is untouched.
    await expect(broker.injectInto(other.handle, { sessionId: "sess_other" }, {})).resolves.toBeDefined();
  });

  test("sweepExpired reclaims credentials from crashed sessions that never called revokeSession", async () => {
    let now = new Date("2026-01-01T00:00:00.000Z");
    const broker = new ScopedCredentialBroker(fakeProvider(), { now: () => now });
    const minted = await broker.mint("github", { sessionId: "sess_crashed", ttlSeconds: 60 });

    now = new Date("2026-01-01T00:05:00.000Z");
    const swept = broker.sweepExpired();
    expect(swept).toBe(1);

    await expect(broker.injectInto(minted.handle, { sessionId: "sess_crashed" }, {})).rejects.toMatchObject({
      code: "SECRET_NOT_FOUND"
    });
  });

  test("mint() honors a caller-specified TTL shorter than the provider's default", async () => {
    const broker = new ScopedCredentialBroker(fakeProvider());
    const minted = await broker.mint("github", { sessionId: "sess_1", ttlSeconds: 30 });
    expect(minted.ttlSeconds).toBe(30);
  });
});

describe("startCredentialSweep (W14-4: reconciliation sweep for crashed sessions)", () => {
  test("schedules sweepExpired on the given interval and stop() clears it", () => {
    const broker = new ScopedCredentialBroker(fakeProvider());
    const sweepSpy = vi.spyOn(broker, "sweepExpired");
    let scheduledCallback: (() => void) | undefined;
    let clearedHandle: unknown;
    const fakeSetInterval = vi.fn((callback: () => void) => {
      scheduledCallback = callback;
      return "fake-timer-handle" as unknown as ReturnType<typeof setInterval>;
    });
    const fakeClearInterval = vi.fn((handle: unknown) => {
      clearedHandle = handle;
    });

    const handle = startCredentialSweep(broker, {
      intervalMs: 60_000,
      setIntervalFn: fakeSetInterval as unknown as typeof setInterval,
      clearIntervalFn: fakeClearInterval as unknown as typeof clearInterval
    });

    expect(fakeSetInterval).toHaveBeenCalledWith(expect.any(Function), 60_000);
    scheduledCallback?.();
    expect(sweepSpy).toHaveBeenCalledTimes(1);

    handle.stop();
    expect(fakeClearInterval).toHaveBeenCalledTimes(1);
    expect(clearedHandle).toBe("fake-timer-handle");
  });
});
