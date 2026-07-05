import type { Role } from "./roles.js";

export interface OidcIdentity {
  sub: string;
  email?: string;
  groups?: string[];
}

export interface OidcTokenResponse {
  identity: OidcIdentity;
  accessToken: string;
}

/**
 * Provider-agnostic OIDC authorization-code flow port (W13-1). Production
 * implementations adapt a real IdP (Okta/Entra) behind this interface, kept
 * deliberately small so the server and CLI never depend on a specific IdP
 * SDK. `getAuthorizationUrl` must embed `state` so `exchangeCode` can reject
 * a code presented against a state it never issued (CSRF).
 */
export interface OidcClientPort {
  getAuthorizationUrl(state: string): string;
  exchangeCode(code: string, state: string): Promise<OidcTokenResponse>;
}

/**
 * Deterministic OIDC double used by tests (and local dev without a real IdP).
 * `directory` maps authorization codes to the identity they resolve to, as
 * if a real IdP had authenticated that user and issued that code.
 */
export class FakeOidcClient implements OidcClientPort {
  private readonly issuedStates = new Set<string>();

  public constructor(private readonly directory: Record<string, OidcIdentity>) {}

  public getAuthorizationUrl(state: string): string {
    this.issuedStates.add(state);
    return `https://fake-idp.test/authorize?client_id=archon&state=${encodeURIComponent(state)}`;
  }

  public exchangeCode(code: string, state: string): Promise<OidcTokenResponse> {
    if (!this.issuedStates.has(state)) {
      return Promise.reject(new Error("Unknown or already-consumed OIDC state (possible CSRF)."));
    }
    this.issuedStates.delete(state);
    const identity = this.directory[code];
    if (!identity) {
      return Promise.reject(new Error("Unknown authorization code."));
    }
    return Promise.resolve({ identity, accessToken: `fake-idp-access-token-for-${code}` });
  }
}

/**
 * Resolves an Archon role from IdP group claims (W13-1/W13-2). Groups are
 * checked in the order provided by the IdP; the first configured mapping
 * wins. Callers should list `mapping` from most- to least-privileged if a
 * user could belong to multiple mapped groups, so provisioning mistakes fail
 * toward the intended (usually higher) role rather than silently picking an
 * arbitrary one — but by default an unmapped or ambiguous user gets
 * `fallbackRole`, which should always be the least-privileged role.
 */
export function mapGroupsToRole(groups: string[] | undefined, mapping: Partial<Record<string, Role>>, fallbackRole: Role): Role {
  for (const group of groups ?? []) {
    const mapped = mapping[group];
    if (mapped) {
      return mapped;
    }
  }
  return fallbackRole;
}
