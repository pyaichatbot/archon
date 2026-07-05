import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { HttpMcpTransport } from "../src/httpTransport.js";

/**
 * W14-2 explicitly requires real stdio/http MCP transports, not a fake or
 * placeholder. This suite starts a genuine MCP server — built with the
 * official `@modelcontextprotocol/sdk`, using its real "Streamable HTTP"
 * server transport in stateful mode (the SDK issues a real `Mcp-Session-Id`
 * and rejects reusing a stateless transport across requests, so a single
 * long-lived session-bound transport is the only correct way to serve more
 * than one request) — bound to a real ephemeral TCP port, and drives it
 * through `HttpMcpTransport` exactly as production code would: real HTTP
 * requests over a real socket, no mocked fetch and no in-memory stand-in.
 */
async function startFixtureHttpServer(): Promise<{ url: string; httpServer: Server }> {
  const mcpServer = new McpServer({ name: "archon-fixture-http-server", version: "0.1.0" });

  mcpServer.registerTool(
    "multiply",
    { description: "Multiplies two numbers.", inputSchema: { a: z.number(), b: z.number() } },
    ({ a, b }) => ({ content: [{ type: "text", text: String(a * b) }] })
  );
  mcpServer.registerTool("explode", { description: "Always throws, to exercise error propagation." }, () => {
    throw new Error("boom: http fixture tool always fails");
  });

  const mcpTransport = new StreamableHTTPServerTransport({ sessionIdGenerator: () => randomUUID() });
  await mcpServer.connect(mcpTransport);

  const httpServer = createServer((request, response) => {
    void mcpTransport.handleRequest(request, response);
  });

  await new Promise<void>((resolve) => {
    httpServer.listen(0, "127.0.0.1", resolve);
  });
  const address = httpServer.address();
  if (address === null || typeof address === "string") {
    throw new Error("expected a bound TCP address");
  }
  return { url: `http://127.0.0.1:${String(address.port)}/mcp`, httpServer };
}

describe("HttpMcpTransport (W14-2): real network requests, real MCP protocol", () => {
  let httpServer: Server | undefined;
  let transport: HttpMcpTransport | undefined;

  afterEach(async () => {
    await transport?.close();
    await new Promise<void>((resolve) => {
      if (!httpServer) {
        resolve();
        return;
      }
      httpServer.close(() => {
        resolve();
      });
    });
    httpServer = undefined;
    transport = undefined;
  });

  it("lists tools exposed by a genuinely running MCP HTTP server", async () => {
    const fixture = await startFixtureHttpServer();
    httpServer = fixture.httpServer;
    transport = new HttpMcpTransport({ url: fixture.url });

    const tools = await transport.listTools();

    expect(tools.map((tool) => tool.name).sort()).toEqual(["explode", "multiply"]);
  });

  it("calls a tool over a real HTTP round trip and receives the computed result", async () => {
    const fixture = await startFixtureHttpServer();
    httpServer = fixture.httpServer;
    transport = new HttpMcpTransport({ url: fixture.url });

    const result = await transport.callTool("multiply", { a: 6, b: 7 });

    expect(result.isError).toBeFalsy();
    expect(result.content).toBe("42");
  });

  it("surfaces a tool-level error from the real server without throwing", async () => {
    const fixture = await startFixtureHttpServer();
    httpServer = fixture.httpServer;
    transport = new HttpMcpTransport({ url: fixture.url });

    const result = await transport.callTool("explode", {});

    expect(result.isError).toBe(true);
    expect(result.errorMessage).toContain("boom");
  });

  it("rejects when there is no server listening at the URL at all", async () => {
    transport = new HttpMcpTransport({ url: "http://127.0.0.1:1/mcp" });

    await expect(transport.listTools()).rejects.toThrow();
  });
});
