import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { AuditEmitter } from "@archon/core";

export type ContextSourceKind = "INTERNAL" | "EXTERNAL";

export interface ContextSection {
  id: string;
  title: string;
  content: string;
  priority: number;
  source: ContextSourceKind;
  tokenEstimate: number;
  contentHash?: string;
}

export interface BuiltContext {
  sections: ContextSection[];
  tokenEstimate: number;
  budgetTokens: number;
  droppedSources: string[];
}

export interface SkillDefinition {
  id: string;
  description: string;
  trigger: RegExp;
  content: string;
}

export interface ContextBuilderOptions {
  workdir: string;
  sessionId: string;
  actorId: string;
  auditEmitter: AuditEmitter;
  providerMaxTokens: number;
  budgetFraction?: number;
  git?: { status(): Promise<string> };
  workingMemory?: { entries(): string[] };
  skills?: SkillDefinition[];
  readScope?: { canRead(path: string): boolean };
}

export class ContextBuilder {
  private readonly budgetFraction: number;

  public constructor(private readonly options: ContextBuilderOptions) {
    this.budgetFraction = options.budgetFraction ?? 0.6;
  }

  public async build(prompt: string): Promise<BuiltContext> {
    const budgetTokens = Math.floor(this.options.providerMaxTokens * this.budgetFraction);
    const candidates = await this.collectCandidates(prompt);
    const sections: ContextSection[] = [];
    const droppedSources: string[] = [];
    let total = 0;

    for (const section of candidates.sort((a, b) => b.priority - a.priority)) {
      if (total + section.tokenEstimate <= budgetTokens) {
        sections.push(section);
        total += section.tokenEstimate;
      } else {
        droppedSources.push(section.id);
      }
    }

    const ordered = sections.sort((a, b) => b.priority - a.priority);
    await this.options.auditEmitter.emit({
      sessionId: this.options.sessionId,
      eventType: "context_built",
      actorId: this.options.actorId,
      payload: {
        budgetTokens,
        tokenEstimate: total,
        droppedSources,
        sections: ordered.map(({ id, source, tokenEstimate }) => ({ id, source, tokenEstimate }))
      },
      timestamp: new Date()
    });

    return { sections: ordered, tokenEstimate: total, budgetTokens, droppedSources };
  }

  private async collectCandidates(prompt: string): Promise<ContextSection[]> {
    const sections: ContextSection[] = [];
    const projectSummary = await readFirstExisting(this.options.workdir, ["ARCHON.md", "README.md"], this.options.readScope);
    if (projectSummary) {
      sections.push(section("project-summary", "Project Summary", projectSummary, 100, "EXTERNAL"));
    }
    if (this.options.git) {
      sections.push(section("git-state", "Git State", await this.options.git.status(), 90, "INTERNAL"));
    }
    const plan = await readActivePlan(this.options.workdir, this.options.readScope);
    if (plan) {
      sections.push(section("active-plan", "Active Plan", plan, 80, "INTERNAL"));
    }
    const memoryEntries = this.options.workingMemory?.entries() ?? [];
    if (memoryEntries.length > 0) {
      sections.push(section("working-memory", "Working Memory", memoryEntries.join("\n"), 70, "INTERNAL"));
    }
    for (const skill of this.options.skills ?? []) {
      sections.push(section(`skill-stub:${skill.id}`, `Skill ${skill.id}`, `${skill.id}: ${skill.description}`, 20, "INTERNAL", 0));
      if (skill.trigger.test(prompt)) {
        const contentHash = sha256(skill.content);
        await this.options.auditEmitter.emit({
          sessionId: this.options.sessionId,
          eventType: "skill_loaded",
          actorId: this.options.actorId,
          payload: { skillId: skill.id, contentHash },
          timestamp: new Date()
        });
        sections.push({ ...section(`skill:${skill.id}`, `Skill ${skill.id}`, skill.content, 15, "INTERNAL"), contentHash });
      }
    }
    return sections;
  }
}

export function createDefaultSkills(): SkillDefinition[] {
  return [
    {
      id: "coding",
      description: "implementation guidance",
      trigger: /\b(code|implement|refactor|bug|fix)\b/iu,
      content: "Prefer scoped changes, explicit errors, and tests for changed behavior."
    },
    {
      id: "documentation",
      description: "documentation guidance",
      trigger: /\b(doc|docs|readme|documentation)\b/iu,
      content: "Document durable state, operator-facing commands, and acceptance criteria evidence."
    },
    {
      id: "testing",
      description: "testing guidance",
      trigger: /\b(test|verify|coverage|ci)\b/iu,
      content: "Start with focused failing tests, then run the relevant package suite."
    }
  ];
}

function section(
  id: string,
  title: string,
  content: string,
  priority: number,
  source: ContextSourceKind,
  tokenEstimate = estimateTokens(content)
): ContextSection {
  return { id, title, content, priority, source, tokenEstimate };
}

export function estimateTokens(content: string): number {
  return Math.max(1, Math.ceil(content.length / 4));
}

async function readFirstExisting(
  workdir: string,
  names: string[],
  readScope: ContextBuilderOptions["readScope"]
): Promise<string | undefined> {
  for (const name of names) {
    if (readScope && !readScope.canRead(name)) {
      continue;
    }
    try {
      return await readFile(join(workdir, name), "utf8");
    } catch {
      // Try the next project summary candidate.
    }
  }
  return undefined;
}

async function readActivePlan(
  workdir: string,
  readScope: ContextBuilderOptions["readScope"]
): Promise<string | undefined> {
  try {
    const state = JSON.parse(await readFile(join(workdir, ".archon", "state", "workflow.json"), "utf8")) as { activePlanId?: unknown };
    if (typeof state.activePlanId !== "string") {
      return undefined;
    }
    const relativePath = `.archon/plan/${state.activePlanId}.md`;
    if (readScope && !readScope.canRead(relativePath)) {
      return undefined;
    }
    return await readFile(join(workdir, relativePath), "utf8");
  } catch {
    return undefined;
  }
}

function sha256(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}
