import type { AuditAppendInput, ExecutionContext, ToolResult } from "@archon/core";
import type { ArchonPolicyEvaluator } from "@archon/sdk";
import { describe, expect, test } from "vitest";
import { ArchonHost, generateExtensionSigningKey, signExtensionManifest } from "../src/index.js";
import migrationGuardExtension from "../../../examples/extensions/example-extension/src/index.js";

/**
 * Verifies the exact file referenced by `docs/extensions/tutorial.md`
 * (`examples/extensions/example-extension/src/index.ts`). The tutorial does
 * not maintain a separate "doc copy" of the extension's code — it points at
 * this file directly — so this test is what keeps the tutorial's sample
 * honest: if the example ever stops compiling or behaving as documented,
 * this test fails.
 */

function recordingAuditEmitter(): { emit: (event: AuditAppendInput) => Promise<void>; events: AuditAppendInput[] } {
  const events: AuditAppendInput[] = [];
  return {
    events,
    emit: (event) => {
      events.push(event);
      return Promise.resolve();
    }
  };
}

const allowAllEvaluator: ArchonPolicyEvaluator = {
  evaluate: () => ({ id: "pd_test", decision: "allow", matchedRuleId: undefined, reason: "allowed by test policy", severity: "info", latencyMicros: 1 })
};

/** A minimal, non-approvable stand-in for a real `file_write` tool — enough to drive the example's `tool_call_requested` hook without re-testing the (separately covered) ring-2 write approval pipeline. */
function fakeFileWriteTool(): { name: string; description: string; category: "write"; defaultRing: 2; execute(params: unknown, context: ExecutionContext): Promise<ToolResult> } {
  return {
    name: "file_write",
    description: "test-only stand-in for the real file_write tool",
    category: "write",
    defaultRing: 2,
    execute: () => Promise.resolve({ content: "ok" })
  };
}

async function loadExampleExtension(host: ArchonHost): Promise<void> {
  const key = generateExtensionSigningKey("archon-releases");
  // Sign over the real, imported factory's own source — not a placeholder
  // string — so the manifest's signature is actually bound to the code
  // `loadExtension` invokes (see extension-registry-signing.test.ts's
  // "signed over one factory's source cannot be used to load a different
  // factory").
  const manifest = signExtensionManifest(
    { name: "migration-guard", publisher: "acme", version: "1.0.0", minAllowedRing: 3 },
    migrationGuardExtension.toString(),
    key
  );
  await host.loadExtension({
    manifest,
    trustedKeys: [key.publicKey],
    orgAllowlist: ["acme/migration-guard"],
    factory: migrationGuardExtension
  });
}

describe("Example extension (W19-5 tutorial sample): migration guard", () => {
  test("registers a read-only, ring-3 status tool", async () => {
    const host = new ArchonHost({ policyEvaluator: allowAllEvaluator });
    await loadExampleExtension(host);
    const session = host.createSession({ sessionId: "s1", userId: "u1", workdir: "/tmp", auditEmitter: recordingAuditEmitter() });

    expect(session.listTools()).toContainEqual({ name: "migration_guard_status", category: "read", ring: 3 });
    const result = await session.callTool("migration_guard_status", {});
    expect(result).toEqual({ ok: true, value: { content: { active: true } } });
  });

  test("denies a file_write to a migrations path that lacks the marker comment", async () => {
    const host = new ArchonHost({ policyEvaluator: allowAllEvaluator, tools: [fakeFileWriteTool()] });
    await loadExampleExtension(host);
    const auditEmitter = recordingAuditEmitter();
    const session = host.createSession({ sessionId: "s2", userId: "u1", workdir: "/tmp", auditEmitter });

    const result = await session.callTool("file_write", { path: "db/migrations/0001_init.sql", content: "CREATE TABLE t (id int);" });

    expect(result.ok).toBe(false);
    expect(!result.ok && result.error.code).toBe("EXTENSION_HOOK_DENIED");
    expect(!result.ok && result.error.message).toContain("archon:migration");
    const denied = auditEmitter.events.find((event) => event.eventType === "tool_call_denied");
    expect(denied?.payload).toMatchObject({ tool: "file_write", code: "EXTENSION_HOOK_DENIED" });
  });

  test("does not deny a migrations write that includes the marker comment", async () => {
    const host = new ArchonHost({ policyEvaluator: allowAllEvaluator, tools: [fakeFileWriteTool()] });
    await loadExampleExtension(host);
    const session = host.createSession({ sessionId: "s3", userId: "u1", workdir: "/tmp", auditEmitter: recordingAuditEmitter() });

    const result = await session.callTool("file_write", { path: "db/migrations/0002_add_col.sql", content: "-- archon:migration\nALTER TABLE t ADD COLUMN x int;" });

    // The hook itself must not be the reason for any failure here; whether the
    // call ultimately succeeds is governed by the (separately tested) ring-2
    // write approval pipeline, not by this extension.
    expect(!result.ok && result.error.code).not.toBe("EXTENSION_HOOK_DENIED");
  });

  test("does not touch tools unrelated to file_write", async () => {
    const host = new ArchonHost({ policyEvaluator: allowAllEvaluator, tools: [fakeFileWriteTool()] });
    await loadExampleExtension(host);
    const session = host.createSession({ sessionId: "s4", userId: "u1", workdir: "/tmp", auditEmitter: recordingAuditEmitter() });

    const result = await session.callTool("migration_guard_status", {});

    expect(result.ok).toBe(true);
  });

  test("registers a migration-guard-help slash command that prints an explanation", async () => {
    const host = new ArchonHost({ policyEvaluator: allowAllEvaluator });
    await loadExampleExtension(host);
    const session = host.createSession({ sessionId: "s5", userId: "u1", workdir: "/tmp", auditEmitter: recordingAuditEmitter() });
    const printed: string[] = [];

    await session.runCommand("migration-guard-help", [], (text) => printed.push(text));

    expect(printed).toHaveLength(1);
    expect(printed[0]).toContain("archon:migration");
  });
});
