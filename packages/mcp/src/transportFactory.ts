import { HttpMcpTransport } from "./httpTransport.js";
import { StdioMcpTransport } from "./stdioTransport.js";
import type { McpTransport } from "./transport.js";
import type { McpServerConfig } from "./trust.js";

export class McpTransportConfigError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "McpTransportConfigError";
  }
}

/**
 * Builds the concrete real transport (`StdioMcpTransport` or
 * `HttpMcpTransport`) implied by a server's declared `transport` kind
 * (W14-2), so callers who already have a `McpServerConfig` do not need to
 * know which transport class to construct by hand — mirroring the
 * `MCPClient.connect(server)` shape in 07-SPEC-INTEGRATIONS-ENTERPRISE.md §2.
 *
 * `connectMcpServer` itself still accepts an explicit `McpTransport` (rather
 * than building one internally) so existing callers and tests that pass a
 * `FakeMcpTransport` keep working unchanged; this factory is the real-world
 * on-ramp for callers who want a live connection end to end:
 *
 * ```ts
 * const transport = createTransportForServer(config);
 * const connection = await connectMcpServer(config, transport, options);
 * ```
 */
export function createTransportForServer(config: McpServerConfig): McpTransport {
  if (config.transport === "stdio") {
    if (!config.command) {
      throw new McpTransportConfigError(`MCP server '${config.name}' declares transport "stdio" but has no command configured.`);
    }
    const [command, ...args] = config.command.split(" ");
    if (!command) {
      throw new McpTransportConfigError(`MCP server '${config.name}' has an empty stdio command.`);
    }
    return new StdioMcpTransport({ command, args });
  }
  if (!config.url) {
    throw new McpTransportConfigError(`MCP server '${config.name}' declares transport "http" but has no url configured.`);
  }
  return new HttpMcpTransport({ url: config.url });
}
