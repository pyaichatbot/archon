import { createHash } from "node:crypto";
import type { AuditEmitter, ExecutionRing, ToolResult } from "@archon/core";
import type { ApprovableTool, ApprovalPreparation, ToolCategory } from "@archon/tool-router";
import type { McpConnection } from "./client.js";
import type { McpToolDescriptor } from "./transport.js";
import type { McpTrustLevel } from "./trust.js";

export interface ImportedMcpTool extends ApprovableTool {
  /** Name of the MCP server this tool was imported from. */
  originServer: string;
  trustLevel: McpTrustLevel;
  /**
   * sha256 of the raw tool description at import time. A change on
   * re-import indicates the server mutated a tool's description after the
   * fact — treated as a signal to alert a curator, not to silently trust
   * the new text (07-SPEC-INTEGRATIONS-ENTERPRISE.md §2.3).
   */
  descriptionHash: string;
}

export interface ImportToolsOptions {
  /** Policy hook: assigns an execution ring per imported tool descriptor. */
  assignRing(descriptor: McpToolDescriptor): ExecutionRing;
  /** Policy hook: assigns a tool category per imported tool descriptor. */
  assignCategory(descriptor: McpToolDescriptor): ToolCategory;
  /** Overrides the server's own `toolAllowlist`, if the caller wants a stricter local filter. */
  toolAllowlist?: readonly string[];
  auditEmitter?: AuditEmitter;
}

function qualifiedName(serverName: string, toolName: string): string {
  return `${serverName}/${toolName}`;
}

/**
 * Imports tools exposed by a connected MCP server as native `ApprovableTool`s
 * (W14-2). Because the return type is a plain `ApprovableTool`, registering
 * it in a `ToolRegistry` subjects it to the exact same policy evaluation,
 * ring/approval gating, rate limiting, and audit emission as any native
 * tool — there is no separate "MCP path" through the registry (P1-7).
 *
 * Tool descriptions from the server are carried through verbatim and never
 * parsed/executed as instructions — they are inert metadata here, per the
 * "treat imported descriptions as EXTERNAL content" risk note in
 * week-14's task file.
 */
export async function importMcpTools(connection: McpConnection, options: ImportToolsOptions): Promise<ImportedMcpTool[]> {
  const descriptors = await connection.transport.listTools();
  const allowlist = options.toolAllowlist ?? connection.server.toolAllowlist;
  const filtered = allowlist ? descriptors.filter((descriptor) => allowlist.includes(descriptor.name)) : descriptors;

  const tools: ImportedMcpTool[] = [];
  for (const descriptor of filtered) {
    const name = qualifiedName(connection.server.name, descriptor.name);
    const descriptionHash = createHash("sha256").update(descriptor.description, "utf8").digest("hex");

    const tool: ImportedMcpTool = {
      name,
      description: descriptor.description,
      category: options.assignCategory(descriptor),
      defaultRing: options.assignRing(descriptor),
      originServer: connection.server.name,
      trustLevel: connection.trustLevel,
      descriptionHash,
      prepareApproval(params: unknown): Promise<ApprovalPreparation | ToolResult> {
        const diff = `${name}\n${JSON.stringify(params, null, 2)}\n`;
        return Promise.resolve({
          actionId: `${name}_${createHash("sha256").update(diff).digest("hex").slice(0, 16)}`,
          description: `Call imported MCP tool ${name}`,
          diff,
          diffHash: createHash("sha256").update(diff, "utf8").digest("hex"),
          applyParams: (typeof params === "object" && params !== null ? (params as Record<string, unknown>) : {})
        });
      },
      async execute(params: unknown): Promise<ToolResult> {
        const result = await connection.transport.callTool(descriptor.name, params);
        if (result.isError) {
          return { content: "", error: { code: "MCP_TOOL_ERROR", message: result.errorMessage ?? `MCP tool ${name} failed.` } };
        }
        return { content: result.content };
      }
    };

    tools.push(tool);
    await options.auditEmitter?.emit({
      sessionId: "__mcp__",
      eventType: "mcp_tool_imported",
      actorId: "system",
      payload: {
        toolName: name,
        server: connection.server.name,
        trustLevel: connection.trustLevel,
        descriptionHash,
        ring: tool.defaultRing,
        category: tool.category
      },
      timestamp: new Date()
    });
  }
  return tools;
}

/** Detects server-side mutation of a tool's description since it was last imported (07-SPEC-INTEGRATIONS-ENTERPRISE.md §2.3). */
export function detectDescriptionChange(previousHash: string, tool: ImportedMcpTool): { changed: boolean } {
  return { changed: previousHash !== tool.descriptionHash };
}
