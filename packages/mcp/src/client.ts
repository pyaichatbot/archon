import type { AuditEmitter } from "@archon/core";
import type { McpTransport } from "./transport.js";
import { verifyServerTrust, type McpServerConfig, type McpTrustLevel } from "./trust.js";

export class McpUntrustedServerError extends Error {
  public readonly code = "MCP_SERVER_UNTRUSTED";

  public constructor(
    public readonly serverName: string,
    message: string
  ) {
    super(message);
    this.name = "McpUntrustedServerError";
  }
}

export interface McpConnection {
  readonly server: McpServerConfig;
  readonly trustLevel: McpTrustLevel;
  readonly transport: McpTransport;
}

export interface McpConnectOptions {
  /** Server names permitted when the server declares `trust: "allowlisted"`. */
  allowlist?: readonly string[];
  auditEmitter?: AuditEmitter;
}

/**
 * Connects to an MCP server (W14-2), but only after `verifyServerTrust`
 * blesses it (W14-3). There is deliberately no bypass: an untrusted server
 * throws before the caller ever receives a `McpConnection`, and the refusal
 * is audited so a bad connection attempt is visible even though nothing was
 * imported or executed.
 */
export async function connectMcpServer(config: McpServerConfig, transport: McpTransport, options: McpConnectOptions = {}): Promise<McpConnection> {
  const trust = verifyServerTrust(config, options.allowlist === undefined ? {} : { allowlist: options.allowlist });
  if (!trust.trusted) {
    await options.auditEmitter?.emit({
      sessionId: "__mcp__",
      eventType: "mcp_server_connection_refused",
      actorId: "system",
      payload: { server: config.name, declaredTrust: config.trust, reason: trust.reason },
      timestamp: new Date()
    });
    throw new McpUntrustedServerError(config.name, trust.reason);
  }

  await options.auditEmitter?.emit({
    sessionId: "__mcp__",
    eventType: "mcp_server_connected",
    actorId: "system",
    payload: { server: config.name, trustLevel: config.trust },
    timestamp: new Date()
  });

  // Safe: verifyServerTrust only returns trusted=true for "org_signed" or "allowlisted".
  return { server: config, trustLevel: config.trust as McpTrustLevel, transport };
}
