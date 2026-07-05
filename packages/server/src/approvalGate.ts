import type { ApprovalDecision, ApprovalGatePort, ApprovalRequestInput, ApprovalResult, ApprovalStatus } from "@archon/approval";
import { hashDiff } from "@archon/approval";

export interface PendingApproval {
  actionId: string;
  sessionId: string;
  toolName: string;
  description: string;
  diff: string;
  diffHash: string;
  policyDecisionId: string;
  requestedAt: Date;
}

interface PendingEntry {
  request: ApprovalRequestInput;
  requestedAt: Date;
  resolve: (result: ApprovalResult) => void;
  timeout: NodeJS.Timeout;
}

const DEFAULT_TIMEOUT_MILLIS = 30 * 60 * 1000;

/**
 * REST-driven approval gate for server mode (W12-1/W15 groundwork). Unlike the
 * CLI's synchronous `ApprovalGate`, tool execution here suspends until a human
 * calls `decide()` (normally via POST /api/v1/approvals/:actionId/decision) or
 * the request times out. Requests are held in memory only; a server restart
 * loses pending approvals (acceptable for Phase 2 — durable approval state is
 * tracked via the audit log, which the caller re-emits on retry).
 */
export class QueuedApprovalGate implements ApprovalGatePort {
  private readonly pending = new Map<string, PendingEntry>();

  public constructor(private readonly timeoutMillis: number = DEFAULT_TIMEOUT_MILLIS) {}

  public request(input: ApprovalRequestInput): Promise<ApprovalResult> {
    return new Promise<ApprovalResult>((resolve) => {
      const requestedAt = new Date();
      const timeout = setTimeout(() => {
        this.pending.delete(input.actionId);
        resolve(this.result(input, "timeout", "system", requestedAt));
      }, input.timeoutMillis ?? this.timeoutMillis);
      this.pending.set(input.actionId, { request: input, requestedAt, resolve, timeout });
    });
  }

  public list(): PendingApproval[] {
    return [...this.pending.values()].map(({ request, requestedAt }) => ({
      actionId: request.actionId,
      sessionId: request.sessionId,
      toolName: request.toolName,
      description: request.description,
      diff: request.diff,
      diffHash: hashDiff(request.diff),
      policyDecisionId: request.policyDecisionId,
      requestedAt
    }));
  }

  public decide(actionId: string, decision: ApprovalDecision, approverId: string): boolean {
    const entry = this.pending.get(actionId);
    if (!entry) {
      return false;
    }
    clearTimeout(entry.timeout);
    this.pending.delete(actionId);
    entry.resolve(this.result(entry.request, decision === "approve" ? "approved" : "rejected", approverId, entry.requestedAt));
    return true;
  }

  private result(input: ApprovalRequestInput, status: ApprovalStatus, approverId: string, requestedAt: Date): ApprovalResult {
    const decidedAt = new Date();
    return {
      status,
      actionId: input.actionId,
      approverId,
      decidedAt,
      diffHash: hashDiff(input.diff),
      policyDecisionId: input.policyDecisionId,
      latencyMillis: Math.max(0, decidedAt.getTime() - requestedAt.getTime())
    };
  }
}
