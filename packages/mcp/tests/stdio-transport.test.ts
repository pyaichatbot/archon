import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { StdioMcpTransport } from "../src/stdioTransport.js";

const here = dirname(fileURLToPath(import.meta.url));
const fixtureServerPath = join(here, "fixtures", "stdio-fixture-server.mjs");

/**
 * W14-2 explicitly requires real stdio/http MCP transports, not a fake or
 * placeholder. These tests spawn `stdio-fixture-server.mjs` as a genuine
 * child process — a real MCP server built with the official
 * `@modelcontextprotocol/sdk` — and drive it through `StdioMcpTransport`
 * exactly as production code would. Nothing here is mocked: if the wire
 * protocol, handshake, or framing were wrong, these tests would fail against
 * the real subprocess.
 */
describe("StdioMcpTransport (W14-2): real subprocess, real MCP protocol", () => {
  let transport: StdioMcpTransport | undefined;

  afterEach(async () => {
    await transport?.close();
    transport = undefined;
  });

  it("lists tools exposed by a genuinely spawned MCP server subprocess", async () => {
    transport = new StdioMcpTransport({ command: process.execPath, args: [fixtureServerPath] });

    const tools = await transport.listTools();

    expect(tools.map((tool) => tool.name).sort()).toEqual(["add", "echo", "explode"]);
    const echo = tools.find((tool) => tool.name === "echo");
    expect(echo?.description).toBe("Echoes the given text back.");
  });

  it("calls a tool and receives a real result computed by the subprocess", async () => {
    transport = new StdioMcpTransport({ command: process.execPath, args: [fixtureServerPath] });

    const result = await transport.callTool("add", { a: 2, b: 3 });

    expect(result.isError).toBeFalsy();
    expect(result.content).toBe("5");
  });

  it("round-trips arbitrary text through the echo tool", async () => {
    transport = new StdioMcpTransport({ command: process.execPath, args: [fixtureServerPath] });

    const result = await transport.callTool("echo", { text: "hello from a real subprocess" });

    expect(result.content).toBe("hello from a real subprocess");
  });

  it("surfaces a tool-level error thrown by the subprocess without throwing itself", async () => {
    transport = new StdioMcpTransport({ command: process.execPath, args: [fixtureServerPath] });

    const result = await transport.callTool("explode", {});

    expect(result.isError).toBe(true);
    expect(result.errorMessage).toContain("boom");
  });

  it("rejects listTools when the configured command cannot be spawned at all", async () => {
    transport = new StdioMcpTransport({ command: "/nonexistent/archon-fixture-binary-xyz", args: [] });

    await expect(transport.listTools()).rejects.toThrow();
  });
});
