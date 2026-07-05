import { createHash } from "node:crypto";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AuditEmitter, PolicyDecisionStub } from "@archon/core";

export type WorkflowPhase = "DISCUSS" | "PLAN" | "EXECUTE" | "VERIFY";
export type VerificationStatus = "verified" | "unverified";

export interface GitPort {
  isRepository(): Promise<boolean>;
  commit(paths: string[], message: string): Promise<string>;
}

export interface PhasePolicyEvaluator {
  evaluate(request: {
    toolName: string;
    category: "write";
    ring: 2;
    params: Record<string, unknown>;
    workdir: string;
  }): PolicyDecisionStub;
}

export interface WorkflowManagerOptions {
  workdir: string;
  sessionId: string;
  actorId: string;
  auditEmitter: AuditEmitter;
  git?: GitPort;
  commitOnPlan?: boolean;
  now?: () => Date;
}

export interface PlanArtifact {
  id: string;
  path: string;
  committed: boolean;
  commitId?: string;
}

export interface VerificationCheck {
  name: string;
  run(): Promise<{ ok: boolean; output: string }>;
}

export interface VerificationArtifact {
  planId: string;
  path: string;
  status: VerificationStatus;
  checks: Array<{ name: string; ok: boolean; output: string }>;
}

interface WorkflowState {
  activePlanId?: string;
  phase: WorkflowPhase;
  updatedAt: string;
  planCommitted: boolean;
  gitRepository: boolean;
  commitId?: string;
}

export class WorkflowPolicyDeniedError extends Error {
  public constructor(public readonly decision: PolicyDecisionStub) {
    super(decision.reason);
    this.name = "WorkflowPolicyDeniedError";
  }
}

export class InvalidWorkflowPhaseError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "InvalidWorkflowPhaseError";
  }
}

export class WorkflowManager {
  private readonly now: () => Date;
  private readonly commitOnPlan: boolean;

  public constructor(private readonly options: WorkflowManagerOptions) {
    this.now = options.now ?? (() => new Date());
    this.commitOnPlan = options.commitOnPlan ?? true;
  }

  public async ensureSchema(): Promise<void> {
    await mkdir(join(this.options.workdir, ".archon", "plan"), { recursive: true });
    await mkdir(join(this.options.workdir, ".archon", "verify"), { recursive: true });
    await mkdir(join(this.options.workdir, ".archon", "state"), { recursive: true });
  }

  public async plan(task: string, discussion: string): Promise<PlanArtifact> {
    await this.ensureSchema();
    const id = planId(task);
    const relativePlanPath = `.archon/plan/${id}.md`;
    const statePath = ".archon/state/workflow.json";
    const createdAt = this.now().toISOString();
    await writeFile(
      join(this.options.workdir, relativePlanPath),
      `# Plan ${id}\n\n- task: ${task}\n- created_at: ${createdAt}\n\n## Discussion\n${discussion}\n`,
      "utf8"
    );

    let committed = false;
    let commitId: string | undefined;
    const gitRepository = this.options.git ? await this.options.git.isRepository() : false;
    await this.writeState({
      activePlanId: id,
      phase: "PLAN",
      updatedAt: createdAt,
      planCommitted: this.commitOnPlan && gitRepository,
      gitRepository
    });
    if (this.commitOnPlan && gitRepository && this.options.git) {
      try {
        commitId = await this.options.git.commit([relativePlanPath, statePath], `archon plan ${id}`);
      } catch (error) {
        await this.writeState({ activePlanId: id, phase: "PLAN", updatedAt: createdAt, planCommitted: false, gitRepository });
        throw error;
      }
      committed = true;
      await this.options.auditEmitter.emit({
        sessionId: this.options.sessionId,
        eventType: "git_commit",
        actorId: this.options.actorId,
        payload: { planId: id, commitId, paths: [relativePlanPath, statePath] },
        timestamp: this.now()
      });
    }

    await this.emitTransition("DISCUSS", "PLAN", id, { committed, commitId });
    return { id, path: join(this.options.workdir, relativePlanPath), committed, ...(commitId ? { commitId } : {}) };
  }

  public async execute(planId: string, policy: PhasePolicyEvaluator): Promise<void> {
    const state = await this.requireState(planId, "PLAN");
    await this.requirePlanArtifact(planId);
    if (this.commitOnPlan && state.gitRepository && !state.planCommitted) {
      throw new InvalidWorkflowPhaseError(`Plan ${planId} must be committed before execution.`);
    }
    const decision = policy.evaluate({
      toolName: "workflow_execute",
      category: "write",
      ring: 2,
      params: { planId },
      workdir: this.options.workdir
    });
    if (decision.decision !== "allow") {
      throw new WorkflowPolicyDeniedError(decision);
    }
    await this.writeState({ ...state, phase: "EXECUTE", updatedAt: this.now().toISOString() });
    await this.emitTransition("PLAN", "EXECUTE", planId, { policyDecision: decision });
  }

  public async verify(planId: string, checks: VerificationCheck[]): Promise<VerificationArtifact> {
    await this.ensureSchema();
    const state = await this.requireState(planId, "EXECUTE");
    await this.requirePlanArtifact(planId);
    const results = [];
    for (const check of checks) {
      results.push({ name: check.name, ...(await check.run()) });
    }
    const status: VerificationStatus = results.every((result) => result.ok) ? "verified" : "unverified";
    const path = join(this.options.workdir, ".archon", "verify", `${planId}.md`);
    await writeFile(path, renderEvidence(planId, status, results, this.now()), "utf8");
    await this.writeState({ ...state, phase: "VERIFY", updatedAt: this.now().toISOString() });
    await this.emitTransition("EXECUTE", "VERIFY", planId, { status });
    await this.options.auditEmitter.emit({
      sessionId: this.options.sessionId,
      eventType: status === "verified" ? "verification_passed" : "verification_failed",
      actorId: this.options.actorId,
      payload: { planId, status, path: `.archon/verify/${planId}.md`, checks: results.map(({ name, ok }) => ({ name, ok })) },
      timestamp: this.now()
    });
    return { planId, path, status, checks: results };
  }

  public async readState(): Promise<WorkflowState | undefined> {
    try {
      return JSON.parse(await readFile(join(this.options.workdir, ".archon", "state", "workflow.json"), "utf8")) as WorkflowState;
    } catch {
      return undefined;
    }
  }

  private async writeState(state: WorkflowState): Promise<void> {
    await this.ensureSchema();
    await writeFile(join(this.options.workdir, ".archon", "state", "workflow.json"), `${JSON.stringify(state, null, 2)}\n`, "utf8");
  }

  private async requireState(planId: string, expectedPhase: WorkflowPhase): Promise<WorkflowState> {
    const state = await this.readState();
    if (!state) {
      throw new InvalidWorkflowPhaseError("Workflow state is missing; run /plan first.");
    }
    if (state.activePlanId !== planId) {
      throw new InvalidWorkflowPhaseError(`Plan ${planId} is not the active plan.`);
    }
    if (state.phase !== expectedPhase) {
      throw new InvalidWorkflowPhaseError(`Expected workflow phase ${expectedPhase}, found ${state.phase}.`);
    }
    return state;
  }

  private async requirePlanArtifact(planId: string): Promise<void> {
    try {
      await access(join(this.options.workdir, ".archon", "plan", `${planId}.md`));
    } catch {
      throw new InvalidWorkflowPhaseError(`Plan artifact .archon/plan/${planId}.md is missing.`);
    }
  }

  private async emitTransition(
    from: WorkflowPhase,
    to: WorkflowPhase,
    planId: string,
    extra: Record<string, unknown>
  ): Promise<void> {
    await this.options.auditEmitter.emit({
      sessionId: this.options.sessionId,
      eventType: "phase_transition",
      actorId: this.options.actorId,
      payload: { from, to, planId, ...extra },
      timestamp: this.now()
    });
  }
}

function planId(task: string): string {
  return `plan_${createHash("sha256").update(task).digest("hex").slice(0, 12)}`;
}

function renderEvidence(
  planId: string,
  status: VerificationStatus,
  checks: Array<{ name: string; ok: boolean; output: string }>,
  now: Date
): string {
  const lines = [`# Verification ${planId}`, "", `status: ${status}`, `created_at: ${now.toISOString()}`, ""];
  for (const check of checks) {
    lines.push(`## ${check.name}`, "", `ok: ${check.ok ? "true" : "false"}`, "", "```", check.output, "```", "");
  }
  return `${lines.join("\n")}\n`;
}
