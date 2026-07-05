import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Role } from "./roles.js";

export interface AccessTokenClaims {
  sub: string;
  role: Role;
  agentId?: string;
  iat: number;
  exp: number;
}

export interface IssuedSession {
  accessToken: string;
  refreshToken: string;
  expiresAt: Date;
  claims: AccessTokenClaims;
}

export type VerifyResult = { ok: true; claims: AccessTokenClaims } | { ok: false; error: "MALFORMED" | "INVALID_SIGNATURE" | "EXPIRED" };
export type RefreshResult = { ok: true; session: IssuedSession } | { ok: false; error: "UNKNOWN_TOKEN" | "EXPIRED" };

export interface IssueInput {
  sub: string;
  role: Role;
  agentId?: string;
}

export interface SessionTokenIssuerOptions {
  secret: string;
  accessTtlSeconds?: number;
  refreshTtlSeconds?: number;
  now?: () => Date;
}

interface RefreshEntry {
  sub: string;
  role: Role;
  agentId: string | undefined;
  expiresAt: Date;
}

const DEFAULT_ACCESS_TTL_SECONDS = 15 * 60;
const DEFAULT_REFRESH_TTL_SECONDS = 24 * 60 * 60;

/**
 * Mints and verifies short-lived session tokens bound to an SSO identity
 * (W13-1/W13-4). Deliberately dependency-free (HMAC-SHA256 over a compact
 * JSON payload) rather than pulling in a JWT library, matching this repo's
 * existing pattern of hand-rolled, fully-owned crypto primitives (see
 * Ed25519Signer in @archon/audit). Refresh tokens are opaque, single-use
 * (rotated on every refresh), and resolve to a server-held record of the
 * original `sub`/`role`/`agentId` — the client can never supply or widen
 * those claims through a refresh call.
 */
export class SessionTokenIssuer {
  private readonly secret: string;
  private readonly accessTtlSeconds: number;
  private readonly refreshTtlSeconds: number;
  private readonly now: () => Date;
  private readonly refreshTokens = new Map<string, RefreshEntry>();

  public constructor(options: SessionTokenIssuerOptions) {
    this.secret = options.secret;
    this.accessTtlSeconds = options.accessTtlSeconds ?? DEFAULT_ACCESS_TTL_SECONDS;
    this.refreshTtlSeconds = options.refreshTtlSeconds ?? DEFAULT_REFRESH_TTL_SECONDS;
    this.now = options.now ?? (() => new Date());
  }

  public issue(input: IssueInput): IssuedSession {
    const issuedAt = this.now();
    const claims: AccessTokenClaims = {
      sub: input.sub,
      role: input.role,
      ...(input.agentId ? { agentId: input.agentId } : {}),
      iat: Math.floor(issuedAt.getTime() / 1000),
      exp: Math.floor(issuedAt.getTime() / 1000) + this.accessTtlSeconds
    };
    const refreshToken = randomBytes(32).toString("hex");
    this.refreshTokens.set(refreshToken, {
      sub: input.sub,
      role: input.role,
      agentId: input.agentId,
      expiresAt: new Date(issuedAt.getTime() + this.refreshTtlSeconds * 1000)
    });
    return {
      accessToken: this.sign(claims),
      refreshToken,
      expiresAt: new Date(claims.exp * 1000),
      claims
    };
  }

  public verifyAccessToken(token: string): VerifyResult {
    const parts = token.split(".");
    const encodedClaims = parts[0];
    const signatureHex = parts[1];
    if (parts.length !== 2 || !encodedClaims || !signatureHex) {
      return { ok: false, error: "MALFORMED" };
    }
    const expectedSignature = this.hmac(encodedClaims);
    if (!constantTimeEqualHex(expectedSignature, signatureHex)) {
      return { ok: false, error: "INVALID_SIGNATURE" };
    }
    let claims: AccessTokenClaims;
    try {
      claims = JSON.parse(Buffer.from(encodedClaims, "base64url").toString("utf8")) as AccessTokenClaims;
    } catch {
      return { ok: false, error: "MALFORMED" };
    }
    if (Math.floor(this.now().getTime() / 1000) >= claims.exp) {
      return { ok: false, error: "EXPIRED" };
    }
    return { ok: true, claims };
  }

  public refresh(refreshToken: string): RefreshResult {
    const entry = this.refreshTokens.get(refreshToken);
    if (!entry) {
      return { ok: false, error: "UNKNOWN_TOKEN" };
    }
    // Single-use: remove immediately so a replay (even before the expiry
    // check below) can never succeed twice.
    this.refreshTokens.delete(refreshToken);
    if (this.now().getTime() >= entry.expiresAt.getTime()) {
      return { ok: false, error: "EXPIRED" };
    }
    const session = this.issue({ sub: entry.sub, role: entry.role, ...(entry.agentId ? { agentId: entry.agentId } : {}) });
    return { ok: true, session };
  }

  public revoke(refreshToken: string): void {
    this.refreshTokens.delete(refreshToken);
  }

  private sign(claims: AccessTokenClaims): string {
    const encodedClaims = Buffer.from(JSON.stringify(claims), "utf8").toString("base64url");
    return `${encodedClaims}.${this.hmac(encodedClaims)}`;
  }

  private hmac(encodedClaims: string): string {
    return createHmac("sha256", this.secret).update(encodedClaims).digest("hex");
  }
}

function constantTimeEqualHex(expectedHex: string, actualHex: string): boolean {
  const expected = Buffer.from(expectedHex, "hex");
  const actual = Buffer.from(actualHex, "hex");
  if (expected.length !== actual.length) {
    return false;
  }
  return timingSafeEqual(expected, actual);
}
