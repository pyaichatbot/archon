import { describe, expect, it } from "vitest";
import { HttpMcpTransport } from "../src/httpTransport.js";
import { StdioMcpTransport } from "../src/stdioTransport.js";
import { createTransportForServer, McpTransportConfigError } from "../src/transportFactory.js";
import type { McpServerConfig } from "../src/trust.js";

describe("createTransportForServer (W14-2)", () => {
  it("builds a real StdioMcpTransport for a stdio server config", () => {
    const config: McpServerConfig = { name: "local-tool", transport: "stdio", command: "node fixture.js", trust: "allowlisted" };

    const transport = createTransportForServer(config);

    expect(transport).toBeInstanceOf(StdioMcpTransport);
  });

  it("builds a real HttpMcpTransport for an http server config", () => {
    const config: McpServerConfig = { name: "remote-tool", transport: "http", url: "https://mcp.example.internal", trust: "allowlisted" };

    const transport = createTransportForServer(config);

    expect(transport).toBeInstanceOf(HttpMcpTransport);
  });

  it("fails closed when a stdio server is missing its command", () => {
    const config: McpServerConfig = { name: "broken", transport: "stdio", trust: "allowlisted" };

    expect(() => createTransportForServer(config)).toThrow(McpTransportConfigError);
  });

  it("fails closed when an http server is missing its url", () => {
    const config: McpServerConfig = { name: "broken", transport: "http", trust: "allowlisted" };

    expect(() => createTransportForServer(config)).toThrow(McpTransportConfigError);
  });
});
