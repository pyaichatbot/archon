import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { McpToolCallResult, McpToolDescriptor, McpTransport } from "./transport.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isTextBlock(block: unknown): block is { type: "text"; text: string } {
  return isRecord(block) && block.type === "text" && typeof block.text === "string";
}

/**
 * Real MCP tool-call results are a heterogeneous content array (text, image,
 * audio, resource, resource_link blocks — see the SDK's `CallToolResult`).
 * `@archon/core`'s `ToolResult.content` is `string | Record<string, unknown>`
 * (W1 contract), so this collapses the common "all text" case into a plain
 * string and otherwise carries the full block array through untouched so no
 * information is silently dropped.
 */
function flattenContent(content: readonly unknown[]): string | Record<string, unknown> {
  if (content.length > 0 && content.every(isTextBlock)) {
    return content.map((block) => block.text).join("\n");
  }
  return { blocks: content };
}

/**
 * Adapts a connected `@modelcontextprotocol/sdk` `Client` into this
 * package's transport-agnostic `McpTransport` port (W14-2). Both
 * `StdioMcpTransport` and `HttpMcpTransport` are thin wrappers around this
 * function — the only thing that differs between them is which concrete SDK
 * `Transport` the `Client` is connected to (subprocess stdio vs Streamable
 * HTTP), so the real protocol handling (JSON-RPC framing, the
 * initialize/initialized handshake, request/response correlation) lives in
 * exactly one place and is never duplicated or reimplemented by hand.
 */
export function createTransportFromMcpClient(client: Client, connect: () => Promise<void>): McpTransport {
  let connected: Promise<void> | undefined;
  const ensureConnected = (): Promise<void> => {
    connected ??= connect();
    return connected;
  };

  return {
    async listTools(): Promise<McpToolDescriptor[]> {
      await ensureConnected();
      const result = await client.listTools();
      return result.tools.map((tool) => ({
        name: tool.name,
        description: tool.description ?? "",
        inputSchema: tool.inputSchema
      }));
    },

    async callTool(name: string, params: unknown): Promise<McpToolCallResult> {
      await ensureConnected();
      try {
        const result = await client.callTool({ name, arguments: isRecord(params) ? params : {} });
        if (!("content" in result) || !Array.isArray(result.content)) {
          // Task-based tool results (`toolResult`) are an experimental SDK
          // feature this client does not use; treat defensively rather than
          // throwing so an unexpected server never crashes the caller.
          return { content: { result } };
        }
        const content = flattenContent(result.content);
        if (result.isError) {
          return { content, isError: true, errorMessage: typeof content === "string" ? content : `MCP tool '${name}' reported an error` };
        }
        return { content };
      } catch (error) {
        return { content: "", isError: true, errorMessage: error instanceof Error ? error.message : `MCP tool call to '${name}' failed` };
      }
    }
  };
}
