export interface SecretContext {
  sessionId: string;
}

/**
 * Descriptor returned to callers/audit. Deliberately does not carry the
 * secret value (TECH-SPEC §2.8, SECURITY.md §5): only the env var name the
 * value was (or will be) injected under, and how long it should live.
 */
export interface InjectedSecret {
  envVar: string;
  ttlSeconds: number;
}

export class SecretNotFoundError extends Error {
  public readonly code = "SECRET_NOT_FOUND";

  public constructor(public readonly handle: string) {
    super(`Unknown secret handle: ${handle}`);
    this.name = "SecretNotFoundError";
  }
}

export class InvalidSecretHandleError extends Error {
  public readonly code = "INVALID_SECRET_HANDLE";

  public constructor(public readonly handle: string) {
    super(`Secret handle must look like secret://<namespace>/<key>, got: ${handle}`);
    this.name = "InvalidSecretHandleError";
  }
}

/**
 * Broker MVP (W5-6): resolves `secret://` handles into tool-process
 * environment variables at execution time. Secrets never reach the model or
 * the transcript/audit — only the handle string and the resulting env var
 * name do. This handles static, pre-provisioned secrets only; minting
 * scoped, short-lived integration credentials (GitHub/Jira/Slack) is Week 14.
 */
export interface SecretBroker {
  resolve(handle: string, ctx: SecretContext): Promise<InjectedSecret>;
  injectInto(handle: string, ctx: SecretContext, env: Record<string, string>): Promise<InjectedSecret>;
}

const HANDLE_PATTERN = /^secret:\/\/([a-z0-9_-]+)\/([a-z0-9_.-]+)$/iu;
const DEFAULT_TTL_SECONDS = 300;
const NON_ALPHANUMERIC = /[^A-Z0-9]/gu;

function parseHandle(handle: string): { namespace: string; key: string } {
  const match = HANDLE_PATTERN.exec(handle);
  if (!match?.[1] || !match[2]) {
    throw new InvalidSecretHandleError(handle);
  }
  return { namespace: match[1], key: match[2] };
}

function envVarName(namespace: string, key: string): string {
  const normalizedNamespace = namespace.toUpperCase().replace(NON_ALPHANUMERIC, "_");
  const normalizedKey = key.toUpperCase().replace(NON_ALPHANUMERIC, "_");
  return `ARCHON_SECRET_${normalizedNamespace}_${normalizedKey}`;
}

export class StaticSecretBroker implements SecretBroker {
  private readonly secrets: Map<string, string>;
  private readonly ttlSeconds: number;

  public constructor(secrets: Record<string, string> | Map<string, string>, ttlSeconds: number = DEFAULT_TTL_SECONDS) {
    this.secrets = secrets instanceof Map ? secrets : new Map(Object.entries(secrets));
    this.ttlSeconds = ttlSeconds;
  }

  public resolve(handle: string): Promise<InjectedSecret> {
    // Wrapped so a synchronous parse/lookup failure surfaces as a promise
    // rejection (matching the async SecretBroker contract) rather than
    // throwing synchronously out of the call.
    try {
      const { namespace, key } = parseHandle(handle);
      if (!this.secrets.has(handle)) {
        throw new SecretNotFoundError(handle);
      }
      return Promise.resolve({ envVar: envVarName(namespace, key), ttlSeconds: this.ttlSeconds });
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  public async injectInto(handle: string, _ctx: SecretContext, env: Record<string, string>): Promise<InjectedSecret> {
    const value = this.secrets.get(handle);
    const descriptor = await this.resolve(handle);
    if (value === undefined) {
      throw new SecretNotFoundError(handle);
    }
    env[descriptor.envVar] = value;
    return descriptor;
  }
}

export {
  ScopedCredentialBroker,
  SecretExpiredError,
  SecretSessionMismatchError,
  startCredentialSweep
} from "./scopedCredentialBroker.js";
export type {
  CredentialSweepHandle,
  IntegrationTokenProvider,
  MintedCredential,
  MintOptions,
  ScopedCredentialBrokerOptions,
  StartCredentialSweepOptions
} from "./scopedCredentialBroker.js";
