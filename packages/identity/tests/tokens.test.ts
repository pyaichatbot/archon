import { describe, expect, test } from "vitest";
import { SessionTokenIssuer } from "../src/tokens.js";

describe("SessionTokenIssuer (W13-4)", () => {
  test("issues an access token whose claims bind the session to the SSO identity (W13-1/P1-4)", () => {
    const issuer = new SessionTokenIssuer({ secret: "test-secret" });
    const session = issuer.issue({ sub: "user-1", role: "developer" });

    const result = issuer.verifyAccessToken(session.accessToken);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error("expected verification to succeed");
    }
    expect(result.claims.sub).toBe("user-1");
    expect(result.claims.role).toBe("developer");
  });

  test("rejects a token with a tampered signature", () => {
    const issuer = new SessionTokenIssuer({ secret: "test-secret" });
    const session = issuer.issue({ sub: "user-1", role: "developer" });
    const claims = session.accessToken.split(".")[0];
    if (!claims) {
      throw new Error("expected an encoded-claims segment");
    }
    const tampered = `${claims}.deadbeef`;

    const result = issuer.verifyAccessToken(tampered);
    expect(result).toEqual({ ok: false, error: "INVALID_SIGNATURE" });
  });

  test("rejects a token whose claims were tampered with even if resigned by a different secret", () => {
    const issuer = new SessionTokenIssuer({ secret: "test-secret" });
    const otherIssuer = new SessionTokenIssuer({ secret: "attacker-secret" });
    const forged = otherIssuer.issue({ sub: "user-1", role: "admin" });

    const result = issuer.verifyAccessToken(forged.accessToken);
    expect(result).toEqual({ ok: false, error: "INVALID_SIGNATURE" });
  });

  test("expired access token forces re-auth rather than silently passing", () => {
    let now = new Date("2026-01-01T00:00:00.000Z");
    const issuer = new SessionTokenIssuer({ secret: "test-secret", accessTtlSeconds: 60, now: () => now });
    const session = issuer.issue({ sub: "user-1", role: "developer" });

    now = new Date("2026-01-01T00:02:00.000Z");
    const result = issuer.verifyAccessToken(session.accessToken);
    expect(result).toEqual({ ok: false, error: "EXPIRED" });
  });

  test("refresh mints a new access token without widening role/scope beyond what was originally issued", () => {
    let now = new Date("2026-01-01T00:00:00.000Z");
    const issuer = new SessionTokenIssuer({ secret: "test-secret", accessTtlSeconds: 60, now: () => now });
    const session = issuer.issue({ sub: "user-1", role: "readonly" });

    now = new Date("2026-01-01T00:02:00.000Z");
    const refreshed = issuer.refresh(session.refreshToken);
    expect(refreshed.ok).toBe(true);
    if (!refreshed.ok) {
      throw new Error("expected refresh to succeed");
    }
    expect(refreshed.session.claims.role).toBe("readonly");
    expect(refreshed.session.claims.sub).toBe("user-1");

    const verified = issuer.verifyAccessToken(refreshed.session.accessToken);
    expect(verified.ok).toBe(true);
  });

  test("rotates the refresh token so the old one cannot be replayed", () => {
    const issuer = new SessionTokenIssuer({ secret: "test-secret" });
    const session = issuer.issue({ sub: "user-1", role: "developer" });

    const first = issuer.refresh(session.refreshToken);
    expect(first.ok).toBe(true);

    const replay = issuer.refresh(session.refreshToken);
    expect(replay).toEqual({ ok: false, error: "UNKNOWN_TOKEN" });
  });

  test("an expired refresh token cannot be used to mint a new session", () => {
    let now = new Date("2026-01-01T00:00:00.000Z");
    const issuer = new SessionTokenIssuer({ secret: "test-secret", refreshTtlSeconds: 60, now: () => now });
    const session = issuer.issue({ sub: "user-1", role: "developer" });

    now = new Date("2026-01-01T00:05:00.000Z");
    const result = issuer.refresh(session.refreshToken);
    expect(result).toEqual({ ok: false, error: "EXPIRED" });
  });

  test("revoke() invalidates a refresh token immediately (session end / logout)", () => {
    const issuer = new SessionTokenIssuer({ secret: "test-secret" });
    const session = issuer.issue({ sub: "user-1", role: "developer" });

    issuer.revoke(session.refreshToken);
    const result = issuer.refresh(session.refreshToken);
    expect(result).toEqual({ ok: false, error: "UNKNOWN_TOKEN" });
  });

  test("carries a distinct agentId alongside the user's sub when provided (W13-5)", () => {
    const issuer = new SessionTokenIssuer({ secret: "test-secret" });
    const session = issuer.issue({ sub: "user-1", role: "developer", agentId: "agent-coding-v1" });
    const result = issuer.verifyAccessToken(session.accessToken);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error("expected verification to succeed");
    }
    expect(result.claims.agentId).toBe("agent-coding-v1");
    expect(result.claims.sub).toBe("user-1");
  });
});
