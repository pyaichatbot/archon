import { createHash } from "node:crypto";

export type ApprovalDecision = "approve" | "reject";
export type ApprovalStatus = "approved" | "rejected" | "timeout";

export interface ApprovalPrompt {
  sessionId: string;
  actionId: string;
  toolName: string;
  description: string;
  diff: string;
  diffHash: string;
  policyDecisionId: string;
  timeoutMillis: number;
}

export interface ApprovalRequestInput {
  sessionId: string;
  actionId: string;
  toolName: string;
  description: string;
  diff: string;
  policyDecisionId: string;
  timeoutMillis?: number;
  requiredRole?: string;
}

export interface ApprovalResult {
  status: ApprovalStatus;
  actionId: string;
  approverId: string;
  decidedAt: Date;
  diffHash: string;
  policyDecisionId: string;
  latencyMillis: number;
  reason?: string;
}

export interface ApprovalGatePort {
  request(input: ApprovalRequestInput): Promise<ApprovalResult>;
}

export interface ApprovalGateOptions {
  approverId: string;
  decide(prompt: ApprovalPrompt): Promise<ApprovalDecision>;
  now?: () => Date;
  timeoutMillis?: number;
}

const DEFAULT_TIMEOUT_MILLIS = 30 * 60 * 1000;

export class ApprovalGate implements ApprovalGatePort {
  private readonly now: () => Date;
  private readonly timeoutMillis: number;

  public constructor(private readonly options: ApprovalGateOptions) {
    this.now = options.now ?? (() => new Date());
    this.timeoutMillis = options.timeoutMillis ?? DEFAULT_TIMEOUT_MILLIS;
  }

  public async request(input: ApprovalRequestInput): Promise<ApprovalResult> {
    const started = performance.now();
    const timeoutMillis = input.timeoutMillis ?? this.timeoutMillis;
    const prompt: ApprovalPrompt = {
      ...input,
      diffHash: hashDiff(input.diff),
      timeoutMillis
    };
    let decision: ApprovalDecision | "timeout";
    try {
      decision = await raceWithTimeout(this.options.decide(prompt), timeoutMillis);
    } catch {
      decision = "reject";
    }
    const status: ApprovalStatus =
      decision === "timeout" ? "timeout" : decision === "approve" ? "approved" : "rejected";
    return {
      status,
      actionId: input.actionId,
      approverId: this.options.approverId,
      decidedAt: this.now(),
      diffHash: prompt.diffHash,
      policyDecisionId: input.policyDecisionId,
      latencyMillis: Math.max(0, Math.round(performance.now() - started))
    };
  }
}

export function hashDiff(diff: string): string {
  return createHash("sha256").update(diff, "utf8").digest("hex");
}

async function raceWithTimeout(
  decision: Promise<ApprovalDecision>,
  timeoutMillis: number
): Promise<ApprovalDecision | "timeout"> {
  let timeout: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      decision,
      new Promise<"timeout">((resolve) => {
        timeout = setTimeout(() => {
          resolve("timeout");
        }, timeoutMillis);
      })
    ]);
  } finally {
    if (timeout) {
      clearTimeout(timeout);
    }
  }
}
