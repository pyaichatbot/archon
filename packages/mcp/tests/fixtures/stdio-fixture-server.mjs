// Genuine MCP stdio server fixture used by stdio-transport.test.ts (W14-2).
//
// This is a real, spec-compliant MCP server built with the official
// @modelcontextprotocol/sdk — it is spawned as a real child process by the
// test and speaks real JSON-RPC 2.0 over its stdin/stdout. It exists purely
// so the test can exercise `StdioMcpTransport` against a genuine counterpart
// instead of any mocked pipe.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const server = new McpServer({ name: "archon-fixture-stdio-server", version: "0.1.0" });

server.registerTool(
  "echo",
  { description: "Echoes the given text back.", inputSchema: { text: z.string() } },
  ({ text }) => ({ content: [{ type: "text", text }] })
);

server.registerTool(
  "add",
  { description: "Adds two numbers.", inputSchema: { a: z.number(), b: z.number() } },
  ({ a, b }) => ({ content: [{ type: "text", text: String(a + b) }] })
);

server.registerTool("explode", { description: "Always throws, to exercise error propagation." }, () => {
  throw new Error("boom: fixture tool always fails");
});

const transport = new StdioServerTransport();
await server.connect(transport);
