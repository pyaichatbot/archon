import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport, type StreamableHTTPClientTransportOptions } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { createTransportFromMcpClient } from "./mcpClientAdapter.js";
import type { McpToolCallResult, McpToolDescriptor, McpTransport } from "./transport.js";

export interface HttpMcpTransportOptions {
  url: string;
  /** Client identity advertised during the MCP `initialize` handshake. */
  clientName?: string;
  clientVersion?: string;
  /** Passed through to the SDK's `StreamableHTTPClientTransport` (headers, custom fetch, etc). */
  transportOptions?: StreamableHTTPClientTransportOptions;
}

/**
 * Real HTTP MCP transport (W14-2). Makes genuine network requests against
 * `url` using the MCP "Streamable HTTP" transport (HTTP POST + SSE, per the
 * current MCP spec) via the official `@modelcontextprotocol/sdk` client —
 * there is a live network round trip on every call, never a fake or an
 * in-memory stand-in.
 */
export class HttpMcpTransport implements McpTransport {
  private readonly client: Client;
  private readonly delegate: McpTransport;

  public constructor(options: HttpMcpTransportOptions) {
    this.client = new Client({ name: options.clientName ?? "archon-mcp-client", version: options.clientVersion ?? "0.1.0" });
    const sdkTransport = new StreamableHTTPClientTransport(new URL(options.url), options.transportOptions);
    // The SDK's own `Transport.sessionId?: string` is incompatible with this
    // repo's `exactOptionalPropertyTypes: true` (the concrete class's getter
    // is typed `string | undefined`, which that flag treats as distinct from
    // "absent"). Everything else about `StreamableHTTPClientTransport`
    // structurally satisfies `Transport`; this cast only papers over that one
    // upstream typing strictness mismatch, not a real behavioral gap.
    this.delegate = createTransportFromMcpClient(this.client, () => this.client.connect(sdkTransport as unknown as Transport));
  }

  public listTools(): Promise<McpToolDescriptor[]> {
    return this.delegate.listTools();
  }

  public callTool(name: string, params: unknown): Promise<McpToolCallResult> {
    return this.delegate.callTool(name, params);
  }

  /** Closes the underlying HTTP/SSE connection. */
  public close(): Promise<void> {
    return this.client.close();
  }
}
