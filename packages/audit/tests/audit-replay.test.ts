import { describe, expect, test } from "vitest";
import { renderReplay } from "../src/index.js";
import type { AuditEvent } from "@archon/core";

function event(partial: Partial<AuditEvent> & Pick<AuditEvent, "seq" | "eventType" | "payload">): AuditEvent {
  return {
    id: `audit_sess_1_${String(partial.seq)}`,
    sessionId: "sess_1",
    actorId: "user-1",
    prevHash: "prev",
    hash: "hash",
    keyId: "key1",
    alg: "ed25519",
    signature: "sig",
    timestamp: new Date("2026-07-04T10:00:00.000Z"),
    ...partial
  };
}

describe("renderReplay", () => {
  test("replays prompts, decisions, tool calls, and approvals in order", () => {
    const events: AuditEvent[] = [
      event({ seq: 1, eventType: "session_start", payload: { workdir: "/workspace" } }),
      event({
        seq: 2,
        eventType: "llm_request",
        payload: { provider: "anthropic", model: "claude-test", message: "please write to README.md" }
      }),
      event({
        seq: 3,
        eventType: "llm_response",
        payload: { provider: "anthropic", model: "claude-test", content: "{\"tool\":\"file_write\"}" }
      }),
      event({
        seq: 4,
        eventType: "policy_decision",
        payload: { tool: "file_write", ring: 2, decision: { decision: "require_approval", matchedRuleId: "approve-writes" } }
      }),
      event({
        seq: 5,
        eventType: "approval_requested",
        payload: { actionId: "act_1", tool: "file_write", description: "Write README.md" }
      }),
      event({
        seq: 6,
        eventType: "approval_granted",
        actorId: "alice@example.test",
        payload: { actionId: "act_1", tool: "file_write", approverId: "alice@example.test" }
      }),
      event({ seq: 7, eventType: "tool_call_completed", payload: { tool: "file_write", ring: 2, ok: true } }),
      event({ seq: 8, eventType: "session_end", payload: { status: "completed" } })
    ];

    const lines = renderReplay(events);

    expect(lines).toEqual([
      "[1] 2026-07-04T10:00:00.000Z SESSION_START user-1 workdir=/workspace",
      '[2] 2026-07-04T10:00:00.000Z LLM_REQUEST  user-1 anthropic/claude-test: "please write to README.md"',
      '[3] 2026-07-04T10:00:00.000Z LLM_RESPONSE user-1 anthropic/claude-test: "{"tool":"file_write"}"',
      "[4] 2026-07-04T10:00:00.000Z POLICY      user-1 file_write ring2 -> require_approval (rule: approve-writes)",
      "[5] 2026-07-04T10:00:00.000Z APPROVAL_REQ user-1 file_write: Write README.md",
      "[6] 2026-07-04T10:00:00.000Z APPROVAL_OK alice@example.test file_write approved by alice@example.test",
      "[7] 2026-07-04T10:00:00.000Z TOOL_DONE   user-1 file_write ring2 ok",
      "[8] 2026-07-04T10:00:00.000Z SESSION_END user-1 status=completed"
    ]);
  });

  test("renders a tool denial and an approval rejection", () => {
    const events: AuditEvent[] = [
      event({ seq: 1, eventType: "tool_call_denied", payload: { tool: "bash", code: "POLICY_DENIED", reason: "no rule matched" } }),
      event({
        seq: 2,
        eventType: "approval_rejected",
        actorId: "bob@example.test",
        payload: { actionId: "act_2", tool: "file_write", approverId: "bob@example.test" }
      })
    ];

    expect(renderReplay(events)).toEqual([
      "[1] 2026-07-04T10:00:00.000Z TOOL_DENIED user-1 bash POLICY_DENIED: no rule matched",
      "[2] 2026-07-04T10:00:00.000Z APPROVAL_NO bob@example.test file_write rejected by bob@example.test"
    ]);
  });

  test("returns an empty replay for no events", () => {
    expect(renderReplay([])).toEqual([]);
  });
});
