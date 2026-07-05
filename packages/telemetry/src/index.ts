import type { AuditAppendInput, AuditEmitter } from "@archon/core";
import { SpanStatusCode, trace } from "@opentelemetry/api";

export interface TelemetrySpan {
  name: string;
  traceId: string;
  attributes: Record<string, string | number | boolean>;
  startedAt: Date;
  endedAt: Date;
}

export interface TelemetryMetrics {
  denials: number;
  approvalLatencyMs: { count: number; p95: number };
  policyFalsePositiveRatio: number;
  costPerSessionUsd: number;
}

export const telemetryAlertThresholds = {
  denialsPerMinute: 20,
  approvalLatencyP95Ms: 30_000,
  policyFalsePositiveRatio: 0.1,
  costPerSessionUsd: 10
} as const;

export class InMemoryTelemetry {
  public readonly spans: TelemetrySpan[] = [];
  private denials = 0;
  private falsePositives = 0;
  private feedbackCount = 0;
  private sessionCostUsd = 0;
  private readonly approvalLatencies: number[] = [];

  public constructor(private readonly config: { traceId: string }) {}

  public withSpan<T>(name: string, attributes: Record<string, unknown>, run: () => T): T {
    const startedAt = new Date();
    const sanitized = scrubAttributes(attributes);
    const tracer = trace.getTracer("@archon/telemetry");
    try {
      return tracer.startActiveSpan(name, { attributes: sanitized }, (span) => {
        try {
          const result = run();
          span.setStatus({ code: SpanStatusCode.OK });
          return result;
        } catch (error) {
          span.setStatus({ code: SpanStatusCode.ERROR, message: error instanceof Error ? error.message : "Unknown error" });
          throw error;
        } finally {
          span.end();
        }
      });
    } finally {
      this.spans.push({
        name,
        traceId: this.config.traceId,
        attributes: sanitized,
        startedAt,
        endedAt: new Date()
      });
    }
  }

  public auditEvent(event: AuditAppendInput): AuditAppendInput {
    return { ...event, traceId: this.config.traceId };
  }

  public wrapAuditEmitter(emitter: AuditEmitter): AuditEmitter {
    return {
      emit: async (event) => {
        const traced = this.auditEvent(event);
        this.recordMetricsFromAuditEvent(traced);
        await emitter.emit(traced);
      }
    };
  }

  public recordDenial(): void {
    this.denials += 1;
  }

  public recordApprovalLatency(latencyMs: number): void {
    this.approvalLatencies.push(latencyMs);
  }

  public recordPolicyFeedback(feedback: { falsePositive: boolean }): void {
    this.feedbackCount += 1;
    if (feedback.falsePositive) {
      this.falsePositives += 1;
    }
  }

  public recordSessionCost(costUsd: number): void {
    this.sessionCostUsd += costUsd;
  }

  public recordMetricsFromAuditEvent(event: AuditAppendInput): void {
    const payload = event.payload;
    if (event.eventType === "policy_decision" && isRecord(payload.decision)) {
      const decision = payload.decision.decision;
      if (decision === "deny") {
        this.recordDenial();
      }
    }
    if (
      (event.eventType === "approval_granted" || event.eventType === "approval_rejected" || event.eventType === "approval_timeout") &&
      typeof payload.latencyMillis === "number"
    ) {
      this.recordApprovalLatency(payload.latencyMillis);
    }
    if (isRecord(payload.usage) && typeof payload.usage.costUsd === "number") {
      this.recordSessionCost(payload.usage.costUsd);
    }
  }

  public exportMetrics(): TelemetryMetrics {
    return {
      denials: this.denials,
      approvalLatencyMs: {
        count: this.approvalLatencies.length,
        p95: percentile(this.approvalLatencies, 0.95)
      },
      policyFalsePositiveRatio: this.feedbackCount === 0 ? 0 : this.falsePositives / this.feedbackCount,
      costPerSessionUsd: this.sessionCostUsd
    };
  }
}

function scrubAttributes(attributes: Record<string, unknown>): Record<string, string | number | boolean> {
  const scrubbed: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(attributes)) {
    if (typeof value === "string") {
      scrubbed[key] = redact(value);
    } else if (typeof value === "number" || typeof value === "boolean") {
      scrubbed[key] = value;
    }
  }
  return scrubbed;
}

function redact(value: string): string {
  return /sk-[A-Za-z0-9_-]+/u.test(value) ? "[REDACTED]" : value;
}

function percentile(values: number[], pct: number): number {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.ceil(pct * sorted.length) - 1] ?? sorted.at(-1) ?? 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
