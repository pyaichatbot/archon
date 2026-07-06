import type { AgentSessionRuntime, AuditStore, SessionConfig } from "@archon/core";
import { InMemoryAgentSessionRuntime, SessionNotFoundError } from "@archon/core";
import { renderReplayDocument } from "@archon/audit";
import { createRoleGatedPolicyEvaluator, isRole, type AccessTokenClaims, type Role } from "@archon/identity";
import { evaluatePolicy, type PolicyBundle, type PolicyEvaluationRequest, type RedisPolicyCache } from "@archon/policy";
import { startCredentialSweep, type CredentialSweepHandle, type ScopedCredentialBroker, type StartCredentialSweepOptions } from "@archon/secrets";
import fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { QueuedApprovalGate } from "./approvalGate.js";
import { type AuthDependencies, registerAuthRoutes } from "./auth.js";
import { SessionEventBus } from "./eventBus.js";
import { buildOpenApiDocument } from "./openapi.js";

export interface ServerTlsOptions {
  key: string | Buffer;
  cert: string | Buffer;
  ca: string | Buffer;
}

export interface ServerDependencies {
  auditStore: AuditStore;
  sessionRuntime?: AgentSessionRuntime;
  policy?: PolicyBundle;
  approvalGate?: QueuedApprovalGate;
  eventBus?: SessionEventBus;
  auth?: AuthDependencies;
  /** Scoped/minted integration credential broker (W14-4). When provided, credentials are revoked on session termination and swept for expiry on a timer. */
  credentialBroker?: ScopedCredentialBroker;
  policyCache?: RedisPolicyCache;
}

export interface ServerOptions {
  tls?: ServerTlsOptions;
  logger?: boolean;
  /** Overrides for the credential reconciliation sweep timer (W14-4) — mainly for tests. */
  credentialSweep?: StartCredentialSweepOptions;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSessionConfig(value: unknown): value is SessionConfig {
  return (
    isRecord(value) &&
    typeof value.agentId === "string" &&
    typeof value.userId === "string" &&
    typeof value.workdir === "string" &&
    isRecord(value.model) &&
    isRecord(value.tools) &&
    isRecord(value.approvals)
  );
}

function isPolicyEvaluationRequest(value: unknown): value is PolicyEvaluationRequest {
  return (
    isRecord(value) &&
    typeof value.toolName === "string" &&
    typeof value.category === "string" &&
    typeof value.ring === "number" &&
    isRecord(value.params) &&
    typeof value.workdir === "string"
  );
}

type AuthResult = { ok: true; claims: AccessTokenClaims } | { ok: false };

/**
 * Verifies the request's bearer token when SSO/RBAC (`deps.auth`) is
 * configured (W13-2/W13-3). When auth is not configured at all, this is a
 * no-op that lets the request through unauthenticated — the same
 * "opt-in but fail-closed once configured" pattern already used for mTLS
 * (`options.tls`) and the `/auth/*` routes: an unconfigured deployment is
 * dev/test mode, but a configured one must never be silently bypassable.
 */
function authenticate(request: FastifyRequest, reply: FastifyReply, auth: AuthDependencies | undefined): AuthResult {
  if (!auth) {
    return { ok: true, claims: { sub: "anonymous", role: "admin", iat: 0, exp: Number.MAX_SAFE_INTEGER } };
  }
  const header = request.headers.authorization;
  const token = header?.startsWith("Bearer ") ? header.slice("Bearer ".length) : undefined;
  if (!token) {
    reply.code(401).send({ error: "MISSING_BEARER_TOKEN" });
    return { ok: false };
  }
  const verified = auth.tokenIssuer.verifyAccessToken(token);
  if (!verified.ok) {
    reply.code(401).send({ error: verified.error });
    return { ok: false };
  }
  return { ok: true, claims: verified.claims };
}

const roleRank: Record<Role, number> = { readonly: 0, curator: 1, developer: 2, lead: 3, admin: 4 };

function roleCanApprove(claimRole: string, requiredRole: string | undefined): boolean {
  if (!requiredRole) {
    return true;
  }
  if (!isRole(claimRole) || !isRole(requiredRole)) {
    return false;
  }
  return roleRank[claimRole] >= roleRank[requiredRole];
}

/**
 * Fastify 5 app factory for Archon server mode (W12-1..W12-3, W12-5).
 * Stateless by design: session/audit state lives in the injected AuditStore
 * (SQLite for local dev/tests, Postgres in production per W12-4) so the
 * process itself holds no state that would prevent horizontal scaling
 * (Architecture P1), aside from the in-memory approval queue and SSE
 * subscriptions, which are inherently connection-scoped.
 */
export function buildServer(deps: ServerDependencies, options: ServerOptions = {}): FastifyInstance {
  const sessionRuntime = deps.sessionRuntime ?? new InMemoryAgentSessionRuntime();
  const approvalGate = deps.approvalGate ?? new QueuedApprovalGate();
  const eventBus = deps.eventBus ?? new SessionEventBus();
  const policy: PolicyBundle = deps.policy ?? { version: 1, rules: [] };

  const app = fastify({
    logger: options.logger ?? false,
    ...(options.tls
      ? {
          https: {
            key: options.tls.key,
            cert: options.tls.cert,
            ca: options.tls.ca,
            requestCert: true,
            rejectUnauthorized: true
          }
        }
      : {})
  });

  let sweepHandle: CredentialSweepHandle | undefined;
  if (deps.credentialBroker) {
    sweepHandle = startCredentialSweep(deps.credentialBroker, options.credentialSweep ?? {});
  }
  app.addHook("onClose", () => {
    sweepHandle?.stop();
    return Promise.resolve();
  });

  app.get("/healthz", (_request, reply) => {
    reply.send({ status: "ok" });
  });

  app.get("/readyz", async (_request, reply) => {
    try {
      await deps.auditStore.query({ sessionId: "__archon_readyz_probe__" });
      reply.code(200).send({ status: "ready", checks: { auditStore: "ok" } });
    } catch {
      reply.code(503).send({ status: "not_ready", checks: { auditStore: "unreachable" } });
    }
  });

  app.get("/api/v1/openapi.json", (_request, reply) => {
    reply.send(buildOpenApiDocument());
  });

  registerAuthRoutes(app, deps.auth);

  app.post("/api/v1/sessions", async (request, reply) => {
    if (!isSessionConfig(request.body)) {
      reply.code(400).send({ error: "INVALID_SESSION_CONFIG" });
      return;
    }
    const session = await sessionRuntime.start(request.body);
    await deps.auditStore.append({
      sessionId: session.id,
      eventType: "session_start",
      actorId: session.userId,
      payload: { workdir: session.workdir, agentId: session.agentId },
      timestamp: new Date()
    });
    eventBus.publish(session.id, {
      seq: 1,
      eventType: "session_start",
      actorId: session.userId,
      payload: { workdir: session.workdir, agentId: session.agentId },
      timestamp: new Date().toISOString()
    });
    reply.code(201).send(session);
  });

  app.get<{ Params: { id: string } }>("/api/v1/sessions/:id", async (request, reply) => {
    try {
      const session = await sessionRuntime.getSession(request.params.id);
      reply.send(session);
    } catch (error) {
      if (error instanceof SessionNotFoundError) {
        reply.code(404).send({ error: "SESSION_NOT_FOUND" });
        return;
      }
      throw error;
    }
  });

  app.post<{ Params: { id: string } }>("/api/v1/sessions/:id/terminate", async (request, reply) => {
    const sessionId = request.params.id;
    let status: "terminated" | "already_terminated_or_invalid_transition" = "terminated";
    try {
      await sessionRuntime.terminate(sessionId, "requested via API");
    } catch {
      // Covers both SessionNotFoundError and InvalidSessionTransitionError
      // (e.g. a session that crashed before ever activating, or was already
      // terminated). Credential revocation below must not depend on the FSM
      // transition succeeding (W14-4 risk register 3.3) — closing the leak
      // window matters more here than a clean state machine.
      status = "already_terminated_or_invalid_transition";
    }
    const revokedCredentials = deps.credentialBroker?.revokeSession(sessionId) ?? 0;
    await deps.auditStore.append({
      sessionId,
      eventType: "session_end",
      actorId: "system",
      payload: { reason: "requested via API", status, revokedCredentials },
      timestamp: new Date()
    });
    reply.send({ id: sessionId, status, revokedCredentials });
  });

  app.get<{ Params: { id: string } }>("/api/v1/sessions/:id/events", (request, reply) => {
    reply.hijack();
    reply.raw.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive"
    });
    reply.raw.flushHeaders();
    const unsubscribe = eventBus.subscribe(request.params.id, (event) => {
      reply.raw.write(`data: ${JSON.stringify(event)}\n\n`);
    });
    request.raw.on("close", unsubscribe);
  });

  app.get("/api/v1/audit", async (request, reply) => {
    const query = request.query;
    const sessionId = isRecord(query) && typeof query.sessionId === "string" ? query.sessionId : undefined;
    const events = await deps.auditStore.query(sessionId ? { sessionId } : {});
    reply.send(events);
  });

  app.get<{ Params: { sessionId: string } }>("/api/v1/audit/:sessionId/verify", async (request, reply) => {
    const result = await deps.auditStore.verify(request.params.sessionId);
    reply.send(result);
  });

  app.get("/api/v1/policy", (_request, reply) => {
    reply.send(policy);
  });

  app.get("/api/v1/policy/cache/health", async (_request, reply) => {
    if (!deps.policyCache) {
      reply.code(503).send({ status: "disabled" });
      return;
    }
    await deps.policyCache.setPolicyBundle("__archon_policy_cache_probe__", JSON.stringify({ ok: true }));
    const probe = await deps.policyCache.getPolicyBundle("__archon_policy_cache_probe__");
    reply.send({ status: probe ? "ok" : "unavailable" });
  });

  app.post("/api/v1/policy/eval", (request, reply) => {
    const auth = authenticate(request, reply, deps.auth);
    if (!auth.ok) {
      return;
    }
    if (!isPolicyEvaluationRequest(request.body)) {
      reply.code(400).send({ error: "INVALID_POLICY_REQUEST" });
      return;
    }
    const roleGatedEvaluator = createRoleGatedPolicyEvaluator(auth.claims.role, {
      evaluate: (evalRequest) => evaluatePolicy(policy, evalRequest)
    });
    reply.send(roleGatedEvaluator.evaluate(request.body));
  });

  app.get("/api/v1/approvals", (request, reply) => {
    const auth = authenticate(request, reply, deps.auth);
    if (!auth.ok) {
      return;
    }
    reply.send(approvalGate.list().filter((approval) => roleCanApprove(auth.claims.role, approval.requiredRole)));
  });

  app.get<{ Params: { actionId: string } }>("/api/v1/approvals/:actionId", (request, reply) => {
    const auth = authenticate(request, reply, deps.auth);
    if (!auth.ok) {
      return;
    }
    const approval = approvalGate.get(request.params.actionId);
    if (!approval || !roleCanApprove(auth.claims.role, approval.requiredRole)) {
      reply.code(404).send({ error: "APPROVAL_NOT_FOUND" });
      return;
    }
    reply.send(approval);
  });

  app.post<{ Params: { actionId: string } }>("/api/v1/approvals/:actionId/decision", async (request, reply) => {
    const auth = authenticate(request, reply, deps.auth);
    if (!auth.ok) {
      return;
    }
    if (deps.auth && request.headers["x-archon-csrf"] !== "1") {
      reply.code(403).send({ error: "CSRF_TOKEN_REQUIRED" });
      return;
    }
    const body = request.body;
    const decision = isRecord(body) && (body.decision === "approve" || body.decision === "reject") ? body.decision : undefined;
    const approverId = deps.auth ? auth.claims.sub : isRecord(body) && typeof body.approverId === "string" ? body.approverId : auth.claims.sub;
    const shownDiffHash = isRecord(body) && typeof body.shownDiffHash === "string" ? body.shownDiffHash : undefined;
    const reason = isRecord(body) && typeof body.reason === "string" ? body.reason : undefined;
    if (!decision) {
      reply.code(400).send({ error: "INVALID_DECISION" });
      return;
    }
    const approval = approvalGate.get(request.params.actionId);
    if (!approval || !roleCanApprove(auth.claims.role, approval.requiredRole)) {
      reply.code(404).send({ error: "APPROVAL_NOT_FOUND" });
      return;
    }
    if (deps.auth && shownDiffHash !== approval.diffHash) {
      reply.code(409).send({ error: "DIFF_HASH_MISMATCH" });
      return;
    }
    const decided = approvalGate.decide(request.params.actionId, decision, approverId, reason);
    if (!decided) {
      reply.code(404).send({ error: "APPROVAL_NOT_FOUND" });
      return;
    }
    await deps.auditStore.append({
      sessionId: approval.sessionId,
      eventType: decision === "approve" ? "approval_granted" : "approval_rejected",
      actorId: approverId,
      payload: {
        actionId: approval.actionId,
        tool: approval.toolName,
        diffHash: approval.diffHash,
        policyDecisionId: approval.policyDecisionId,
        ...(reason ? { reason } : {})
      },
      timestamp: new Date()
    });
    reply.send({ actionId: request.params.actionId, decision });
  });

  app.get<{ Params: { sessionId: string } }>("/api/v1/replay/:sessionId", async (request, reply) => {
    const events = await deps.auditStore.query({ sessionId: request.params.sessionId });
    reply
      .header("content-type", "text/html; charset=utf-8")
      .header("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'")
      .send(renderReplayDocument(events));
  });

  app.post("/api/v1/replay/:sessionId", (_request, reply) => {
    reply.code(405).send({ error: "REPLAY_IS_READ_ONLY" });
  });

  return app;
}
