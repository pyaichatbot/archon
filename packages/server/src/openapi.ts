/**
 * Hand-authored OpenAPI 3.0 document for the W12-1 REST surface. Kept as a
 * static, testable object (no codegen dependency) and served at
 * GET /api/v1/openapi.json so the API is discoverable per TECH-SPEC §3.
 */
export function buildOpenApiDocument(): Record<string, unknown> {
  return {
    openapi: "3.0.3",
    info: { title: "Archon Server API", version: "1" },
    paths: {
      "/healthz": { get: { summary: "Liveness probe", responses: { "200": { description: "Process is alive" } } } },
      "/readyz": {
        get: {
          summary: "Readiness probe (fail-closed on dependency loss)",
          responses: { "200": { description: "Ready" }, "503": { description: "Not ready" } }
        }
      },
      "/api/v1/sessions": {
        post: { summary: "Create a session", responses: { "201": { description: "Created" } } },
        get: { summary: "List sessions", responses: { "200": { description: "OK" } } }
      },
      "/api/v1/sessions/{id}": {
        get: { summary: "Get a session", responses: { "200": { description: "OK" }, "404": { description: "Not found" } } }
      },
      "/api/v1/sessions/{id}/events": {
        get: { summary: "Stream session events (SSE)", responses: { "200": { description: "text/event-stream" } } }
      },
      "/api/v1/sessions/{id}/terminate": {
        post: {
          summary: "Terminate a session; revokes any minted integration credentials for it (W14-4)",
          responses: { "200": { description: "OK" } }
        }
      },
      "/api/v1/audit": {
        get: { summary: "Query audit events", responses: { "200": { description: "OK" } } }
      },
      "/api/v1/audit/{sessionId}/verify": {
        get: { summary: "Verify audit chain integrity", responses: { "200": { description: "OK" } } }
      },
      "/api/v1/policy": {
        get: { summary: "Get the loaded policy bundle", responses: { "200": { description: "OK" } } }
      },
      "/api/v1/policy/eval": {
        post: { summary: "Evaluate a policy request", responses: { "200": { description: "OK" } } }
      },
      "/api/v1/approvals": {
        get: { summary: "List pending approvals", responses: { "200": { description: "OK" } } }
      },
      "/api/v1/approvals/{actionId}/decision": {
        post: { summary: "Decide a pending approval", responses: { "200": { description: "OK" }, "404": { description: "Unknown action" } } }
      }
    }
  };
}
