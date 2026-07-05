import { randomBytes } from "node:crypto";
import type { OidcClientPort, OidcIdentity, Role, SessionTokenIssuer } from "@archon/identity";
import type { FastifyInstance } from "fastify";

export interface AuthDependencies {
  oidcClient: OidcClientPort;
  tokenIssuer: SessionTokenIssuer;
  mapIdentityToRole: (identity: OidcIdentity) => Role;
  /** Injectable for tests; defaults to crypto-random. */
  generateState?: () => string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * SSO login/callback/refresh routes (W13-1, W13-4). Registered
 * unconditionally so the routes always exist and return a clear 501 when SSO
 * isn't configured, rather than a bare 404 that could be mistaken for "not
 * built yet" vs. "deliberately disabled" — fail-closed applies to
 * configuration gaps too.
 */
export function registerAuthRoutes(app: FastifyInstance, auth: AuthDependencies | undefined): void {
  const pendingStates = new Map<string, Date>();

  app.get("/auth/login", (_request, reply) => {
    if (!auth) {
      reply.code(501).send({ error: "SSO_NOT_CONFIGURED" });
      return;
    }
    const state = (auth.generateState ?? (() => randomBytes(16).toString("hex")))();
    pendingStates.set(state, new Date());
    const authorizationUrl = auth.oidcClient.getAuthorizationUrl(state);
    reply.send({ authorizationUrl, state });
  });

  app.get("/auth/callback", async (request, reply) => {
    if (!auth) {
      reply.code(501).send({ error: "SSO_NOT_CONFIGURED" });
      return;
    }
    const query = request.query;
    const code = isRecord(query) && typeof query.code === "string" ? query.code : undefined;
    const state = isRecord(query) && typeof query.state === "string" ? query.state : undefined;
    if (!code || !state || !pendingStates.has(state)) {
      reply.code(400).send({ error: "INVALID_OR_UNKNOWN_STATE" });
      return;
    }
    pendingStates.delete(state);
    try {
      const { identity } = await auth.oidcClient.exchangeCode(code, state);
      const role = auth.mapIdentityToRole(identity);
      const session = auth.tokenIssuer.issue({ sub: identity.sub, role });
      reply.send({
        accessToken: session.accessToken,
        refreshToken: session.refreshToken,
        expiresAt: session.expiresAt.toISOString(),
        sub: identity.sub,
        role
      });
    } catch (error) {
      reply.code(400).send({ error: "OIDC_EXCHANGE_FAILED", message: error instanceof Error ? error.message : "Unknown error" });
    }
  });

  app.post("/auth/refresh", (request, reply) => {
    if (!auth) {
      reply.code(501).send({ error: "SSO_NOT_CONFIGURED" });
      return;
    }
    const body = request.body;
    const refreshToken = isRecord(body) && typeof body.refreshToken === "string" ? body.refreshToken : undefined;
    if (!refreshToken) {
      reply.code(400).send({ error: "INVALID_REFRESH_REQUEST" });
      return;
    }
    const result = auth.tokenIssuer.refresh(refreshToken);
    if (!result.ok) {
      reply.code(401).send({ error: result.error });
      return;
    }
    reply.send({
      accessToken: result.session.accessToken,
      refreshToken: result.session.refreshToken,
      expiresAt: result.session.expiresAt.toISOString(),
      sub: result.session.claims.sub,
      role: result.session.claims.role
    });
  });
}
