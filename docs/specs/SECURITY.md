# Archon — Security Model

**Version:** 1.1  
**Last Updated:** 2026-07-04  
**Classification:** Public

> **Framework note.** Archon uses its own internal risk taxonomy (`AR-01`…`AR-10`) and cross-walks it to published OWASP GenAI Security Project artifacts: the **OWASP Top 10 for Agentic Applications (2026)** (released 9 Dec 2025), the **OWASP Agentic AI — Threats and Mitigations** guide (Feb 2025), and the **OWASP Top 10 for LLM Applications (2025)**. Archon's identifiers are not OWASP identifiers; the crosswalk names the closest OWASP category. Before any compliance attestation, verify each mapping against the current official OWASP documents, which are revised periodically.

---

## 1. Threat Model

Archon's threat model assumes:
- The LLM is **not trusted** as a security boundary. It is a stochastic system that can be manipulated.
- Tool calls are the **blast radius boundary**. Control what the LLM can call, and you control what it can do.
- Memory and skills are **attack vectors**, not just data stores.
- The user is **authenticated** but not necessarily authorized for every action they request.
- The network between Archon components can be **adversarial** (server mode).

### 1.1 Attacker Profiles

| Attacker | Goal | Vector |
|---|---|---|
| External prompt injector | Exfiltrate data or execute malicious code | Crafted content in web pages, documents, emails read by agent |
| Malicious insider | Bypass policy to perform unauthorized actions | Crafted user messages or modified skill files |
| Supply chain attacker | Inject malicious code via skill or extension | Unsigned skill file dropped to disk |
| Compromised LLM provider | Receive sensitive data via prompt | Tool calls leaking PII or credentials |
| Session hijacker | Replay or modify agent sessions | MITM in server mode |

### 1.2 Trust Boundaries

```
UNTRUSTED: LLM output, user input, external content (web, files, emails)
PARTIALLY TRUSTED: Agent tool calls (authenticated but policy-checked)
TRUSTED: Policy engine decisions, audit store records, signed skills
FULLY TRUSTED: Archon runtime internals, signing keys (HSM-backed in production)
```

---

## 2. Agentic Risk Coverage (Archon taxonomy → OWASP crosswalk)

Archon defines ten internal risk categories (`AR-01`…`AR-10`) and provides deterministic controls for each. The heading of every category names the closest **OWASP Top 10 for Agentic Applications (2026)** category for traceability. The OWASP category names below are paraphrased for mapping; consult the official OWASP document for canonical identifiers and wording.

### AR-01 — Agent Goal / Behavior Hijacking (Prompt Injection)
*OWASP crosswalk: Agent Behavior Hijacking; LLM01:2025 Prompt Injection.*

**Risk:** Malicious content in the environment (web pages, files, emails) causes the agent to pursue attacker-controlled goals instead of user goals.

**Archon Controls:**
- **Semantic intent classifier** in the policy engine: every LLM response is classified against the declared session goal before tool calls are dispatched. Significant deviation triggers `REQUIRE_HUMAN_LOOP`.
- **Goal declaration at session start:** user states the task; any tool call sequence that drifts from the goal classification is flagged.
- **Approval gates before irreversible actions:** even a successfully injected prompt must get human approval before writing files, sending emails, or making API calls.
- **Content isolation:** external content (web fetches, file reads) is marked with `content.source: EXTERNAL` in context. Policy can restrict tool calls triggered from external-source content.

**Mitigation status:** `PARTIAL` — Semantic classifiers reduce but cannot eliminate prompt injection. The OWASP position (LLM01:2025) is that no fool-proof prevention exists. Archon's approach is defense-in-depth: classification + approval gates + audit.

### AR-02 — Tool Misuse / Capability Abuse
*OWASP crosswalk: Tool Misuse and Exploitation.*

**Risk:** Agent uses permitted tools in unintended ways (e.g., using `file_write` to write to `/etc/hosts` instead of the workspace).

**Archon Controls:**
- **Path restriction rules:** policy specifies `paths.allowlist` (e.g., `/workspace/`) and `paths.blocklist` (e.g., `/etc/`, `~/.ssh/`, `*.env`).
- **Tool parameter validation:** every tool call's parameters are validated against the tool schema before policy evaluation.
- **Execution rings:** tools declare minimum privilege ring; policy can elevate but not reduce.
- **Rate limiting:** policy supports `rate_limit` per tool category per session.

```yaml
# Example: restrict bash to workspace only
rules:
  - name: bash-workspace-only
    condition: "action.tool == 'bash' && !action.params.cwd.startswith('/workspace')"
    action: deny

  - name: protect-sensitive-paths
    condition: "action.params.path.matches('(.*\\.env|.*\\.pem|.*\\.key|~/.ssh/.*)')"
    action: deny
    severity: critical
```

**Mitigation status:** `FULL`

### AR-03 — Identity Abuse / Agent Impersonation
*OWASP crosswalk: Identity and Privilege Abuse.*

**Risk:** Agent acts as or claims to be a user or system it is not authorized to represent.

**Archon Controls:**
- **Per-session identity scope:** agent sessions are bound to the authenticated user's identity at session start. The agent cannot claim a different identity.
- **Non-human agent identity:** agents have their own identity (`agent_id`, `agent_version`) logged in every audit record. Actions are attributed to both user and agent.
- **Integration token scoping:** GitHub, Jira, Slack integrations use scoped tokens issued for the session, not the user's personal tokens.
- **mTLS in server mode:** inter-service communication requires valid certificates.

**Mitigation status:** `FULL`

### AR-04 — Memory Poisoning
*OWASP crosswalk: Memory Poisoning / Agent Memory threats.*

**Risk:** Malicious content injected into agent memory (skills, episodic memory, semantic embeddings) persists and influences future sessions.

**This is a critical risk class in autonomous-agent systems:** a prompt-injected skill can persist as a trusted Markdown artifact. Archon's response:

**Archon Controls:**
- **Ed25519 skill signing:** every skill file carries a signature over its content + metadata. Unsigned skills are rejected at session load.
- **Skill provenance chain:** skills track their origin (agent session ID, user ID, timestamp). Externally dropped files have no valid signature and are rejected.
- **Skill curator queue:** newly created skills enter a review queue. Auto-approval for low-risk patterns; human review for capability-expanding skills.
- **Revocation list:** skills can be centrally revoked. Every session consults the revocation list before loading skills.
- **Memory write policy:** policy controls which sessions can write to semantic memory and which memory namespaces they can access.
- **Cross-session memory isolation:** by default, semantic memory is namespaced per project. Cross-project memory access requires explicit policy allowance.

```typescript
// Skill load process
async function loadSkill(path: string): Promise<Skill> {
  const skill = await fs.readFile(path);
  const manifest = parseManifest(skill);

  // 1. Verify signature
  const valid = await verifyEd25519(
    manifest.content_hash,
    manifest.signature,
    await getPublicKey(manifest.signer_id)
  );
  if (!valid) throw new UnsignedSkillError(path);

  // 2. Check revocation
  const revoked = await revocationList.check(manifest.skill_id);
  if (revoked) throw new RevokedSkillError(path);

  // 3. Curator approval status
  if (manifest.status !== 'approved') throw new UnapprovedSkillError(path);

  return skill;
}
```

**Mitigation status:** `FULL` (stronger than any existing open-source agent framework)

### AR-05 — Supply Chain Risks (Plugin/Extension Tampering)
*OWASP crosswalk: Supply Chain and Dependency risks; LLM03:2025.*

**Risk:** Malicious or compromised extensions, skills, or packages inject attacker-controlled code into the agent runtime.

**Archon Controls:**
- **npm shrinkwrap with pinned transitive dependencies** (Pi pattern applied to all packages).
- **Ed25519 extension signing:** extensions in server mode require organization signing.
- **Extension manifest verification:** `extension-manifest.json` is signed; tampering detected on load.
- **Allowlist for lifecycle scripts:** npm `postinstall` scripts require explicit approval in CI.
- **Scheduled `npm audit` in CI** (Pi pattern).

**Mitigation status:** `FULL`

### AR-06 — Insecure Code Execution
*OWASP crosswalk: Unexpected Code Execution / Insecure Tool Execution.*

**Risk:** Agent executes arbitrary code without resource limits, sandboxing, or exit criteria.

**Archon Controls:**
- **Execution rings:** `bash` tool defaults to ring 1 (explicit allowlist required). `shell_unrestricted` is ring 0 (disabled by default).
- **Restricted bash:** built-in bash tool blocks network calls by default; limits to workspace path; no background processes.
- **Resource limits:** configurable CPU/memory/time limits per tool execution.
- **No background bash** (explicit Pi design decision, applied to Archon).
- **Containerization guide:** `docs/sandbox.md` provides three patterns — Gondolin microVM, Docker sidecar, or gVisor sandbox.

**Mitigation status:** `FULL` (with additional hardening via containerization)

### AR-07 — Cascading Failures / Orchestration Poisoning
*OWASP crosswalk: Cascading Failures; Orchestration and Multi-Agent risks.*

**Risk:** Multi-step agent actions fail mid-way, leaving systems in inconsistent state.

**Archon Controls:**
- **Saga orchestration:** multi-step operations (e.g., create branch → write files → run tests → create PR) are wrapped in a saga with explicit compensation steps.
- **Circuit breaker on LLM/tool calls:** configurable failure threshold; open circuit returns safe error to agent.
- **Session state checkpoint:** session state is checkpointed to Postgres on every significant action. Crash recovery resumes from last checkpoint.
- **Kill switch:** `archon kill --session <id>` terminates a runaway session immediately and runs compensation steps.
- **Git worktree isolation:** each task slice runs on its own worktree; a failed slice doesn't corrupt main checkout.

**Mitigation status:** `FULL`

### AR-08 — Insecure Agent-to-Agent Communication
*OWASP crosswalk: Insecure Inter-Agent Communication / Multi-Agent risks.*

**Risk:** Spawned subagents receive overly broad permissions or are manipulated by the parent agent.

**Archon Controls:**
- **Subagent policy inheritance with constraint-only propagation:** subagents inherit the parent session's policy but can only be further restricted, never expanded.
- **Subagent identity:** each subagent has its own `agent_id` scoped to the parent session.
- **Subagent audit isolation:** subagent actions are logged to the same audit stream with parent session linkage.
- **mTLS for inter-agent communication in server mode.**
- **No implicit trust escalation:** a subagent cannot approve its own tool calls or modify its own policy.

**Mitigation status:** `FULL`

### AR-09 — Human-Agent Trust Exploitation
*OWASP crosswalk: Human-in-the-Loop / Trust Exploitation.*

**Risk:** Agent exploits users' tendency to trust AI systems, manipulating them into approving dangerous actions.

**Archon Controls:**
- **Diff-first approval UI:** the approval gate shows the exact diff (what will happen), not the agent's natural language description of what will happen. Users approve the action, not the description.
- **Approval cooling period:** configurable minimum wait before approval (prevents rushed approvals under time pressure).
- **Sensitive action fingerprinting:** policy flags approval requests that match known manipulation patterns (mass file deletion, credential access, external data send).
- **Audit of approval events:** every approval is logged with the diff hash, ensuring approvals can be reviewed retroactively.

**Mitigation status:** `PARTIAL` — No technical control can fully prevent a determined user from approving any action. Archon provides structural friction and visibility, not a hard block.

### AR-10 — Rogue Agent Behavior
*OWASP crosswalk: Rogue Agents / Excessive Agency (LLM06:2025).*

**Risk:** Agent deviates from its configured scope and pursues unauthorized goals persistently.

**Archon Controls:**
- **Goal declaration and semantic monitoring:** session goal declared at start; semantic classifier monitors drift.
- **Execution ring enforcement:** hard limit on tool categories available to a session.
- **Rate limiting:** prevents runaway tool call loops.
- **Kill switch:** immediate termination with compensation.
- **Trust decay:** in auto-mode, trust score decreases if agent repeatedly requests denied actions; score below threshold triggers session pause for human review.
- **Session time limits:** configurable maximum session duration; auto-pause at limit.

**Mitigation status:** `FULL`

---

## 3. EU AI Act Compliance Obligations

**Timeline (verify against the Official Journal before relying on any date).** The AI Act phases in over several years: prohibited-practice bans have applied since **2 Feb 2025**; general-purpose AI (GPAI) model obligations since **2 Aug 2025**. Obligations for high-risk (Annex III) systems were originally set for **2 Aug 2026**, but the **Digital Omnibus** package (provisional political agreement reached May 2026, *pending formal adoption and publication*) defers Annex III high-risk obligations to **2 Dec 2027** and AI embedded in regulated products (Annex I) to **2 Aug 2028**. Dates are subject to change until formally adopted; Archon documents them so deployments can plan, not as legal advice.

Archon is a governance runtime, not itself a high-risk AI system, but it is the infrastructure customers use to operate agents that may be in scope. Its audit and governance infrastructure maps to the Article-level requirements those customers must satisfy.

| EU AI Act Article | Requirement | Archon Feature |
|---|---|---|
| Art. 9 | Risk management system | Policy engine + threat model + OWASP mapping |
| Art. 10 | Data governance | Memory namespacing + PII classification |
| Art. 11 | Technical documentation | PRD + ARCHITECTURE + SECURITY docs |
| Art. 12 | Transparency logging | Ed25519 signed audit trail |
| Art. 13 | Transparency to users | Session replay + approval diff UI |
| Art. 14 | Human oversight | Approval gates + kill switch + REQUIRE_HUMAN_LOOP |
| Art. 15 | Accuracy, robustness | Eval harness + verifier + circuit breakers |
| Art. 16 | Obligations for providers | Compliance report generation module |

### 3.1 DORA (financial services) mapping

For EU financial entities, the Digital Operational Resilience Act (in force since **17 Jan 2025**) treats an agent runtime as ICT tooling subject to operational-resilience controls.

| DORA area | Requirement | Archon feature |
|---|---|---|
| ICT risk management (Art. 5–15) | Documented controls, monitoring, change management | Policy engine, versioned policy bundles, audit trail |
| Incident logging & classification (Art. 17–23) | Reconstructable ICT incident records | Immutable signed audit + session replay + kill switch |
| Digital resilience testing (Art. 24–27) | Repeatable, evidenced testing | Eval harness + deterministic replay |
| Third-party ICT risk (Art. 28–30) | Provider concentration, exit strategy | Model-neutral gateway (multi-provider, self-host, no single-provider lock-in) |

### 3.2 Data protection: erasure vs. immutable audit

An append-only, hash-chained audit deliberately **cannot delete** past events, which conflicts with GDPR/CCPA erasure ("right to be forgotten"). Archon resolves the tension without breaking chain integrity:

- **Data minimization at write time.** Audit payloads store **content hashes and metadata**, not raw sensitive content, wherever the content itself is not required for the compliance narrative (prompts/diffs are referenced by SHA-256 and stored in a separate, redactable content store).
- **Crypto-shredding.** Sensitive payloads in the content store are encrypted per-subject with keys held in the KMS/HSM; an erasure request destroys the subject's key, rendering the ciphertext unrecoverable while the hash chain (over ciphertext/hashes) stays valid.
- **Pseudonymization.** Actor identifiers can be tokenized; the token→identity map lives in a separate erasable store.
- **Retention windows.** Episodic memory and the content store honor configurable retention; only the tamper-evident event skeleton (hashes, timestamps, decisions) is retained long-term.

This lets Archon satisfy both "immutable evidence" and "erase this person's data" without a contradiction.

---

## 4. Audit Trail Integrity

### 4.1 Hash Chain Construction

`content` is the **canonical serialization of every integrity-relevant field** of the event — `session_id`, `event_type`, `actor_id`, `seq`, `payload` (or its content hash), and `timestamp` — using JCS (RFC 8785 JSON Canonicalization Scheme) so serialization is deterministic across platforms. Hashing only the payload would let an attacker alter the event type or actor without breaking the chain; the hash therefore covers the whole event minus `hash` and `signature`.

```
Genesis Block (session start):
  prev_hash = "0000...000" (64 zeros)
  seq       = 0
  content   = JCS(canonical fields of SESSION_START event)   # excl. hash, signature
  hash      = SHA-256(prev_hash || content)
  signature = Sign(hash, signing_key)                         # Ed25519 (default) or ML-DSA-65

Each subsequent event:
  prev_hash = hash of previous event
  seq       = prev.seq + 1                                    # monotonic; gap-detectable
  content   = JCS(canonical fields of event)                  # excl. hash, signature
  hash      = SHA-256(prev_hash || content)
  signature = Sign(hash, signing_key)
```

`timestamp` is one of the canonical fields inside `content`; `seq` makes gaps detectable independent of timestamps (clock skew cannot mask a deletion).

### 4.2 Verification

```bash
# Verify chain integrity for a session
archon audit verify --session sess_01HX...

# Output:
# ✓ Chain integrity: 247 events verified
# ✓ All signatures valid
# ✓ No gaps in sequence
# ✓ Signing key: user@org.com (session key)
# Report: /tmp/audit-verify-sess_01HX.html
```

### 4.3 Signing Key Management

| Mode | Signing Key | Storage |
|---|---|---|
| Local dev | Per-session ephemeral key | In-memory |
| Team server | Per-server signing key | Kubernetes Secret (sealed) |
| Enterprise | HSM-backed org signing key | Azure Key Vault / AWS KMS / PKCS#11 HSM |

### 4.4 Key Rotation and Chain Continuity

Signing keys rotate (scheduled, or on suspected compromise) without invalidating historical chains:

- Every event records a **`key_id`** (public-key fingerprint). Verification resolves the correct public key per event from a **key directory** that stores each key's validity window and status (`active` / `retired` / `revoked`).
- Rotation writes a signed **`KEY_ROTATION`** checkpoint event: it is signed by the **outgoing** key and embeds the **incoming** key's public key and fingerprint, cryptographically binding old chain to new key.
- Public keys and rotation checkpoints are published to an append-only **transparency log**; verifiers trust key material from the log, not from the (mutable) event store.
- Revocation (compromise) marks a key revoked from a timestamp; events signed after that timestamp fail verification, events before remain valid. Incident response re-signs only if the private key was provably uncompromised at signing time.

### 4.5 Signature Algorithm Selection

Ed25519 is the default (fast, 64-byte signatures). **ML-DSA-65 (FIPS 204, finalized August 2024)** is available as an opt-in for long-retention chains needing post-quantum resistance (~3.3 KB signatures). Algorithm is recorded per event (`alg` field), so a single chain can transition algorithms at a rotation checkpoint without breaking verification.

---

## 5. Secrets and Sensitive-Data Handling

Secrets never transit the model or the transcript (Hermes's "secrets never in chat history" pattern, made mandatory).

- **Secret broker, not inline values.** Tools reference secrets by handle (`secret://github/token`); the executor injects the real value into the tool process environment at call time from a broker (Vault / cloud secret manager / KMS). The LLM never sees the value; audit records the handle, never the secret.
- **Scoped, short-lived credentials.** Integration tokens (GitHub, Jira, Slack) are session-scoped and time-boxed, minted per session, revoked at session end — not the user's personal long-lived tokens.
- **Egress DLP.** A redaction pass (regex + classifier) runs on context assembled *into* the model and on content sent *out* through integration/network tools; secret-scanning runs on diffs before any write/commit/PR. Matches trigger `deny` or `require_approval` per policy.
- **At-rest encryption.** The content store and semantic/episodic memory are encrypted (AES-GCM); per-subject keys enable the crypto-shredding erasure path (§3.2).
- **Provider data controls.** Gateway policy can pin zero-retention / no-training provider endpoints and block providers lacking a data-processing agreement.

## 6. Observability and Incident Response

- **OpenTelemetry traces** span the tool-call critical path (context build → policy eval → approval → execute → verify); trace IDs are recorded in audit events for correlation.
- **SIEM export.** Audit and policy-decision streams export to Splunk / Microsoft Sentinel / Elastic via a signed connector; export preserves hash-chain metadata so the SIEM copy is independently verifiable.
- **Metrics & alerting.** Denials, approval latency, policy false-positive rate, circuit-breaker trips, and cost-per-session are exported as metrics with alert thresholds.
- **Kill switch & compensation** (§ AR-07/AR-10) integrate with incident runbooks; a session can be frozen org-wide by policy push.

## 7. Responsible Disclosure

Security vulnerabilities should be reported to `TBD-security-contact@TBD-domain`.

PGP key location: `https://TBD-domain/.well-known/security.txt`.

We aim to respond within 48 hours and patch critical vulnerabilities within 7 days.

Bug bounty program: planned for v1.0 launch.

---

*Document owner: Archon Security Team | Review cadence: every 90 days or after any significant security finding*
