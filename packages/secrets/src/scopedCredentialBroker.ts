import type { InjectedSecret, SecretBroker, SecretContext } from "./index.js";

export interface MintedCredential {
  handle: string;
  envVar: string;
  ttlSeconds: number;
  expiresAt: Date;
}

/**
 * Provider adapter that actually talks to an integration's identity system
 * (GitHub App installation tokens, a Jira OAuth token endpoint, Slack OAuth,
 * etc.) to mint a short-lived, scoped token. Kept separate from the broker so
 * the broker's TTL/session/revocation bookkeeping is identical regardless of
 * which integration is asking (W14-4).
 */
export interface IntegrationTokenProvider {
  mint(namespace: string, sessionId: string): Promise<{ value: string; ttlSeconds: number }>;
}

export interface MintOptions {
  sessionId: string;
  ttlSeconds?: number;
}

export class SecretSessionMismatchError extends Error {
  public readonly code = "SECRET_SESSION_MISMATCH";
  public constructor(public readonly handle: string) {
    super(`Credential ${handle} was minted for a different session.`);
    this.name = "SecretSessionMismatchError";
  }
}

export class SecretExpiredError extends Error {
  public readonly code = "SECRET_EXPIRED";
  public constructor(public readonly handle: string) {
    super(`Credential ${handle} has expired.`);
    this.name = "SecretExpiredError";
  }
}

class ScopedSecretNotFoundError extends Error {
  public readonly code = "SECRET_NOT_FOUND";
  public constructor(public readonly handle: string) {
    super(`Unknown or revoked credential handle: ${handle}`);
    this.name = "SecretNotFoundError";
  }
}

interface MintedRecord {
  namespace: string;
  sessionId: string;
  value: string;
  ttlSeconds: number;
  mintedAt: Date;
  expiresAt: Date;
}

export interface ScopedCredentialBrokerOptions {
  now?: () => Date;
}

const NON_ALPHANUMERIC = /[^A-Z0-9]/gu;

/**
 * Session-scoped, time-boxed integration credential broker (W14-4). Every
 * minted credential is bound to exactly the session it was minted for, is
 * revoked immediately at session end via `revokeSession`, and additionally
 * expires on its own TTL — so a crashed session (which never calls
 * `revokeSession`) still has its credentials reclaimed once `sweepExpired`
 * runs or the credential is next used, bounding the leaked-token window even
 * without graceful shutdown (see risk register 3.3 in week-14 tasks).
 *
 * Implements `SecretBroker` so it's a drop-in replacement for
 * `StaticSecretBroker` anywhere a `bash`/integration tool resolves
 * `secret://`/`cred://` handles.
 */
export class ScopedCredentialBroker implements SecretBroker {
  private readonly minted = new Map<string, MintedRecord>();
  private readonly now: () => Date;
  private counter = 0;

  public constructor(
    private readonly provider: IntegrationTokenProvider,
    options: ScopedCredentialBrokerOptions = {}
  ) {
    this.now = options.now ?? (() => new Date());
  }

  public async mint(namespace: string, options: MintOptions): Promise<MintedCredential> {
    const minted = await this.provider.mint(namespace, options.sessionId);
    const ttlSeconds = options.ttlSeconds ?? minted.ttlSeconds;
    this.counter += 1;
    const handle = `cred://${namespace}/${options.sessionId}/${String(this.counter)}`;
    const mintedAt = this.now();
    const record: MintedRecord = {
      namespace,
      sessionId: options.sessionId,
      value: minted.value,
      ttlSeconds,
      mintedAt,
      expiresAt: new Date(mintedAt.getTime() + ttlSeconds * 1000)
    };
    this.minted.set(handle, record);
    return { handle, envVar: envVarName(namespace), ttlSeconds, expiresAt: record.expiresAt };
  }

  public resolve(handle: string, ctx: SecretContext): Promise<InjectedSecret> {
    const record = this.get(handle, ctx.sessionId);
    return Promise.resolve({ envVar: envVarName(record.namespace), ttlSeconds: record.ttlSeconds });
  }

  public async injectInto(handle: string, ctx: SecretContext, env: Record<string, string>): Promise<InjectedSecret> {
    const record = this.get(handle, ctx.sessionId);
    const descriptor = await this.resolve(handle, ctx);
    env[descriptor.envVar] = record.value;
    return descriptor;
  }

  /** Revokes every credential minted for `sessionId`; returns how many were revoked. */
  public revokeSession(sessionId: string): number {
    let revoked = 0;
    for (const [handle, record] of this.minted.entries()) {
      if (record.sessionId === sessionId) {
        this.minted.delete(handle);
        revoked += 1;
      }
    }
    return revoked;
  }

  /**
   * Reconciliation sweep (W14-4 probe: "kill a session ungracefully and
   * confirm minted tokens still expire/revoke"): removes every credential
   * past its TTL regardless of whether the owning session ever called
   * `revokeSession`. Safe to run on a timer in production.
   */
  public sweepExpired(): number {
    const now = this.now().getTime();
    let swept = 0;
    for (const [handle, record] of this.minted.entries()) {
      if (record.expiresAt.getTime() <= now) {
        this.minted.delete(handle);
        swept += 1;
      }
    }
    return swept;
  }

  private get(handle: string, sessionId: string): MintedRecord {
    const record = this.minted.get(handle);
    if (!record) {
      throw new ScopedSecretNotFoundError(handle);
    }
    if (record.sessionId !== sessionId) {
      throw new SecretSessionMismatchError(handle);
    }
    if (this.now().getTime() >= record.expiresAt.getTime()) {
      this.minted.delete(handle);
      throw new SecretExpiredError(handle);
    }
    return record;
  }
}

function envVarName(namespace: string): string {
  return `ARCHON_CRED_${namespace.toUpperCase().replace(NON_ALPHANUMERIC, "_")}`;
}

export interface CredentialSweepHandle {
  stop(): void;
}

export interface StartCredentialSweepOptions {
  intervalMs?: number;
  setIntervalFn?: typeof setInterval;
  clearIntervalFn?: typeof clearInterval;
}

const DEFAULT_SWEEP_INTERVAL_MS = 60_000;

/**
 * Schedules `broker.sweepExpired()` on a repeating timer (W14-4 risk
 * register 3.3: "a crashed session may leak a live token — add TTL +
 * reconciliation sweep, don't rely on graceful shutdown"). `revokeSession`
 * alone only reclaims credentials for sessions that shut down cleanly; this
 * closes the gap for sessions that crash or are killed without ever calling
 * it. `setIntervalFn`/`clearIntervalFn` are injectable so callers (and
 * tests) don't need to depend on real wall-clock timers.
 */
export function startCredentialSweep(broker: ScopedCredentialBroker, options: StartCredentialSweepOptions = {}): CredentialSweepHandle {
  const setIntervalFn = options.setIntervalFn ?? setInterval;
  const clearIntervalFn = options.clearIntervalFn ?? clearInterval;
  const handle = setIntervalFn(() => {
    broker.sweepExpired();
  }, options.intervalMs ?? DEFAULT_SWEEP_INTERVAL_MS);
  if (isUnrefable(handle)) {
    handle.unref();
  }
  return {
    stop(): void {
      clearIntervalFn(handle);
    }
  };
}

function isUnrefable(value: unknown): value is { unref: () => void } {
  return typeof value === "object" && value !== null && typeof (value as { unref?: unknown }).unref === "function";
}
