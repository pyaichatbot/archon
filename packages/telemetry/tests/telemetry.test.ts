import { describe, expect, test } from "vitest";
import { InMemoryTelemetry, telemetryAlertThresholds } from "../src/index.js";
import type { AuditAppendInput } from "@archon/core";

describe("OpenTelemetry-compatible telemetry", () => {
  test("creates scrubbed critical-path spans and attaches trace IDs to audit event inputs", () => {
    const telemetry = new InMemoryTelemetry({ traceId: "trace-123" });

    const event = telemetry.withSpan("policy.eval", { prompt: "secret sk-test-secret", tool: "file_read" }, () =>
      telemetry.auditEvent({
        sessionId: "sess_1",
        eventType: "policy_decision",
        actorId: "user-1",
        payload: { ok: true },
        timestamp: new Date("2026-07-04T10:00:00.000Z")
      })
    );

    expect(event.traceId).toBe("trace-123");
    expect(telemetry.spans).toEqual([
      expect.objectContaining({
        name: "policy.eval",
        traceId: "trace-123",
        attributes: { prompt: "[REDACTED]", tool: "file_read" }
      })
    ]);
  });

  test("exports core metrics with documented alert thresholds", () => {
    const telemetry = new InMemoryTelemetry({ traceId: "trace-123" });

    telemetry.recordDenial();
    telemetry.recordApprovalLatency(2500);
    telemetry.recordPolicyFeedback({ falsePositive: true });
    telemetry.recordSessionCost(1.25);

    expect(telemetry.exportMetrics()).toMatchObject({
      denials: 1,
      approvalLatencyMs: { count: 1, p95: 2500 },
      policyFalsePositiveRatio: 1,
      costPerSessionUsd: 1.25
    });
    expect(telemetryAlertThresholds.denialsPerMinute).toBeGreaterThan(0);
    expect(telemetryAlertThresholds.approvalLatencyP95Ms).toBeGreaterThan(0);
    expect(telemetryAlertThresholds.policyFalsePositiveRatio).toBeGreaterThan(0);
    expect(telemetryAlertThresholds.costPerSessionUsd).toBeGreaterThan(0);
  });

  test("wraps audit emitters to attach trace IDs and record runtime metrics", async () => {
    const emitted: AuditAppendInput[] = [];
    const telemetry = new InMemoryTelemetry({ traceId: "trace-runtime" });
    const emitter = telemetry.wrapAuditEmitter({
      emit: (event) => {
        emitted.push(event);
        return Promise.resolve();
      }
    });

    await emitter.emit({
      sessionId: "sess_1",
      eventType: "policy_decision",
      actorId: "user-1",
      payload: { decision: { decision: "deny" } },
      timestamp: new Date("2026-07-04T10:00:00.000Z")
    });
    await emitter.emit({
      sessionId: "sess_1",
      eventType: "approval_granted",
      actorId: "user-1",
      payload: { latencyMillis: 750 },
      timestamp: new Date("2026-07-04T10:00:01.000Z")
    });
    await emitter.emit({
      sessionId: "sess_1",
      eventType: "llm_response",
      actorId: "user-1",
      payload: { usage: { costUsd: 0.25 } },
      timestamp: new Date("2026-07-04T10:00:02.000Z")
    });

    expect(emitted.every((event) => event.traceId === "trace-runtime")).toBe(true);
    expect(telemetry.exportMetrics()).toMatchObject({
      denials: 1,
      approvalLatencyMs: { count: 1, p95: 750 },
      costPerSessionUsd: 0.25
    });
  });
});
