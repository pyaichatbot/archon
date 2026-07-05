export interface McpToolDescriptor {
  name: string;
  description: string;
  inputSchema?: Record<string, unknown>;
}

export interface McpToolCallResult {
  content: string | Record<string, unknown>;
  isError?: boolean;
  errorMessage?: string;
}

/**
 * Transport-agnostic port for talking to an MCP server (stdio or http —
 * W14-2). A real implementation shells out to a subprocess or makes HTTP
 * requests; `FakeMcpTransport` below is the test double used throughout this
 * package's test suite, mirroring the `OidcClientPort`/`FakeOidcClient`
 * pattern already used for W13-1.
 */
export interface McpTransport {
  listTools(): Promise<McpToolDescriptor[]>;
  callTool(name: string, params: unknown): Promise<McpToolCallResult>;
}

export type McpToolHandler = (params: unknown) => McpToolCallResult;

export class FakeMcpTransport implements McpTransport {
  public constructor(
    private readonly tools: McpToolDescriptor[],
    private readonly handlers: Record<string, McpToolHandler>
  ) {}

  public listTools(): Promise<McpToolDescriptor[]> {
    return Promise.resolve(this.tools);
  }

  public callTool(name: string, params: unknown): Promise<McpToolCallResult> {
    const handler = this.handlers[name];
    if (!handler) {
      return Promise.resolve({ content: "", isError: true, errorMessage: `Unknown MCP tool: ${name}` });
    }
    return Promise.resolve(handler(params));
  }
}
