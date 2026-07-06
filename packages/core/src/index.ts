export type SessionStatus = "created" | "active" | "paused" | "terminated" | "archived";

export type ModelProvider = "anthropic" | "openai" | "azure" | "gemini" | "bedrock" | "openai_compatible";

export interface ModelConfig {
  gateway: "litellm" | "direct";
  provider: ModelProvider;
  model: string;
  maxTokens: number;
  temperature: number;
  contextBudgetFraction: number;
}

export interface SessionConfig {
  agentId: string;
  userId: string;
  workdir: string;
  model: ModelConfig;
  tools: { allowed: string[] };
  approvals: { mode: "manual" | "disabled" };
}

export interface Session {
  id: string;
  userId: string;
  agentId: string;
  status: SessionStatus;
  workdir: string;
  createdAt: Date;
  updatedAt: Date;
  terminatedAt?: Date;
  metadata: Record<string, unknown>;
}

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  costUsd: number;
  provider: string;
  model: string;
}

export type AuditEventType =
  | "session_start"
  | "session_end"
  | "session_pause"
  | "session_resume"
  | "context_built"
  | "llm_request"
  | "llm_response"
  | "tool_call_requested"
  | "tool_call_permitted"
  | "tool_call_denied"
  | "tool_call_completed"
  | "approval_requested"
  | "approval_granted"
  | "approval_rejected"
  | "approval_timeout"
  | "skill_loaded"
  | "skill_rejected"
  | "memory_read"
  | "memory_write"
  | "policy_decision"
  | "kill_switch_triggered"
  | "phase_transition"
  | "verification_passed"
  | "verification_failed"
  | "git_commit"
  | "pr_created"
  | "mcp_server_connected"
  | "mcp_server_connection_refused"
  | "mcp_tool_imported"
  | "mcp_tool_description_changed"
  | "key_rotation"
  | "compliance_report_generated"
  | "erasure_requested";

export interface AuditEvent {
  id: string;
  sessionId: string;
  seq: number;
  eventType: AuditEventType;
  actorId: string;
  traceId?: string;
  payload: Record<string, unknown>;
  prevHash: string;
  hash: string;
  keyId: string;
  alg: "ed25519" | "ml-dsa-65";
  signature: string;
  timestamp: Date;
}

export interface AuditFilter {
  sessionId?: string;
}

export interface VerificationResult {
  ok: boolean;
  errors: string[];
  eventsVerified: number;
  signaturesValid: boolean;
  keyIds: string[];
  firstFailureSeq?: number;
}

export type AuditAppendInput = Omit<AuditEvent, "id" | "seq" | "prevHash" | "hash" | "keyId" | "alg" | "signature">;

export interface AuditStore {
  append(event: AuditAppendInput): Promise<AuditEvent>;
  query(filter: AuditFilter): Promise<AuditEvent[]>;
  verify(sessionId: string): Promise<VerificationResult>;
}

export interface AuditEmitter {
  emit(event: AuditAppendInput): Promise<void>;
}

export type ExecutionRing = 0 | 1 | 2 | 3;

export interface PolicyDecisionStub {
  id: string;
  decision: "allow" | "deny" | "require_approval" | "require_human_loop";
  matchedRuleId: string | undefined;
  reason: string;
  severity: "info" | "low" | "medium" | "high" | "critical";
  latencyMicros: number;
  policyVersion?: string;
  engine?: string;
  workerThread?: boolean;
}

export interface ExecutionContext {
  sessionId: string;
  userId: string;
  workdir: string;
  auditEmitter: AuditEmitter;
  isKilled?: () => boolean;
  /**
   * Distinct identity of the agent acting on the user's behalf (W13-5).
   * Optional and additive so existing single-identity callers keep working;
   * when present, audit consumers can attribute an action to both the human
   * (`userId`) and the agent (`agentId`) instead of collapsing them into one
   * actor, which is required for enterprise audit trails (AR-03).
   */
  agentId?: string;
}

export interface ToolResult {
  content: string | Record<string, unknown>;
  metadata?: {
    bytesRead?: number;
    bytesWritten?: number;
    duration?: number;
    path?: string;
    diffHash?: string;
  };
  error?: {
    code: string;
    message: string;
    hint?: string;
  };
}

export class InvalidSessionTransitionError extends Error {
  public readonly code = "INVALID_SESSION_TRANSITION";

  public constructor(
    public readonly from: SessionStatus,
    public readonly to: SessionStatus
  ) {
    super(`Cannot transition session from ${from} to ${to}`);
    this.name = "InvalidSessionTransitionError";
  }
}

export class SessionNotFoundError extends Error {
  public readonly code = "SESSION_NOT_FOUND";

  public constructor(public readonly sessionId: string) {
    super(`Session not found: ${sessionId}`);
    this.name = "SessionNotFoundError";
  }
}

export interface AgentSessionRuntime {
  start(config: SessionConfig): Promise<Session>;
  pause(sessionId: string): Promise<void>;
  resume(sessionId: string): Promise<Session>;
  terminate(sessionId: string, reason: string): Promise<void>;
  kill(sessionId: string, options: KillSessionOptions): Promise<Session>;
  getSession(sessionId: string): Promise<Session>;
}

export interface CompensationResult {
  action: string;
  status: "completed" | "failed";
  detail?: string;
}

export interface KillSessionOptions {
  actorId: string;
  reason: string;
  compensate?: () => Promise<CompensationResult[]>;
}

const allowedTransitions: ReadonlyMap<SessionStatus, ReadonlySet<SessionStatus>> = new Map([
  ["created", new Set(["active"])],
  ["active", new Set(["paused", "terminated"])],
  ["paused", new Set(["active", "terminated"])],
  ["terminated", new Set(["archived"])],
  ["archived", new Set()]
]);

let nextSessionNumber = 1;

export class InMemoryAgentSessionRuntime implements AgentSessionRuntime {
  private readonly sessions = new Map<string, Session>();

  public start(config: SessionConfig): Promise<Session> {
    const now = new Date();
    const session: Session = {
      id: `sess_${String(nextSessionNumber++).padStart(6, "0")}`,
      userId: config.userId,
      agentId: config.agentId,
      status: "created",
      workdir: config.workdir,
      createdAt: now,
      updatedAt: now,
      metadata: {
        model: config.model.model,
        gateway: config.model.gateway,
        allowedTools: [...config.tools.allowed]
      }
    };
    this.sessions.set(session.id, session);
    return Promise.resolve(cloneSession(session));
  }

  public async activate(sessionId: string): Promise<Session> {
    const session = await this.getSession(sessionId);
    if (session.status !== "created") {
      throw new InvalidSessionTransitionError(session.status, "active");
    }
    return this.transition(sessionId, "active");
  }

  public async pause(sessionId: string): Promise<void> {
    await this.transition(sessionId, "paused");
  }

  public async resume(sessionId: string): Promise<Session> {
    const session = await this.getSession(sessionId);
    if (session.status !== "paused") {
      throw new InvalidSessionTransitionError(session.status, "active");
    }
    return this.transition(sessionId, "active");
  }

  public async terminate(sessionId: string, reason: string): Promise<void> {
    const session = await this.transition(sessionId, "terminated");
    session.metadata = { ...session.metadata, terminationReason: reason };
    this.sessions.set(session.id, session);
  }

  public async kill(sessionId: string, options: KillSessionOptions): Promise<Session> {
    const before = await this.getSession(sessionId);
    if (before.status !== "active" && before.status !== "paused") {
      throw new InvalidSessionTransitionError(before.status, "terminated");
    }
    const killed = await this.transition(sessionId, "terminated");
    let compensation: CompensationResult[] = [];
    if (options.compensate) {
      try {
        compensation = await options.compensate();
      } catch (error) {
        compensation = [
          {
            action: "compensation",
            status: "failed",
            detail: error instanceof Error ? error.message : "Unknown compensation failure"
          }
        ];
      }
    }
    const updated: Session = {
      ...killed,
      metadata: {
        ...killed.metadata,
        terminationReason: "kill_switch",
        killedBy: options.actorId,
        killReason: options.reason,
        compensation
      }
    };
    this.sessions.set(sessionId, updated);
    return cloneSession(updated);
  }

  public async archive(sessionId: string): Promise<Session> {
    return this.transition(sessionId, "archived");
  }

  public getSession(sessionId: string): Promise<Session> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return Promise.reject(new SessionNotFoundError(sessionId));
    }
    return Promise.resolve(cloneSession(session));
  }

  private transition(sessionId: string, to: SessionStatus): Promise<Session> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return Promise.reject(new SessionNotFoundError(sessionId));
    }
    const legalTargets = allowedTransitions.get(session.status) ?? new Set<SessionStatus>();
    if (!legalTargets.has(to)) {
      return Promise.reject(new InvalidSessionTransitionError(session.status, to));
    }
    const updated: Session = {
      ...session,
      status: to,
      updatedAt: new Date(),
      ...(to === "terminated" ? { terminatedAt: new Date() } : {})
    };
    this.sessions.set(sessionId, updated);
    return Promise.resolve(cloneSession(updated));
  }
}

function cloneSession(session: Session): Session {
  return {
    ...session,
    metadata: structuredClone(session.metadata)
  };
}
