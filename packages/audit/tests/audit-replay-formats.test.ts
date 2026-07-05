import { describe, expect, test } from "vitest";
import { renderReplayDocument, renderReplayJson } from "../src/index.js";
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

describe("Week 10 replay formats", () => {
  test("renders redacted machine-readable replay JSON", () => {
    const replay = renderReplayJson([
      event({ seq: 1, eventType: "llm_request", payload: { message: "token sk-test-secret and normal text" } }),
      event({ seq: 2, eventType: "policy_decision", traceId: "trace-1", payload: { decision: { decision: "deny" } } })
    ]);

    expect(replay).toMatchObject({
      sessionId: "sess_1",
      format: "json",
      events: [
        { seq: 1, payload: { message: "token [REDACTED] and normal text" } },
        { seq: 2, traceId: "trace-1" }
      ]
    });
  });

  test("renders self-contained HTML replay without unredacted secrets", () => {
    const html = renderReplayDocument([
      event({ seq: 1, eventType: "session_start", payload: { workdir: "/workspace" } }),
      event({ seq: 2, eventType: "llm_request", payload: { message: "api_key=sk-live-secret" } })
    ]);

    expect(html).toContain("<!doctype html>");
    expect(html).toContain("SESSION_START");
    expect(html).toContain("[REDACTED]");
    expect(html).not.toContain("sk-live-secret");
    expect(html).not.toContain("<script src=");
  });
});
