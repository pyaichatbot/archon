# Agent Frameworks Research Report
## Pi Agent vs GSD Pi Comprehensive Comparison

**Research Date:** July 4, 2026  
**Focus:** Technical implementation patterns, architecture, and orchestration approaches

---

## Executive Summary

This report compares two major autonomous coding agent frameworks:

1. **Pi Agent** (badlogic/pi-mono) - Open-source, extensible coding agent with RPC protocol
2. **GSD Pi** (open-gsd/gsd-pi) - Spec-driven development system with multi-phase orchestration

Both are TypeScript-based frameworks designed for extended autonomous coding with different architectural philosophies: Pi Agent emphasizes extension-driven customization and peer-to-peer agent communication; GSD Pi emphasizes spec-driven planning with explicit state reconciliation and drift detection.

---

## 1. Pi Agent Framework

### Repository & Status
- **Main Repository:** https://github.com/badlogic/pi-mono
- **Package:** `@mariozechner/pi-coding-agent` (npm)
- **Language:** TypeScript
- **Creator:** Mario Zechner (@badlogicgames)
- **Type:** Open-source CLI + SDK
- **Community Presence:** 1,400+ GitHub stars (pi-vs-claude-code comparison repo)

### Core Architecture

#### Session Model
- **AgentSession** - Single session managing agent lifecycle, message history, model state
- **AgentSessionRuntime** - Process-global runtime factory for cwd-bound state and session replacement
- **SessionManager** - Tree-structured session persistence with branching support
  - In-memory mode (no persistence)
  - File-based persistent sessions in `.jsonl` format
  - Session tree with parent/child linking for branching

#### Key Components

**createAgentSession()**
```typescript
const { session } = await createAgentSession({
  cwd: process.cwd(),
  agentDir: "~/.pi/agent",
  model: Model,
  tools: [readTool, bashTool, ...],
  resourceLoader: DefaultResourceLoader,
  sessionManager: SessionManager,
  settingsManager: SettingsManager,
});
```

**Agent Core**
- Handles LLM interaction via `@mariozechner/pi-agent-core`
- Supports thinking levels: off, minimal, low, medium, high, xhigh
- Model cycling and switching via `setModel()`, `cycleModel()`
- Streaming message support with thinking output

**Tool System**
- Built-in tools: read, bash, edit, write (coding), grep, find, ls (read-only)
- Custom tools via `defineTool()` with TypeBox schema
- Tool factories for custom cwd: `createReadTool(cwd)`, `createBashTool(cwd)`, etc.
- Pre-built instances for default process.cwd()

### Extension System

#### Discovery & Loading
- Extensions from `~/.pi/agent/extensions/`, `.pi/extensions/`, settings.json
- `DefaultResourceLoader` with discovery pipeline
- File-based (`.ts` files) or factory-function registration
- Event bus for cross-extension communication

#### Available Extensions (from pi-vs-cc repo)
1. **pure-focus** - Distraction-free mode (remove footer/status)
2. **minimal** - Compact footer with context meter
3. **cross-agent** - Scan `.claude/`, `.gemini/`, `.codex/` for commands
4. **purpose-gate** - Session intent declaration + persistent widget
5. **tool-counter** - Rich two-line footer with tool call tally
6. **subagent-widget** - `/sub <task>` for background agent spawning
7. **tilldone** - Task discipline system with live progress
8. **agent-team** - Dispatcher orchestrator with specialist routing
9. **agent-chain** - Sequential pipeline with output-to-input chaining
10. **pi-pi** - Meta-agent that builds Pi agents using parallel experts
11. **coms** - Peer-to-peer messaging (Unix sockets/named pipes)
12. **coms-net** - Networked P2P via HTTP/SSE hub
13. **damage-control** - Real-time safety auditing with rule blocking
14. **system-select** - Interactive agent persona switcher
15. **theme-cycler** - Dynamic theme switching

### Event System

**Core Events:**
- Session: `session_start`, `session_shutdown`
- Input: `input`, `UserPromptSubmit`
- Tool: `tool_call`, `tool_result`, `tool_execution_start/update/end`
- Message: `message_start`, `message_update`, `message_end`
- Agent: `before_agent_start`, `agent_start`, `agent_end`
- Turn: `turn_start`, `turn_end` (LLM response + tool calls)
- Queue: `queue_update` (steering/followUp tracking)
- Compaction: `compaction_start/end`
- Retry: `auto_retry_start/end`
- Model/Context: `model_select`, `context`
- Bash-specific: `BashSpawnHook`, `user_bash`

### Multi-Agent Orchestration

#### Agent Teams
- **Dispatcher pattern**: Primary agent selects specialist from roster
- Teams defined in `.pi/agents/teams.yaml`
- Individual personas in `.pi/agents/*.md`
- `dispatch_agent` tool for delegation

#### Agent Chains
- **Pipeline pattern**: Output of one agent feeds into next
- Defined in `.pi/agents/agent-chain.yaml`
- Variables: `$INPUT` (previous output), `$ORIGINAL` (user prompt)

#### Pi-to-Pi Communication (Peer-to-Peer)
Two implementations:

**coms (Local)**
- Transport: Unix sockets / Windows named pipes
- Tools: `coms_list`, `coms_send`, `coms_get`, `coms_await`

**coms-net (Networked)**
- Transport: HTTP + Server-Sent Events
- Server: Bun HTTP hub
- Tools: `coms_net_list`, `coms_net_send`, `coms_net_get`, `coms_net_await`
- Safety: Hop limit (MAX_HOPS=5), audit log, self-heal, localhost-by-default

#### Subagent Spawning
- `/sub <task>` command spawns headless background agents
- Live-updating UI widgets above editor

### Error Recovery & Context Management

**Compaction Strategy**
- `compact(customInstructions?)` - Reduces context window by summarizing
- Per-session compaction settings in configuration

**Model Cycling**
- Multi-model support via `scopedModels` array
- `cycleModel()` for Ctrl+P model switching
- Thinking level cycling

**Settings Management**
- Global: `~/.pi/agent/settings.json`
- Project: `.pi/settings.json` (overrides global)

### RPC Protocol & Integration

Pi exports JSON-RPC interface for subprocess integration:

```bash
pi --mode rpc --no-session
```

**RPC Modes:**
- `interactive` - Full TUI with editor
- `print` - Single-shot (send prompt, output, exit)
- `rpc` - JSON-RPC subprocess protocol

### Safety Auditing (damage-control)

**Rule Types:**
- Dangerous commands: regex patterns for `rm -rf`, `DROP DATABASE`, etc.
- Zero access paths: Block reading/writing sensitive files
- Read-only paths: Allow reading but block modifying
- No-delete paths: Allow modifying but prevent deletion

---

## 2. GSD Pi Framework

### Repository & Status
- **Main Repository:** https://github.com/open-gsd/gsd-pi
- **Organization:** open-gsd (community-maintained fork)
- **Package:** `@opengsd/gsd-pi` (npm, scoped)
- **Language:** TypeScript, JavaScript, Rust, Python (polyglot)
- **Type:** CLI tool + orchestration layer
- **Stars:** 11 (new baseline at v1.0.0, May 2026)

### Historical Context
- **Original Creator:** TÂCHES - abandoned project (2026-04)
- **Community Revival:** open-gsd organization (May 2026)
- **Design Focus:** Transparency, accountability, sustainable focus

### Core Philosophy

**Design Principles**
1. Extension-first: Core stays lean
2. Simplicity over abstraction: Every line earns its place
3. Tests are the contract: Changes break tests
4. Ship fast, fix fast: Iterate quickly
5. Provider-agnostic: Works with any LLM provider

### Execution Model

#### Project Structure
- **Local-first**: Stores state in `.gsd/`
- **Worktree-based**: Git worktrees for isolated implementation
- **Phase-driven**: Milestones, slices, tasks
- **State machines**: Explicit transitions with journal persistence

#### Core Workflow (6 Commands)

1. **`/gsd-new-project`** - Questions → research → requirements → roadmap
2. **`/gsd-discuss-phase N`** - Capture implementation decisions
3. **`/gsd-plan-phase N`** - Research + plan + verify loop
4. **`/gsd-execute-phase N`** - Execute plans in parallel waves
5. **`/gsd-verify-work N`** - Manual acceptance testing & diagnosis
6. **`/gsd-ship N`** - Create PR from verified work

#### Orchestration Architecture (ADR-014/015/017)

**Auto Orchestration Module** (Deep Design)
```typescript
interface AutoOrchestrationModule {
  start(sessionContext): Promise<void>;
  advance(): Promise<DispatchResult>;
  resume(): Promise<void>;
  stop(reason: string): Promise<void>;
  getStatus(): RuntimeStatus;
}
```

**Four Runtime Invariant Modules** (First-class)

1. **State Reconciliation Module** (`reconcileBeforeDispatch`)
   - Drift-driven repair before every dispatch
   - Terminal blockers vs. machine-actionable DriftRecord[]
   - Two-pass reconciliation (capped) with idempotent repairs
   - Detects: sketch flags, merge state, stale workers, unregistered milestones, roadmap divergence, missing timestamps
   - Phases: import-external → normalize-db → re-project

2. **Worktree Safety Module** (`prepareUnitRoot`)
   - Validates worktree/root/lease/git before source writes
   - Fails closed on invalid conditions
   - Checks: `.git` exists, registered, owned lease, correct branch

3. **Recovery Classification Module** (`classifyFailure`)
   - Failure taxonomy with typed recovery decisions
   - Classes: tool-schema, deterministic-policy, stale-worker, worktree-invalid, provider-quota, network
   - Actions: retry, pause-with-remediation, self-heal, stop

4. **Tool Contract Module** (`compileUnitToolContract`)
   - Prompt obligations, allowed tools, schema enums, validation rules
   - Per-unit-type contract compilation

### State Management & Persistence

#### DB Snapshot Persistence
- SQLite via `sql.js` (in-memory + snapshot export)
- Atomic writes: temp file + fsync + rename
- Crash-safe on process exit

#### State Reconciliation Drift Catalog
```typescript
type DriftRecord =
  | { kind: "stale-sketch-flag"; mid: string; sid: string }
  | { kind: "unmerged-merge-state"; basePath: string }
  | { kind: "stale-worker"; lockPath: string; pid: number }
  | { kind: "unregistered-milestone"; milestoneId: string }
  | { kind: "roadmap-divergence"; milestoneId: string; sliceId?: string }
  | { kind: "missing-completion-timestamp"; entity: "task"|"slice"|"milestone"; ids: string[] };
```

#### Reconciliation Lifecycle
```
detect-drift → repair-phase-1 → re-derive → detect-cascade → repair-phase-2
→ final-derive → assert-clean OR throw-persistent-error
```
- 2-pass cap (prevents unbounded retry)
- Phase ordering: import-external → normalize-db → re-project
- Failure throws `ReconciliationFailedError` routed to Recovery Classification

### Closeout Boundary Stop

**Foreground Constraint:**
- `/gsd next` and `/gsd auto` stop after first durable closeout boundary
- Final transcript stays visible in terminal
- Preserves user visibility of completion state

### Multi-Agent Patterns

#### Auto Mode Units
- Each unit is smallest executable workflow step
- Examples: plan-slice, execute-task, complete-slice
- Parallel execution via parallel/slice-parallel orchestrators
- Each worker runs independent auto-loop with reconciliation

#### Worktree Isolation
- Source writes confined to worktree (isolation boundary)
- Planning-only units write to `.gsd/**` at project root
- Fail-closed: No silent fallback to project-root for invalid worktrees

---

## 3. Comparison Matrix

| Aspect | Pi Agent | GSD Pi |
|--------|----------|--------|
| **Architecture** | Extension-driven customization | Spec-driven with explicit invariants |
| **State Model** | Session tree with branching | Phase/milestone/slice units with DB persistence |
| **Orchestration** | Event-based with hooks | Multi-invariant module pipeline with drift detection |
| **Multi-Agent** | Teams, chains, P2P (coms) | Parallel unit execution with worktree isolation |
| **Tool Use** | Dynamic via extensions | Compiled contracts per unit type |
| **Error Recovery** | Model cycling, compaction, retry settings | Classification module with typed recovery decisions |
| **Safety** | damage-control extension | State reconciliation, worktree safety, tool contract guards |
| **Session Persistence** | `.jsonl` tree structure | SQLite with snapshot export, markdown projections |
| **Extension Model** | File-based + factory functions | Bundled + community packages |
| **Configuration** | `.pi/settings.json`, `models.json`, `auth.json` | `.gsd/config.json` with model profiles |
| **Primary Use** | Flexible agent platform | Structured software delivery |
| **Release Maturity** | Stable, actively maintained | v1.0.0 baseline (May 2026 community restart) |

---

## 4. Key Repositories & Links

### Pi Agent
- **Main Mono Repo:** https://github.com/badlogic/pi-mono
- **Comparison Showcase:** https://github.com/disler/pi-vs-claude-code (1,400+ stars)
- **Rust Port:** https://github.com/c4pt0r/pie
- **Dashboard:** https://github.com/BlackBeltTechnology/pi-agent-dashboard
- **Documentation:**
  - Extensions: https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/docs/extensions.md
  - SDK: https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/docs/sdk.md
  - RPC: https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/docs/rpc.md
  - Providers: https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/docs/providers.md

### GSD Pi
- **Main Repository:** https://github.com/open-gsd/gsd-pi
- **Legacy Continuation:** https://github.com/open-gsd/get-shit-done-redux
- **Related Packages:**
  - Core: https://github.com/open-gsd/gsd-core
  - Browser Automation: https://github.com/open-gsd/gsd-browser
  - Cloud Daemon: https://github.com/open-gsd/gsd-cloud-daemon
  - Cursor Plugin: https://github.com/open-gsd/gsd-cursor
- **Documentation:**
  - Architecture Decisions:
    - ADR-014: Auto Orchestration Module
    - ADR-015: Runtime Invariant Modules
    - ADR-017: State Reconciliation Drift-Driven
  - CONTEXT.md: Domain glossary and architecture terms
  - VISION.md: Design principles and philosophy

---

## 5. Code Pattern Examples

### Pi Agent: Adding a Custom Extension
```typescript
// extensions/my-tracker.ts
export default function (pi) {
  let toolCalls = {};
  
  pi.on("tool_call", ({ toolName }) => {
    toolCalls[toolName] = (toolCalls[toolName] || 0) + 1;
  });
  
  pi.on("turn_end", () => {
    console.log("Tool usage:", toolCalls);
    toolCalls = {};
  });
};
```

### GSD Pi: Handling Reconciliation Failure
```typescript
try {
  await reconcileBeforeDispatch(basePath, deps);
} catch (error) {
  if (error instanceof ReconciliationFailedError) {
    const recovery = classifyFailure({
      error,
      failureKind: "reconciliation-drift"
    });
    
    if (recovery.action === "escalate") {
      // Stop and require human intervention
      return { ok: false, blocker: recovery.remediation };
    }
  }
}
```

---

## 6. Convergence Points & Divergence

### Where They Converge
- Both use TypeScript as primary language
- Both support multiple LLM providers
- Both enable extended autonomous coding
- Both support session persistence
- Both have event/hook systems for customization
- Both support custom tools

### Where They Diverge
- **Orchestration:** Pi Agent = event hooks; GSD Pi = explicit invariant modules
- **State:** Pi Agent = session tree; GSD Pi = phase units with DB + markdown
- **Planning:** Pi Agent = agent-driven; GSD Pi = spec-driven (front-loaded)
- **Safety:** Pi Agent = extensions (damage-control); GSD Pi = modules (reconciliation)
- **Multi-agent:** Pi Agent = flexible (teams/chains/P2P); GSD Pi = structured (phase workers)

---

## 7. Recommendations for Use

### Choose Pi Agent If:
- You need flexible, extensible agent infrastructure
- Custom UI/integration is a priority
- Heterogeneous teams (multiple models) are important
- You want peer-to-peer agent communication
- Real-time customization during sessions matters

### Choose GSD Pi If:
- Structured software delivery is required
- Explicit state reconciliation matters for safety
- You want spec-driven planning (requirements first)
- Team coordination via phases/milestones is needed
- Cost bounds and failure classification are critical

### Hybrid Approach
- Use Pi Agent for agent runtime + extensions
- Use GSD Pi patterns for orchestration (invariant modules, drift detection)
- Embed Pi's SDK in GSD-like phase executors for hybrid delivery

---

**End of Report**
