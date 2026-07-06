import type { ApprovalDecision, ApprovalGatePort, ApprovalRequestInput, ApprovalResult, ApprovalStatus } from "@archon/approval";
import { hashDiff } from "@archon/approval";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { mkdirSync } from "node:fs";

export interface PendingApproval {
  actionId: string;
  sessionId: string;
  toolName: string;
  description: string;
  diff: string;
  diffHash: string;
  policyDecisionId: string;
  requestedAt: Date;
  requiredRole?: string;
}

interface PendingEntry {
  request: ApprovalRequestInput;
  requestedAt: Date;
  resolve: (result: ApprovalResult) => void;
  timeout: NodeJS.Timeout;
}

interface StoredPendingEntry {
  request: ApprovalRequestInput;
  requestedAt: Date;
}

export interface ApprovalRequestStore {
  set(actionId: string, entry: StoredPendingEntry): void;
  get(actionId: string): StoredPendingEntry | undefined;
  delete(actionId: string): boolean;
  list(): StoredPendingEntry[];
}

export class InMemoryApprovalRequestStore implements ApprovalRequestStore {
  private readonly entries = new Map<string, StoredPendingEntry>();

  public set(actionId: string, entry: StoredPendingEntry): void {
    this.entries.set(actionId, entry);
  }

  public get(actionId: string): StoredPendingEntry | undefined {
    return this.entries.get(actionId);
  }

  public delete(actionId: string): boolean {
    return this.entries.delete(actionId);
  }

  public list(): StoredPendingEntry[] {
    return [...this.entries.values()];
  }
}

export class JsonFileApprovalRequestStore implements ApprovalRequestStore {
  public constructor(private readonly path: string) {
    mkdirSync(dirname(path), { recursive: true });
    if (!existsSync(path)) {
      writeFileSync(path, "[]", "utf8");
    }
  }

  public set(actionId: string, entry: StoredPendingEntry): void {
    const entries = this.read().filter(([storedActionId]) => storedActionId !== actionId);
    entries.push([actionId, entry]);
    this.write(entries);
  }

  public get(actionId: string): StoredPendingEntry | undefined {
    return this.read().find(([storedActionId]) => storedActionId === actionId)?.[1];
  }

  public delete(actionId: string): boolean {
    const entries = this.read();
    const next = entries.filter(([storedActionId]) => storedActionId !== actionId);
    this.write(next);
    return next.length !== entries.length;
  }

  public list(): StoredPendingEntry[] {
    return this.read().map(([, entry]) => entry);
  }

  private read(): Array<[string, StoredPendingEntry]> {
    const parsed = JSON.parse(readFileSync(this.path, "utf8")) as Array<[string, { request: ApprovalRequestInput; requestedAt: string }]>;
    return parsed.map(([actionId, entry]) => [actionId, { request: entry.request, requestedAt: new Date(entry.requestedAt) }]);
  }

  private write(entries: Array<[string, StoredPendingEntry]>): void {
    writeFileSync(
      this.path,
      JSON.stringify(entries.map(([actionId, entry]) => [actionId, { request: entry.request, requestedAt: entry.requestedAt.toISOString() }])),
      "utf8"
    );
  }
}

export type ApprovalNotificationSink = (approval: PendingApproval) => void | Promise<void>;

const DEFAULT_TIMEOUT_MILLIS = 30 * 60 * 1000;

/**
 * REST-driven approval gate for server mode (W12-1/W15 groundwork). Unlike the
 * CLI's synchronous `ApprovalGate`, tool execution here suspends until a human
 * calls `decide()` (normally via POST /api/v1/approvals/:actionId/decision) or
 * the request times out. Requests are held in memory only; a server restart
 * stores pending approval metadata through an injected store so another
 * replica can list and decide the same request after a process loss. The
 * in-flight Promise is still process-local; callers retry from audit/session
 * state after replica loss, while the human-facing approval does not vanish.
 */
export class QueuedApprovalGate implements ApprovalGatePort {
  private readonly pending = new Map<string, PendingEntry>();

  public constructor(
    private readonly timeoutMillis: number = DEFAULT_TIMEOUT_MILLIS,
    private readonly store: ApprovalRequestStore = new JsonFileApprovalRequestStore(process.env.ARCHON_APPROVAL_STORE_PATH ?? "/tmp/archon-approvals.json"),
    private readonly notificationSinks: readonly ApprovalNotificationSink[] = []
  ) {}

  public request(input: ApprovalRequestInput): Promise<ApprovalResult> {
    return new Promise<ApprovalResult>((resolve) => {
      const requestedAt = new Date();
      const timeout = setTimeout(() => {
        this.pending.delete(input.actionId);
        this.store.delete(input.actionId);
        resolve(this.result(input, "timeout", "system", requestedAt));
      }, input.timeoutMillis ?? this.timeoutMillis);
      this.pending.set(input.actionId, { request: input, requestedAt, resolve, timeout });
      this.store.set(input.actionId, { request: input, requestedAt });
      const approval = this.toPendingApproval({ request: input, requestedAt });
      for (const sink of this.notificationSinks) {
        void Promise.resolve(sink(approval)).catch(() => undefined);
      }
    });
  }

  public list(): PendingApproval[] {
    return this.store.list().map((entry) => this.toPendingApproval(entry));
  }

  public get(actionId: string): PendingApproval | undefined {
    const entry = this.store.get(actionId);
    return entry ? this.toPendingApproval(entry) : undefined;
  }

  public decide(actionId: string, decision: ApprovalDecision, approverId: string, reason?: string): boolean {
    const entry = this.pending.get(actionId);
    if (!entry) {
      return this.store.delete(actionId);
    }
    clearTimeout(entry.timeout);
    this.pending.delete(actionId);
    this.store.delete(actionId);
    entry.resolve(this.result(entry.request, decision === "approve" ? "approved" : "rejected", approverId, entry.requestedAt, reason));
    return true;
  }

  private toPendingApproval({ request, requestedAt }: StoredPendingEntry): PendingApproval {
    return {
      actionId: request.actionId,
      sessionId: request.sessionId,
      toolName: request.toolName,
      description: request.description,
      diff: request.diff,
      diffHash: hashDiff(request.diff),
      policyDecisionId: request.policyDecisionId,
      requestedAt,
      ...(request.requiredRole ? { requiredRole: request.requiredRole } : {})
    };
  }

  private result(input: ApprovalRequestInput, status: ApprovalStatus, approverId: string, requestedAt: Date, reason?: string): ApprovalResult {
    const decidedAt = new Date();
    return {
      status,
      actionId: input.actionId,
      approverId,
      decidedAt,
      diffHash: hashDiff(input.diff),
      policyDecisionId: input.policyDecisionId,
      latencyMillis: Math.max(0, decidedAt.getTime() - requestedAt.getTime()),
      ...(reason ? { reason } : {})
    };
  }
}
