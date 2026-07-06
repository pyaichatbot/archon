import type { AuditEmitter, ExecutionRing } from "@archon/core";
import {
  RateLimiter,
  ToolRegistry,
  ToolRouterError,
  type ApprovalPreparation,
  type PolicyEvaluator,
  type Tool,
  type ToolCategory,
  type ToolExecutionResult
} from "@archon/tool-router";
import type { ApprovalGatePort } from "@archon/approval";
import { loadVerifiedExtension, type ExtensionManifest, type LoadExtensionRegistryOptions } from "./registry.js";

export type { ApprovalPreparation };
export type {
  ExtensionManifest,
  ExtensionSigningKey,
  ExtensionTrustedKey,
  LoadExtensionRegistryOptions,
  VerifiedExtension
} from "./registry.js";
export { generateExtensionSigningKey, loadVerifiedExtension, signExtensionManifest } from "./registry.js";

/**
 * Alias of `@archon/tool-router`'s `PolicyEvaluator` so a caller wiring
 * `@archon/policy`'s `evaluatePolicy` straight in (as the CLI does) needs no
 * adapter, while the SDK's own public API doesn't force every consumer to
 * import a tool-router-namespaced type name.
 */
export type ArchonPolicyEvaluator = PolicyEvaluator;

/**
 * Session-runtime events an extension can observe (TECH-SPEC §8). Only
 * `tool_call_requested` is implemented today — extending this union (e.g.
 * `phase_transition`) is future work and should not be claimed as shipped
 * until a corresponding hook dispatch and test exist, per this week's
 * doc-vs-code drift correction (see docs/compliance/owasp-ar-crosswalk.md).
 */
export type ArchonSessionEvent = {
  type: "tool_call_requested";
  tool: string;
  category: ToolCategory;
  ring: ExecutionRing;
  params: Record<string, unknown>;
};

export interface ExtensionHookContext {
  /**
   * The only action a hook may take. There is deliberately no `allow()` —
   * an extension hook can narrow what the policy engine already allowed,
   * never widen what it denied (W19-2: "extensions add tools/hooks/commands
   * but cannot disable policy/audit").
   */
  deny(reason: string): void;
}

export type ExtensionHookHandler = (event: ArchonSessionEvent, ctx: ExtensionHookContext) => void | Promise<void>;

export interface ExtensionCommandContext {
  sessionId: string;
  print(text: string): void;
}

export interface ExtensionCommand {
  description: string;
  execute(args: string[], ctx: ExtensionCommandContext): void | Promise<void>;
}

export interface ExtensionAPI {
  registerTool(tool: Tool): void;
  on(type: "tool_call_requested", handler: ExtensionHookHandler): void;
  registerCommand(name: string, command: ExtensionCommand): void;
}

export interface ArchonHostConfig {
  policyEvaluator: ArchonPolicyEvaluator;
  tools?: Tool[];
  approvalGate?: ApprovalGatePort;
  rateLimiter?: RateLimiter;
}

export interface ArchonSessionParams {
  sessionId: string;
  userId: string;
  workdir: string;
  auditEmitter: AuditEmitter;
  isKilled?: () => boolean;
}

export interface ArchonSessionHandle {
  readonly sessionId: string;
  callTool(name: string, params: unknown): Promise<ToolExecutionResult>;
  listTools(): Array<{ name: string; category: ToolCategory; ring: ExecutionRing }>;
  runCommand(name: string, args: string[], print: (text: string) => void): Promise<void>;
}

export interface LoadExtensionOptions extends LoadExtensionRegistryOptions {
  manifest: ExtensionManifest;
  factory: (archon: ExtensionAPI) => void | Promise<void>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Embeddable host (W19-1): the seam a host application uses to drive Archon
 * sessions under its own orchestration (Pi's "LangGraph-above-core"
 * pattern). The governance boundary lives *inside* this class, not beside
 * it — `ArchonSessionHandle` exposes only `callTool`/`listTools`/
 * `runCommand`; there is no method that reaches the underlying
 * `ToolRegistry` directly, so a host cannot dispatch a tool call that skips
 * policy evaluation or audit emission (ADR-001).
 */
export class ArchonHost {
  readonly #registry: ToolRegistry;
  readonly #hooks: ExtensionHookHandler[] = [];
  readonly #commands = new Map<string, ExtensionCommand>();

  public constructor(config: ArchonHostConfig) {
    this.#registry = new ToolRegistry(
      config.tools ?? [],
      { evaluate: (request) => config.policyEvaluator.evaluate(request) },
      config.approvalGate,
      config.rateLimiter
    );
  }

  /**
   * The API surface given to extensions. Intentionally has no method that
   * touches policy, audit, or the registry's execute path directly —
   * `registerTool` only adds a tool that will itself be policy/ring/audit
   * gated the same as any built-in tool the next time it is called.
   */
  public get extensionApi(): ExtensionAPI {
    return {
      registerTool: (tool) => {
        this.#registry.register(tool);
      },
      on: (_type, handler) => {
        this.#hooks.push(handler);
      },
      registerCommand: (name, command) => {
        this.#commands.set(name, command);
      }
    };
  }

  /**
   * Verifies an extension manifest (signature + allowlist, W19-3) and, if
   * valid, invokes its factory against a *scoped* `ExtensionAPI` that caps
   * every tool it registers to the manifest's declared `minAllowedRing`.
   * A tool registration that violates the cap throws and is never added to
   * the registry — an over-broad or hostile extension is contained at the
   * point of registration, not trusted to self-police.
   *
   * Security note: the manifest's `contentSha256` is verified against
   * `options.factory.toString()` — the literal source of the exact function
   * about to be invoked — not against a separately-supplied "module source"
   * string. An earlier version of this method accepted `moduleSource` as its
   * own field, independent of `factory`; that let a caller present a
   * legitimately-signed, innocuous string while actually invoking an
   * unrelated (and potentially hostile) `factory`, since nothing tied the
   * two together. Deriving the hashed content directly from `factory` itself
   * closes that gap: signing is now bound to the code that executes, so a
   * swapped-in factory fails the same "tampered content" check a tampered
   * module-source string would (see
   * `packages/sdk/tests/extension-registry-signing.test.ts`, "a manifest
   * signed over one factory's source cannot be used to load a different
   * factory"). `loadVerifiedExtension` itself remains a general-purpose
   * primitive that verifies a manifest against any explicit content string
   * (e.g. for verifying a resolved npm package's file contents before
   * `import()`ing it) — this method is the safe, non-bypassable wrapper for
   * the common "I already have the factory function" case.
   */
  public async loadExtension(options: LoadExtensionOptions): Promise<{ manifest: ExtensionManifest }> {
    const moduleSource = options.factory.toString();
    const verified = await loadVerifiedExtension(options.manifest, moduleSource, {
      trustedKeys: options.trustedKeys,
      orgAllowlist: options.orgAllowlist,
      ...(options.now ? { now: options.now } : {})
    });
    const minAllowedRing = verified.manifest.minAllowedRing;
    const scopedApi: ExtensionAPI = {
      registerTool: (tool) => {
        if (tool.defaultRing < minAllowedRing) {
          throw new Error(
            `Extension '${verified.manifest.publisher}/${verified.manifest.name}' tried to register '${tool.name}' at ring ${String(tool.defaultRing)}, which is more privileged than its declared minAllowedRing ${String(minAllowedRing)}.`
          );
        }
        this.#registry.register(tool);
      },
      on: (_type, handler) => {
        this.#hooks.push(handler);
      },
      registerCommand: (name, command) => {
        this.#commands.set(name, command);
      }
    };
    await options.factory(scopedApi);
    return { manifest: verified.manifest };
  }

  public createSession(params: ArchonSessionParams): ArchonSessionHandle {
    const context = {
      sessionId: params.sessionId,
      userId: params.userId,
      workdir: params.workdir,
      auditEmitter: params.auditEmitter,
      ...(params.isKilled ? { isKilled: params.isKilled } : {})
    };
    return {
      sessionId: params.sessionId,
      callTool: (name, toolParams) => this.#dispatch(name, toolParams, context),
      listTools: () => this.#registry.list().map((tool) => ({ name: tool.name, category: tool.category, ring: tool.defaultRing })),
      runCommand: async (name, args, print) => {
        const command = this.#commands.get(name);
        if (!command) {
          throw new Error(`Unknown command: ${name}`);
        }
        await command.execute(args, { sessionId: params.sessionId, print });
      }
    };
  }

  async #dispatch(
    name: string,
    params: unknown,
    context: Parameters<ToolRegistry["execute"]>[2]
  ): Promise<ToolExecutionResult> {
    const tool = this.#registry.list().find((entry) => entry.name === name);
    if (tool && this.#hooks.length > 0) {
      let denyReason: string | undefined;
      const hookCtx: ExtensionHookContext = {
        deny: (reason) => {
          denyReason ??= reason;
        }
      };
      const event: ArchonSessionEvent = {
        type: "tool_call_requested",
        tool: name,
        category: tool.category,
        ring: tool.defaultRing,
        params: isRecord(params) ? params : {}
      };
      for (const handler of this.#hooks) {
        // Hooks must run in registration order and short-circuit on the first deny.
        await handler(event, hookCtx);
        if (denyReason) {
          break;
        }
      }
      if (denyReason) {
        await context.auditEmitter.emit({
          sessionId: context.sessionId,
          eventType: "tool_call_denied",
          actorId: context.userId,
          payload: { tool: name, ring: tool.defaultRing, code: "EXTENSION_HOOK_DENIED", reason: denyReason },
          timestamp: new Date()
        });
        return { ok: false, error: new ToolRouterError("EXTENSION_HOOK_DENIED", denyReason) };
      }
    }
    return await this.#registry.execute(name, params, context);
  }
}
