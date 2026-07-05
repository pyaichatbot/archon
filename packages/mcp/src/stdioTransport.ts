import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport, type StdioServerParameters } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createTransportFromMcpClient } from "./mcpClientAdapter.js";
import type { McpToolCallResult, McpToolDescriptor, McpTransport } from "./transport.js";

export interface StdioMcpTransportOptions extends StdioServerParameters {
  /** Client identity advertised during the MCP `initialize` handshake. */
  clientName?: string;
  clientVersion?: string;
}

/**
 * Real stdio MCP transport (W14-2). Spawns `command` (with `args`) as a
 * genuine child process and speaks real MCP JSON-RPC 2.0 over its
 * stdin/stdout using the official `@modelcontextprotocol/sdk` client — there
 * is a live subprocess on the other end of every call, never a fake or an
 * in-memory stand-in.
 */
export class StdioMcpTransport implements McpTransport {
  private readonly client: Client;
  private readonly delegate: McpTransport;

  public constructor(options: StdioMcpTransportOptions) {
    this.client = new Client({ name: options.clientName ?? "archon-mcp-client", version: options.clientVersion ?? "0.1.0" });
    const sdkTransport = new StdioClientTransport(options);
    this.delegate = createTransportFromMcpClient(this.client, () => this.client.connect(sdkTransport));
  }

  public listTools(): Promise<McpToolDescriptor[]> {
    return this.delegate.listTools();
  }

  public callTool(name: string, params: unknown): Promise<McpToolCallResult> {
    return this.delegate.callTool(name, params);
  }

  /** Terminates the spawned subprocess and closes the connection. */
  public close(): Promise<void> {
    return this.client.close();
  }
}
